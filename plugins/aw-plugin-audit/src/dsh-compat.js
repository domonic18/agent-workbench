// 对 DSH API 的直接调用只出现在这一层:apiVersion v1alpha1 是易变面,升级宿主时只改这里。
import Schema from "@deepseek-ai/schemastery";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { defineDomain, domainTable } from "@deepseek-ai/dsh-storage-domain";
import { z } from "zod";
import { clampTailLimit, createAuditLog } from "./audit-log.js";

// 与 audit-record.js 的 recordProblems 同形(纯模块不依赖 zod,无法复用)
const DECISION_RECORD_SCHEMA = z
  .object({
    seq: z.number().int().min(1),
    at: z.iso.datetime({ precision: 3 }),
    callId: z.string().min(1),
    tool: z.string().min(1),
    verdict: z.enum(["allow", "deny", "ask", "cancel"]),
    source: z.enum(["policy", "downstream"]),
    rule: z.string().exactOptional(),
    reason: z.string().exactOptional(),
    sessionId: z.string().exactOptional(),
    argsHash: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();

const AUDIT_DOMAIN = defineDomain({
  name: "aw_audit",
  version: 1,
  layout: "per-record",
  invalidRecords: "backup-and-skip",
  tables: {
    decisions: domainTable(DECISION_RECORD_SCHEMA),
  },
});

export function createConfig() {
  return Schema.object({
    defaultDecision: Schema.union(["allow", "deny"]).default("allow"),
    rules: Schema.array(
      Schema.object({
        tool: Schema.string().min(1).required(),
        decision: Schema.union(["allow", "deny"]).required(),
        reason: Schema.string(),
      }),
    ).default([]),
  });
}

export function openAuditStore(ctx) {
  const ready = ctx.storageDomain.open(AUDIT_DOMAIN).then((domain) => ({
    log: createAuditLog(domain.table("decisions")),
    close: () => domain.close(),
  }));
  ready.catch(() => undefined);
  ctx.effect(async () => {
    const store = await ready.then(
      (value) => value,
      () => undefined,
    );
    return store === undefined ? () => {} : () => store.close();
  }, "aw-plugin-audit storage");
  return ready;
}

export function registerAuditGate(ctx, gate) {
  ctx.effect(function* () {
    yield ctx.on("tools/pre-execute", gate, { prepend: true });
  }, "aw-plugin-audit gate");
}

export function registerAuditTail(ctx, ready) {
  ctx.tools.register(
    defineTool({
      name: "aw_audit_tail",
      description:
        "Return the most recent audit gate decisions (newest first) as a JSON array. This call itself passes the gate and is audited.",
      parameters: {
        limit: { type: "number", description: "How many records to return, 1-100 (default 20)" },
      },
      output: {
        schema: { type: "string" },
        render: (_args, value) => [{ type: "text", text: value }],
      },
      async execute(args) {
        const store = await ready;
        return JSON.stringify(store.log.recent(clampTailLimit(args?.limit)), null, 2);
      },
    }),
  );
}
