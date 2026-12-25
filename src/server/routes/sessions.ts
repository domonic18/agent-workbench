/**
 * 会话屏的 HTTP 面（arch/08 §7.1）。
 *
 * 输入（消息、待批处置）走 `src/session/input/` 的判定链；输出（事件流）走
 * `src/session/bus/` 的 WS 端点（`src/server/session/stream.ts`）。
 * 本文件只做「HTTP ↔ 会话层」这一层。
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AttachmentStore } from "../../session/mirror/attachments.js";
import type { SessionBus } from "../../session/bus/service.js";
import type { SessionInputService } from "../../session/input/contracts.js";
import { conversationSurface } from "../../session/input/service.js";
import { CONSOLE_ADMIN } from "../../shared/constants.js";
import type { Db } from "../../store/database.js";
import {
  findAgentConversation,
  listAgentConversations,
} from "../../store/repositories/agent-conversation.js";
import {
  findIdempotencyResource,
  saveIdempotencyResource,
} from "../../store/repositories/idempotency.js";
import {
  findSessionConversation,
  listSessionConversations,
} from "../../store/repositories/session-conversation.js";
import { listSessionEvents } from "../../store/repositories/session-event.js";
import {
  requireCsrf,
  requireIdempotencyKey,
  requireSession,
} from "../middleware/session.js";
import { invalidSchema } from "./http.js";

export interface SessionRoutesOptions {
  db: Db;
  bus: SessionBus;
  input: SessionInputService;
  /** 镜像附件落盘;注入才注册附件取回路由 */
  attachments?: AttachmentStore;
  now?: () => number;
}

const createSchema = z.object({
  agentId: z.string().trim().min(1).max(128),
});

const messageSchema = z.object({
  content: z.string().min(1).max(64_000),
});

const actionSchema = z.object({
  interruptId: z.string().trim().min(1).max(256),
  decision: z.enum(["allow", "deny", "allow_all", "cancel"]),
});

