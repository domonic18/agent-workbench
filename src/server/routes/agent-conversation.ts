/**
 * 托管开关（arch/08 §2 / §9）。
 *
 * `mode=managed` 表示该 Agent 的飞书入口交给控制台：cc-connect 侧的 `platforms`
 * 从 `feishu` 换成 `cloud_web` 指向控制台网关。**经典形态不受影响**——
 * 开关只改控制台侧的绑定与指引，不动 cc-connect 的配置。
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { CONSOLE_PLATFORM } from "../../session/keys/keys.js";
import { CWIP_PATH } from "../session/cwip.js";
import { invalidSchema } from "./http.js";
import type { Db } from "../../store/database.js";
import { findAgentById } from "../../store/repositories/agent.js";
import {
  findAgentConversation,
  upsertAgentConversation,
  type ConversationMode,
} from "../../store/repositories/agent-conversation.js";
import {
  requireCsrf,
  requireIdempotencyKey,
  requireSession,
} from "../middleware/session.js";

export interface AgentConversationRoutesOptions {
  db: Db;
  now?: () => number;
  /** 托管开关变化后重连托管长连接 */
  onChanged?: () => Promise<void>;
}

const conversationSchema = z.object({
  /** 缺省保留现值;首次未建绑定时按 classic */
  mode: z.enum(["classic", "managed"]).optional(),
  /** cc-connect 项目名;缺省保留现值 */
  ccProject: z.string().trim().max(200).optional(),
  /** cc-connect 里 cloud_web 平台实例名;缺省保留现值 */
  ccPlatformName: z.string().trim().min(1).max(64).optional(),
  /** 飞书会话镜像开关;缺省保留现值 */
  mirrorEnabled: z.boolean().optional(),
});

export function registerAgentConversationRoutes(
  app: FastifyInstance,
  options: AgentConversationRoutesOptions,
): void {
  const { db } = options;
  const now = options.now ?? Date.now;
  const session = requireSession(db, now);
  const writeGuards = [session, requireCsrf(), requireIdempotencyKey()];

  app.get("/api/agents/:id/conversation", { preHandler: session }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const agent = await findAgentById(db, id);
    if (agent === undefined) {
      return reply.code(404).send({ error: { code: "NOT_FOUND", message: `Agent ${id} 未注册` } });
    }
    const record = await findAgentConversation(db, id);
    const mode: ConversationMode = record?.mode ?? "classic";
    return {
      conversation: {
        agentId: id,
        mode,
        ccProject: record?.ccProject ?? agent.project,
        ccPlatformName: record?.ccPlatformName ?? CONSOLE_PLATFORM,
        mirrorEnabled: record?.mirrorEnabled ?? false,
        enabledAt: record?.enabledAt ?? 0,
      },
      guide: managedGuide(record?.ccPlatformName ?? CONSOLE_PLATFORM),
    };
  });

  app.put("/api/agents/:id/conversation", { preHandler: writeGuards }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = conversationSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return invalidSchema(reply, parsed.error);
    }
    const agent = await findAgentById(db, id);
    if (agent === undefined) {
      return reply.code(404).send({ error: { code: "NOT_FOUND", message: `Agent ${id} 未注册` } });
    }
    // PUT 是补丁语义:缺省字段保留现值——镜像开关只动 mirrorEnabled,
    // 不该把定制过的 ccProject/ccPlatformName 冲回默认值
    const existing = await findAgentConversation(db, id);
    const record = await upsertAgentConversation(db, {
      agentId: id,
      mode: parsed.data.mode ?? existing?.mode ?? "classic",
      ccProject: parsed.data.ccProject ?? existing?.ccProject ?? agent.project,
      ccPlatformName: parsed.data.ccPlatformName ?? existing?.ccPlatformName ?? CONSOLE_PLATFORM,
      mirrorEnabled: parsed.data.mirrorEnabled ?? existing?.mirrorEnabled ?? false,
      enabledAt: now(),
    });
    await options.onChanged?.();
    return {
      conversation: record,
      guide: managedGuide(record.ccPlatformName),
    };
  });
}

/** 托管形态下 cc-connect 侧要改的配置指引（不含明文密钥） */
export function managedGuide(ccPlatformName: string): Record<string, unknown> {
  return {
    platformName: ccPlatformName,
    gatewayPath: CWIP_PATH,
    fields: {
      name: ccPlatformName,
      type: "cloud_web",
      ws_url: "wss://<控制台地址>/bridge/cwip?token=<Agent 令牌>",
    },
    note: "把 cc-connect 的 platforms 里该项目的 feishu 换成 cloud_web；令牌用 Agent 已有的接入令牌，控制台不存明文",
  };
}
