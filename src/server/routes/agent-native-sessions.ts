/**
 * 宿主形态原生会话目录（arch/08 宿主形态）：列出 Agent 所在机器上该后端
 * 既有的 CLI 原生会话，供 Web 会话配置按 id 恢复/交接。
 *
 * 列举是异步的：POST refresh 只登记请求，随 aw-node 的 `/host/pull` 下发；
 * aw-node 回传后 GET 命中快照。仅宿主形态且已绑机器时开放。
 */
import type { FastifyInstance } from "fastify";
import type { HostedCatalogStore } from "../../session/hosted/catalog.js";
import type { Db } from "../../store/database.js";
import { findAgentById } from "../../store/repositories/agent.js";
import {
  findAgentConversation,
  type AgentConversation,
} from "../../store/repositories/agent-conversation.js";
import {
  requireCsrf,
  requireIdempotencyKey,
  requireSession,
} from "../middleware/session.js";

export interface AgentNativeSessionsRoutesOptions {
  db: Db;
  catalog: HostedCatalogStore;
  now?: () => number;
}

type ResolveResult =
  | { ok: true; machineId: string; conversation: AgentConversation }
  | { ok: false; status: 404 | 409; code: "NOT_FOUND" | "CONFLICT"; message: string };

async function resolveHostedTarget(db: Db, agentId: string): Promise<ResolveResult> {
  const agent = await findAgentById(db, agentId);
  if (agent === undefined) {
    return { ok: false, status: 404, code: "NOT_FOUND", message: `Agent ${agentId} 未注册` };
  }
  const conversation = await findAgentConversation(db, agentId);
  if (conversation === undefined || conversation.mode !== "hosted") {
    return { ok: false, status: 409, code: "CONFLICT", message: "仅宿主形态可列举原生会话" };
  }
  if (agent.machineId === null || agent.machineId === "") {
    return { ok: false, status: 409, code: "CONFLICT", message: "该 Agent 未绑定执行机" };
  }
  return { ok: true, machineId: agent.machineId, conversation };
}

export function registerAgentNativeSessionsRoutes(
  app: FastifyInstance,
  options: AgentNativeSessionsRoutesOptions,
): void {
  const { db, catalog } = options;
  const now = options.now ?? Date.now;
  const session = requireSession(db, now);
  const writeGuards = [session, requireCsrf(), requireIdempotencyKey()];

  app.get("/api/agents/:id/native-sessions", { preHandler: session }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const resolved = await resolveHostedTarget(db, id);
    if (!resolved.ok) {
      return reply
        .code(resolved.status)
        .send({ error: { code: resolved.code, message: resolved.message } });
    }
    return { nativeSessions: catalog.view(id, resolved.conversation.backend) };
  });

  app.post(
    "/api/agents/:id/native-sessions/refresh",
    { preHandler: writeGuards },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const resolved = await resolveHostedTarget(db, id);
      if (!resolved.ok) {
        return reply
          .code(resolved.status)
          .send({ error: { code: resolved.code, message: resolved.message } });
      }
      catalog.request({
        machineId: resolved.machineId,
        agentId: id,
        backend: resolved.conversation.backend,
      });
      return { nativeSessions: catalog.view(id, resolved.conversation.backend) };
    },
  );
}