export function registerSessionRoutes(app: FastifyInstance, options: SessionRoutesOptions): void {
  const { db, bus, input } = options;
  const now = options.now ?? Date.now;
  const session = requireSession(db, now);
  const writeGuards = [session, requireCsrf(), requireIdempotencyKey()];

  /** 会话清单：按最近活跃排序，带状态与未决待批数 */
  app.get("/api/sessions", { preHandler: session }, async (request) => {
    const query = request.query as { agentId?: string };
    const rows = await listSessionConversations(db, {
      ...(query.agentId === undefined ? {} : { agentId: query.agentId }),
    });
    const pending = await bus.pendingInterruptCounts(rows.map((row) => row.streamKey));
    const conversations = new Map(
      (await listAgentConversations(db)).map((item) => [item.agentId, item]),
    );
    return {
      items: await Promise.all(
        rows.map(async (row) => ({
          streamKey: row.streamKey,
          agentId: row.agentId,
          origin: row.origin,
          chatId: row.chatId,
          updatedAt: row.updatedAt,
          surface: conversationSurface(conversations.get(row.agentId)),
          running: bus.latestRunStatus(row.streamKey) === "running",
          pendingInterrupts: pending.get(row.streamKey) ?? 0,
          connected: await input.agentConnected(row.agentId),
        })),
      ),
    };
  });

  /** 建一条 Web 起源的会话；流键由控制台生成（两个面用同一把键即同一会话） */
  app.post("/api/sessions", { preHandler: writeGuards }, async (request, reply) => {
    const parsed = createSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return invalidSchema(reply, parsed.error);
    }
    const created = await input.createWebSession(parsed.data.agentId);
    if (!created.ok) {
      return reply.code(409).send({ error: { code: created.code, message: created.error } });
    }
    return reply.code(201).send({ streamKey: created.streamKey, agentId: parsed.data.agentId });
  });

  /** 会话详情：绑定 + 最近事件 */
  app.get("/api/sessions/:key", { preHandler: session }, async (request, reply) => {
    const { key } = request.params as { key: string };
    const binding = await findSessionConversation(db, key);
    if (binding === undefined) {
      return reply.code(404).send({ error: { code: "NOT_FOUND", message: "会话不存在" } });
    }
    const query = request.query as { afterSeq?: string };
    const afterSeq = query.afterSeq === undefined ? undefined : Number(query.afterSeq);
    const events = await listSessionEvents(
      db,
      afterSeq === undefined || Number.isNaN(afterSeq) ? { streamKey: key } : { streamKey: key, afterSeq },
    );
    return {
      session: {
        streamKey: binding.streamKey,
        agentId: binding.agentId,
        origin: binding.origin,
        chatId: binding.chatId,
        updatedAt: binding.updatedAt,
        surface: conversationSurface(await findAgentConversation(db, binding.agentId)),
      },
      events,
    };
  });

  /** Web 侧发消息：过判定链后注入上游 */
  app.post("/api/sessions/:key/messages", { preHandler: writeGuards }, async (request, reply) => {
    const { key } = request.params as { key: string };
    const parsed = messageSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return invalidSchema(reply, parsed.error);
    }
    const idempotencyKey = String(request.headers["idempotency-key"]);
    const scope = `session.message:${key}`;
    const existing = await findIdempotencyResource(db, scope, idempotencyKey);
    if (existing !== undefined) {
      return { runId: existing, replayed: true };
    }
    const result = await input.submitMessage({
      streamKey: key,
      content: parsed.data.content,
      origin: "web",
      actor: CONSOLE_ADMIN,
    });
    if (!result.ok) {
      return reply.code(409).send({
        error: { code: result.code, message: result.error, ...(result.missing === undefined ? {} : { missing: result.missing }) },
      });
    }
    await saveIdempotencyResource(db, {
      scope,
      key: idempotencyKey,
      resourceId: result.runId,
      createdAt: now(),
    });
    return { runId: result.runId, replyCtx: result.replyCtx };
  });

  /** Web 侧处置待批：构造 resume 并回注上游 */
  app.post("/api/sessions/:key/actions", { preHandler: writeGuards }, async (request, reply) => {
    const { key } = request.params as { key: string };
    const parsed = actionSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return invalidSchema(reply, parsed.error);
    }
    const result = await input.submitDecision({
      streamKey: key,
      interruptId: parsed.data.interruptId,
      decision: parsed.data.decision,
      origin: "web",
      actor: CONSOLE_ADMIN,
    });
    if (!result.ok) {
      return reply.code(409).send({ error: { code: result.code, message: result.error } });
    }
    if (result.alreadyHandled === true) {
      return { alreadyHandled: true };
    }
    return { runId: result.runId, replyCtx: result.replyCtx };
  });

  /** 未决待批（会话屏渲染待批卡片用） */
  app.get("/api/sessions/:key/interrupts", { preHandler: session }, async (request) => {
    const { key } = request.params as { key: string };
    return { items: await bus.pendingInterrupts(key) };
  });

  /**
   * 镜像附件取回（arch/08 镜像节）：字节已由 aw-node 推来落盘，这里代理给前端。
   * 登录态 + 会话绑定双校验；MIME 用落盘时记录的原值，图片才能内联渲染。
   */
  if (options.attachments !== undefined) {
    const attachments = options.attachments;
    app.get(
      "/api/sessions/:key/attachments/:id",
      { preHandler: session },
      async (request, reply) => {
        const { key, id } = request.params as { key: string; id: string };
        const binding = await findSessionConversation(db, key);
        if (binding === undefined) {
          return reply.code(404).send({ error: { code: "NOT_FOUND", message: "会话不存在" } });
        }
        const file = attachments.read(key, id);
        if (file === undefined) {
          return reply.code(404).send({ error: { code: "NOT_FOUND", message: "附件不存在" } });
        }
        return reply
          .header("content-type", file.mime ?? "application/octet-stream")
          .header("cache-control", "private, max-age=3600")
          .send(file.bytes);
      },
    );
  }
}
