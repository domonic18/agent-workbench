// 对 DSH API 的直接调用只出现在这一层:apiVersion v1alpha1 是易变面,升级宿主时只改这里。
import Schema from "@deepseek-ai/schemastery";
import { defineDomain, domainTable } from "@deepseek-ai/dsh-storage-domain";
import { z } from "zod";
import { AGENT_KINDS } from "./config.js";
import { createAgentsStore } from "./store.js";
import { EVENT_TYPES } from "./store-records.js";

const ISO_TIME = z.iso.datetime({ precision: 3 });
const HEX64 = z.string().regex(/^[0-9a-f]{64}$/);

// 与 store-records.js 的 *Problems 同形(纯模块不依赖 zod,无法复用)
const WORKSPACE_SCHEMA = z
  .object({
    id: HEX64,
    path: z.string().min(1),
    name: z.string().min(1),
    addedAt: ISO_TIME,
  })
  .strict();

const CONVERSATION_SCHEMA = z
  .object({
    id: z.string().min(1),
    workspaceId: HEX64,
    agentId: z.string().min(1),
    kind: z.enum(AGENT_KINDS),
    title: z.string(),
    createdAt: ISO_TIME,
    updatedAt: ISO_TIME,
    status: z.enum(["idle", "running", "error"]),
    agentSessionRef: z.string().min(1).exactOptional(),
    model: z.string().min(1).exactOptional(),
    permissionMode: z.string().min(1).exactOptional(),
    resolvedModel: z.string().min(1).exactOptional(),
  })
  .strict();

const TRANSCRIPT_SCHEMA = z
  .object({
    conversationId: z.string().min(1),
    seq: z.number().int().min(0),
    at: ISO_TIME,
    event: z.object({ type: z.enum(EVENT_TYPES) }).passthrough(),
  })
  .strict();

const AGENTS_DOMAIN = defineDomain({
  name: "aw_agents",
  version: 1,
  layout: "per-record",
  invalidRecords: "backup-and-skip",
  tables: {
    workspaces: domainTable(WORKSPACE_SCHEMA),
    conversations: domainTable(CONVERSATION_SCHEMA),
    transcript: domainTable(TRANSCRIPT_SCHEMA),
  },
});

export function createConfig() {
  return Schema.object({
    agents: Schema.array(
      Schema.object({
        id: Schema.string().min(1).required().description("Agent 标识;与内置项同 id 时覆盖其 command/args"),
        kind: Schema.union([
          Schema.const("claude-code"),
          Schema.const("codex"),
          Schema.const("workbuddy"),
          Schema.const("acp"),
        ])
          .required()
          .description("协议类型:claude-code / codex / workbuddy 走各自协议,acp 走通用 ACP"),
        label: Schema.string().description("显示名"),
        command: Schema.string().description("可执行文件或命令名(经 PATH 解析)"),
        args: Schema.array(Schema.string()).description("启动参数"),
      }),
    )
      .default([])
      .description("自定义 / 覆盖 Agent 目录项;不提供 env 字段,子进程原样继承宿主环境"),
  });
}

export function openAgentsStore(ctx) {
  const ready = ctx.storageDomain.open(AGENTS_DOMAIN).then((domain) => ({
    store: createAgentsStore({
      workspaces: domain.table("workspaces"),
      conversations: domain.table("conversations"),
      transcript: domain.table("transcript"),
    }),
    close: () => domain.close(),
  }));
  ready.catch(() => undefined);
  ctx.effect(async () => {
    const opened = await ready.then(
      (value) => value,
      () => undefined,
    );
    return opened === undefined ? () => {} : () => opened.close();
  }, "aw-plugin-agents storage");
  return ready;
}

export function registerAgentsRoutes(ctx, routes) {
  ctx.effect(function* () {
    for (const route of routes) {
      yield ctx.connection.fetch.register({
        path: route.path,
        methods: route.methods,
        requestBody: route.requestBody,
        fetch: route.fetch,
      });
    }
  }, "aw-plugin-agents routes");
}

export function provideService(ctx, serviceName, value) {
  return ctx.provide(serviceName, value);
}

export function getService(ctx, serviceName) {
  return ctx.get(serviceName);
}

export function onDispose(ctx, label, cleanup) {
  ctx.effect(() => cleanup, label);
}
