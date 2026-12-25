/**
 * 会话形态开关（arch/08 §2 / §9）。
 *
 * `mode=managed`：该 Agent 的飞书入口交给控制台（cc-connect 的 `platforms`
 * 从 `feishu` 换成 `cloud_web` 指向控制台网关）。`mode=hosted`：由 Agent 所在机器的
 * aw-node 拉起后端 CLI，飞书入口同样由控制台接管。**经典形态不受影响**——
 * 开关只改控制台侧的绑定与指引，不动 cc-connect 的配置。
 * 宿主与飞书镜像互斥（进入宿主强制关镜像）；形态或镜像开关变化时在途注入作废、
 * 开着的轮次判截断。
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { CONSOLE_PLATFORM } from "../../session/keys/keys.js";
import type { SessionBus } from "../../session/bus/service.js";
import { CONVERSATION_MODES, type ConversationMode } from "../../shared/constants.js";
import { HOSTED_BACKENDS, type HostedBackend } from "../../shared/hosted-backends.js";
import { CWIP_PATH } from "../session/cwip.js";
import { hostedBackendSchema } from "./backend-schema.js";
import { invalidSchema } from "./http.js";
import type { Db } from "../../store/database.js";
import { findAgentById } from "../../store/repositories/agent.js";
import {
  findAgentConversation,
  upsertAgentConversation,
} from "../../store/repositories/agent-conversation.js";
import { failPendingSessionInjections } from "../../store/repositories/session-injection.js";
import {
  requireCsrf,
  requireIdempotencyKey,
  requireSession,
} from "../middleware/session.js";

export interface AgentConversationRoutesOptions {
  db: Db;
  /** 切换形态时把该 Agent 名下开着的轮次判截断（清理在途） */
  bus?: SessionBus;
  now?: () => number;
  /** 托管开关变化后重连托管长连接 */
  onChanged?: () => Promise<void>;
}

const conversationSchema = z.object({
  /** 缺省保留现值;首次未建绑定时按 classic */
  mode: z.enum(CONVERSATION_MODES).optional(),
  /** cc-connect 项目名;缺省保留现值 */
  ccProject: z.string().trim().max(200).optional(),
  /** cc-connect 里 cloud_web 平台实例名;缺省保留现值 */
  ccPlatformName: z.string().trim().min(1).max(64).optional(),
  /** 飞书会话镜像开关;缺省保留现值 */
  mirrorEnabled: z.boolean().optional(),
  /** 宿主形态的后端 CLI;缺省保留现值 */
  backend: hostedBackendSchema.optional(),
  /** 宿主形态绑定的后端原生会话 id（交接/恢复）;缺省保留现值,空串清空 */
  backendSessionId: z.string().trim().max(256).optional(),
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
        backend: record?.backend ?? HOSTED_BACKENDS[0],
        backendSessionId: record?.backendSessionId ?? "",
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
    const nextMode: ConversationMode = parsed.data.mode ?? existing?.mode ?? "classic";
    // 宿主形态由控制台自己的后端 CLI 交互,与飞书镜像（旁路观察 cc-connect）互斥
    if (nextMode === "hosted" && parsed.data.mirrorEnabled === true) {
      return reply.code(409).send({
        error: { code: "CONFLICT", message: "宿主形态与飞书镜像互斥，请先切走其中一个" },
      });
    }
    const nextMirror =
      nextMode === "hosted" ? false : (parsed.data.mirrorEnabled ?? existing?.mirrorEnabled ?? false);
    const previousBackend: HostedBackend = existing?.backend ?? HOSTED_BACKENDS[0];
    const nextBackend: HostedBackend = parsed.data.backend ?? previousBackend;
    // 后端切换：旧后端的原生会话 id 不再可用，清空后由 aw-node 按新后端重新建立
    const backendChanged = nextBackend !== previousBackend;
    const previousSessionId = existing?.backendSessionId ?? "";
    // 原生会话交接：控制台指定切到另一个后端原生会话（列表恢复 / 清空）
    const nextSessionId = backendChanged
      ? ""
      : (parsed.data.backendSessionId ?? previousSessionId);
    const sessionChanged = !backendChanged && nextSessionId !== previousSessionId;
    const record = await upsertAgentConversation(db, {
      agentId: id,
      mode: nextMode,
      ccProject: parsed.data.ccProject ?? existing?.ccProject ?? agent.project,
      ccPlatformName: parsed.data.ccPlatformName ?? existing?.ccPlatformName ?? CONSOLE_PLATFORM,
      mirrorEnabled: nextMirror,
      backend: nextBackend,
      backendSessionId: nextSessionId,
      enabledAt: now(),
    });
    // 形态 / 镜像开关 / 后端 / 原生会话变了：在途注入作废；离开或进入宿主形态时把开着的轮次判截断
    const previousMode = existing?.mode ?? "classic";
    const previousMirror = existing?.mirrorEnabled ?? false;
    if (
      previousMode !== record.mode ||
      previousMirror !== record.mirrorEnabled ||
      backendChanged ||
      sessionChanged
    ) {
      await failPendingSessionInjections(db, {
        agentId: id,
        error: backendChanged
          ? "会话后端已切换，在途注入作废"
          : sessionChanged
            ? "原生会话已切换，在途注入作废"
            : "会话形态已切换，在途注入作废",
        now: now(),
      });
      if (previousMode === "hosted" || record.mode === "hosted") {
        options.bus?.truncateRunsOfAgent(id);
      }
    }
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
