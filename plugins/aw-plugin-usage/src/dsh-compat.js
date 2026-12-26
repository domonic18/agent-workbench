// 对 DSH API 的直接调用只出现在这一层:apiVersion v1alpha1 是易变面,升级宿主时只改这里。
import Schema from "@deepseek-ai/schemastery";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { defineDomain, domainTable } from "@deepseek-ai/dsh-storage-domain";
import { z } from "zod";
import { createUsageLedger } from "./usage-ledger.js";
import { classifyEvent } from "./usage-source.js";
import { buildReport } from "./usage-report.js";

// 与 usage-record.js 的 entryProblems 同形(纯模块不依赖 zod,无法复用)
const USAGE_ENTRY_SCHEMA = z
  .object({
    at: z.iso.datetime({ precision: 3 }),
    sessionId: z.string().min(1),
    seq: z.number().int().min(0),
    turn: z.number().int().min(0),
    step: z.number().int().min(0),
    provider: z.string().min(1).exactOptional(),
    model: z.string().min(1).exactOptional(),
    inputTokens: z.number().int().min(0),
    outputTokens: z.number().int().min(0),
    cacheReadTokens: z.number().int().min(0),
    cacheWriteTokens: z.number().int().min(0),
    reasoningTokens: z.number().int().min(0).exactOptional(),
    totalTokens: z.number().int().min(0),
    interrupted: z.literal(true).exactOptional(),
  })
  .strict();

const USAGE_DOMAIN = defineDomain({
  name: "aw_usage",
  version: 1,
  layout: "per-record",
  invalidRecords: "backup-and-skip",
  tables: {
    entries: domainTable(USAGE_ENTRY_SCHEMA),
  },
});

export function createConfig() {
  return Schema.object({
    pricing: Schema.array(
      Schema.object({
        provider: Schema.string().description("可选:仅匹配该 provider;省略 = 任意"),
        model: Schema.string().min(1).required().description('精确模型名,或 "*" 通配'),
        input: Schema.number().min(0).required().description("非缓存输入单价,USD / 1M tokens"),
        output: Schema.number().min(0).required().description("输出单价,USD / 1M tokens"),
        cacheRead: Schema.number().min(0).required().description("缓存读单价,USD / 1M tokens"),
        cacheWrite: Schema.number().min(0).required().description("缓存写单价,USD / 1M tokens"),
      }),
    ).default([]),
  });
}

export function openUsageStore(ctx, stats) {
  const ready = ctx.storageDomain.open(USAGE_DOMAIN).then((domain) => ({
    ledger: createUsageLedger(domain.table("entries"), stats),
    close: () => domain.close(),
  }));
  ready.catch(() => undefined);
  ctx.effect(async () => {
    const store = await ready.then(
      (value) => value,
      () => undefined,
    );
    return store === undefined ? () => {} : () => store.close();
  }, "aw-plugin-usage storage");
  return ready;
}

export function registerUsageListener(ctx, ready, stats) {
  ctx.effect(function* () {
    yield ctx.on("session/event", (session, event) => {
      let classified;
      try {
        classified = classifyEvent(session?.id, event);
      } catch {
        stats.invalid += 1;
        return;
      }
      if (classified.status === "invalid") {
        stats.invalid += 1;
        return;
      }
      if (classified.status !== "record") return;
      ready.then(
        (store) => store.ledger.append(classified.entry),
        () => {
          stats.errors += 1;
        },
      );
    });
  }, "aw-plugin-usage ledger");
}

export function registerUsageTools(ctx, ready, pricing) {
  ctx.tools.register(
    defineTool({
      name: "aw_usage_report",
      description:
        "Aggregate recorded token usage and cost derived from the configured price table. Returns JSON with totals, byModel, bySession, byDay and stats; optional filters narrow by time range (epoch ms), sessionId, provider or model.",
      parameters: {
        sinceMs: { type: "number", description: "Only entries at or after this epoch-ms time (inclusive)" },
        untilMs: { type: "number", description: "Only entries at or before this epoch-ms time (inclusive)" },
        sessionId: { type: "string", description: "Only entries for this session id" },
        provider: { type: "string", description: "Only entries for this provider" },
        model: { type: "string", description: "Only entries for this model" },
      },
      output: {
        schema: { type: "string" },
        render: (_args, value) => [{ type: "text", text: value }],
      },
      async execute(args) {
        const store = await ready;
        const report = buildReport({
          entries: store.ledger.list(),
          pricing,
          filter: args ?? {},
          stats: store.ledger.stats(),
        });
        return JSON.stringify(report, null, 2);
      },
    }),
  );

  ctx.tools.register(
    defineTool({
      name: "aw_usage_tail",
      description:
        "Return the most recent usage ledger entries (newest first) as a JSON array. This call itself passes the approval gate and is audited when an audit plugin is loaded.",
      parameters: {
        limit: { type: "number", description: "How many entries to return, 1-100 (default 20)" },
      },
      output: {
        schema: { type: "string" },
        render: (_args, value) => [{ type: "text", text: value }],
      },
      async execute(args) {
        const store = await ready;
        return JSON.stringify(store.ledger.recent(args?.limit), null, 2);
      },
    }),
  );
}
