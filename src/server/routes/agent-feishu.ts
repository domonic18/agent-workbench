/**
 * 托管 Agent 的飞书应用凭据（arch/08 §5.1）。
 *
 * 密钥**只写不读**：GET 只回 appId 与「配没配」，app secret 一律不出库；
 * 沿用 2026-11-26「运行时凭据入 system_config」的取舍（库内明文、备份含凭据）。
 *
 * 凭据或托管开关一变就要重连长连接，所以写完立刻触发一次对齐。
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { CONSOLE_ADMIN } from "../../shared/constants.js";
import type { Db } from "../../store/database.js";
import { findAgentById } from "../../store/repositories/agent.js";
import {
  deleteAgentFeishuCredential,
  readAgentFeishuCredential,
  writeAgentFeishuCredential,
} from "../../store/repositories/agent-feishu-credential.js";
import { requireCsrf, requireIdempotencyKey, requireSession } from "../middleware/session.js";
import { invalidSchema } from "./http.js";

export interface AgentFeishuRoutesOptions {
  db: Db;
  now?: () => number;
  /** 凭据变化后重连托管长连接 */
  onChanged?: () => Promise<void>;
}

const credentialSchema = z.object({
  appId: z.string().trim().min(1).max(128),
  appSecret: z.string().trim().min(1).max(128),
});

export function registerAgentFeishuRoutes(
  app: FastifyInstance,
  options: AgentFeishuRoutesOptions,
): void {
  const { db } = options;
  const now = options.now ?? Date.now;
  const session = requireSession(db, now);
  const writeGuards = [session, requireCsrf(), requireIdempotencyKey()];

  app.get("/api/agents/:id/feishu-credential", { preHandler: session }, async (request, reply) => {
    const { id } = request.params as { id: string };
    if ((await findAgentById(db, id)) === undefined) {
      return reply.code(404).send({ error: { code: "NOT_FOUND", message: `Agent ${id} 未注册` } });
    }
    const credential = await readAgentFeishuCredential(db, id);
    return {
      agentId: id,
      configured: credential !== undefined,
      appId: credential?.appId ?? null,
    };
  });

  app.put("/api/agents/:id/feishu-credential", { preHandler: writeGuards }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = credentialSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return invalidSchema(reply, parsed.error);
    }
    if ((await findAgentById(db, id)) === undefined) {
      return reply.code(404).send({ error: { code: "NOT_FOUND", message: `Agent ${id} 未注册` } });
    }
    await writeAgentFeishuCredential(db, {
      agentId: id,
      appId: parsed.data.appId,
      appSecret: parsed.data.appSecret,
      now: now(),
      updatedBy: CONSOLE_ADMIN,
    });
    await options.onChanged?.();
    return { ok: true, agentId: id };
  });

  app.delete(
    "/api/agents/:id/feishu-credential",
    { preHandler: writeGuards },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      if ((await findAgentById(db, id)) === undefined) {
        return reply
          .code(404)
          .send({ error: { code: "NOT_FOUND", message: `Agent ${id} 未注册` } });
      }
      await deleteAgentFeishuCredential(db, id);
      await options.onChanged?.();
      return { ok: true, agentId: id };
    },
  );
}
