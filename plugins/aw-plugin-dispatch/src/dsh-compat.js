// 对 DSH API 的直接调用只出现在这一层:apiVersion v1alpha1 是易变面,升级宿主时只改这里。
import Schema from "@deepseek-ai/schemastery";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { defineDomain, domainTable } from "@deepseek-ai/dsh-storage-domain";
import { z } from "zod";
import { DISPATCH_DEFAULTS } from "./config.js";
import { STORE_UNAVAILABLE } from "./routes.js";
import { createDispatchStore } from "./store.js";
import { HOLD_REASONS, ITEM_STATES, MAX_PROMPT, MAX_TITLE } from "./store-records.js";

const ISO_TIME = z.iso.datetime({ precision: 3 });

// 与 store-records.js 的 itemProblems 同形(纯模块不依赖 zod,无法复用)
const ITEM_SCHEMA = z
  .object({
    id: z.string().min(1),
    title: z.string().min(1).max(MAX_TITLE),
    prompt: z.string().min(1).max(MAX_PROMPT),
    agentId: z.string().min(1),
    workspaceId: z.string().min(1),
    state: z.enum(ITEM_STATES),
    holdReason: z.enum(HOLD_REASONS).exactOptional(),
    heldAt: ISO_TIME.exactOptional(),
    conversationId: z.string().min(1).exactOptional(),
    error: z.string().min(1).exactOptional(),
    createdAt: ISO_TIME,
    updatedAt: ISO_TIME,
  })
  .strict();

const DISPATCH_DOMAIN = defineDomain({
  name: "aw_dispatch",
  version: 1,
  layout: "per-record",
  invalidRecords: "backup-and-skip",
  tables: {
    items: domainTable(ITEM_SCHEMA),
  },
});

export function createConfig() {
  return Schema.object({
    tickMs: Schema.natural().min(1000).default(DISPATCH_DEFAULTS.tickMs).description("派工轮询间隔（毫秒）"),
    maxMachineSessions: Schema.natural()
      .min(1)
      .default(DISPATCH_DEFAULTS.maxMachineSessions)
      .description("G4 机级活跃会话上限（运行中对话 + 活跃会话文件按会话 id 去重）"),
    busySessionWindowMs: Schema.natural()
      .min(1000)
      .default(DISPATCH_DEFAULTS.busySessionWindowMs)
      .description("首轮无基线时会话文件按窗口内新出现判活跃（毫秒）"),
    backoffRounds: Schema.natural()
      .min(1)
      .default(DISPATCH_DEFAULTS.backoffRounds)
      .description("同一 Agent 连续被挡多少轮触发退避"),
    backoffMs: Schema.natural().min(1000).default(DISPATCH_DEFAULTS.backoffMs).description("退避时长（毫秒）"),
    gitTimeoutMs: Schema.natural().min(100).default(DISPATCH_DEFAULTS.gitTimeoutMs).description("G3 git status 探测超时（毫秒）"),
    sessionRoots: Schema.array(Schema.string())
      .default([])
      .description("会话文件根目录（每个根下按 <项目目录>/<uuid>.jsonl 采样）；空 = ~/.claude/projects"),
  });
}

export function openDispatchStore(ctx) {
  const ready = ctx.storageDomain.open(DISPATCH_DOMAIN).then((domain) => ({
    store: createDispatchStore({ items: domain.table("items") }),
    close: () => domain.close(),
  }));
  ready.catch(() => undefined);
  ctx.effect(async () => {
    const opened = await ready.then(
      (value) => value,
      () => undefined,
    );
    return opened === undefined ? () => {} : () => opened.close();
  }, "aw-plugin-dispatch storage");
  return ready;
}

export function registerDispatchRoutes(ctx, routes) {
  ctx.effect(function* () {
    for (const route of routes) {
      yield ctx.connection.fetch.register({
        path: route.path,
        methods: route.methods,
        requestBody: route.requestBody,
        fetch: route.fetch,
      });
    }
  }, "aw-plugin-dispatch routes");
}

export function getService(ctx, serviceName) {
  return ctx.get(serviceName);
}

export function onDispose(ctx, label, cleanup) {
  ctx.effect(() => cleanup, label);
}

export function registerDispatchTools(ctx, getManager) {
  ctx.tools.register(
    defineTool({
      name: "aw_dispatch_add",
      description:
        "Add a pending work item to the dispatch queue for an external agent (identified by an aw-plugin-agents workspace id). The item is gated each round and, once approved, runs as an aw-plugin-agents conversation. Returns JSON {ok, item} or {ok:false, error}.",
      parameters: {
        prompt: { type: "string", required: true, description: "Message to send to the external agent when dispatched" },
        agentId: { type: "string", required: true, description: "External agent id from aw-plugin-agents catalog, e.g. claude-code" },
        workspaceId: { type: "string", required: true, description: "Workspace id from aw-plugin-agents (/api/aw-agents/state)" },
        title: { type: "string", description: "Short item title; defaults to the first line of prompt" },
      },
      output: {
        schema: { type: "string" },
        render: (_args, value) => [{ type: "text", text: value }],
      },
      async execute(args) {
        const manager = await getManager();
        if (manager === undefined) return JSON.stringify({ ok: false, error: STORE_UNAVAILABLE });
        return JSON.stringify(await manager.addItem(args ?? {}), null, 2);
      },
    }),
  );

  ctx.tools.register(
    defineTool({
      name: "aw_dispatch_list",
      description:
        "List all dispatch work items as a JSON array (pending incl. held items, running with conversationId, done/failed/cancelled).",
      parameters: {},
      output: {
        schema: { type: "string" },
        render: (_args, value) => [{ type: "text", text: value }],
      },
      async execute() {
        const manager = await getManager();
        if (manager === undefined) return JSON.stringify({ ok: false, error: STORE_UNAVAILABLE });
        return JSON.stringify(manager.listItems(), null, 2);
      },
    }),
  );

  ctx.tools.register(
    defineTool({
      name: "aw_dispatch_cancel",
      description:
        "Cancel a pending or running dispatch work item. A running item also cancels its aw-plugin-agents conversation. Returns JSON {ok} or {ok:false, error}.",
      parameters: {
        id: { type: "string", required: true, description: "Work item id from aw_dispatch_list" },
      },
      output: {
        schema: { type: "string" },
        render: (_args, value) => [{ type: "text", text: value }],
      },
      async execute(args) {
        const manager = await getManager();
        if (manager === undefined) return JSON.stringify({ ok: false, error: STORE_UNAVAILABLE });
        const result = await manager.cancelItem(args?.id);
        return JSON.stringify(result.ok ? { ok: true } : result, null, 2);
      },
    }),
  );
}
