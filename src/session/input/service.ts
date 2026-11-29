/**
 * 会话输入路径（arch/08 §6）。
 *
 * 两个面走**同一条链**，只有入口不同：飞书消息与 Web 输入都过判定链、都落审计、
 * 都经 CWIP 注入上游。Web 不是后门。
 *
 * 判定链的项：解析流键 → 绑定 Agent（须存在、active、已托管）→ 内容校验
 * → 上游在线 → 未决待批须先处置 → 注入。
 */
import type { ResumeEntry } from "@ag-ui/core";
import type { SessionDecision, SessionOrigin } from "../../shared/constants.js";
import type { Db } from "../../store/database.js";
import { findAgentById } from "../../store/repositories/agent.js";
import {
  findAgentConversation,
  type AgentConversation,
} from "../../store/repositories/agent-conversation.js";
import {
  findSessionConversation,
  touchSessionConversation,
  upsertSessionConversation,
} from "../../store/repositories/session-conversation.js";
import type { SessionBus } from "../bus/service.js";
import {
  parseSessionKey,
  platformSegment,
  WEB_USER_ID,
  webScope,
  webSessionKey,
} from "../keys/keys.js";

/** 注入上游所需的窄接口；CWIP 网关满足它，测试可用假实现 */
export interface SessionUpstream {
  isConnected(agentId: string): boolean;
  injectMessage(input: {
    agentId: string;
    sessionKey: string;
    content: string;
    chatId?: string | undefined;
    userId?: string | undefined;
    replyCtx?: string | undefined;
    msgId?: string | undefined;
  }): boolean;
  sendCardAction(input: {
    agentId: string;
    sessionKey: string;
    action: string;
    replyCtx?: string | undefined;
  }): boolean;
}

export type SessionInputErrorCode =
  | "EMPTY_CONTENT"
  | "CONTENT_TOO_LONG"
  | "INVALID_STREAM_KEY"
  | "SESSION_NOT_FOUND"
  | "AGENT_NOT_FOUND"
  | "AGENT_NOT_ACTIVE"
  | "NOT_MANAGED"
  | "AGENT_OFFLINE"
  | "PENDING_INTERRUPT"
  | "UPSTREAM_REJECTED";

export type SessionInputError = {
  ok: false;
  error: string;
  code: SessionInputErrorCode;
  missing?: string[];
};

/** 发消息的结果：成功必带本轮的 runId 与 replyCtx */
export type SessionMessageResult =
  | { ok: true; runId: string; replyCtx: string; streamKey: string }
  | SessionInputError;

/**
 * 处置待批的结果：`alreadyHandled` 为真表示这一项已处置过（幂等重放），
 * 此时没有新一轮，runId / replyCtx 不存在——不拿空串充数。
 */
export type SessionDecisionResult =
  | { ok: true; alreadyHandled?: false; runId: string; replyCtx: string; streamKey: string }
  | { ok: true; alreadyHandled: true; streamKey: string }
  | SessionInputError;

export interface SessionInputOptions {
  db: Db;
  bus: SessionBus;
  upstream: SessionUpstream;
  now?: () => number;
}

/** 单条输入的上限；超出即拒，不做截断 */
export const MAX_CONTENT_LENGTH = 8000;

/** 上游权限动作前缀（arch/08 §3.2：靠按钮 Data 的 `perm:` 前缀判定待批） */
const PERM_ACTION: Record<SessionDecision, string> = {
  allow: "perm:allow",
  deny: "perm:deny",
  allow_all: "perm:allow_all",
  cancel: "perm:deny",
};

export interface SessionInputService {
  /** 建一条 Web 起源的会话绑定，返回流键 */
  createWebSession(agentId: string): Promise<{ ok: true; streamKey: string } | { ok: false; error: string; code: SessionInputErrorCode }>;
  /** 该 Agent 是否连着会话网关（清单页判「连接中断」用） */
  agentConnected(agentId: string): boolean;
  submitMessage(input: {
    streamKey: string;
    content: string;
    origin: SessionOrigin;
    actor?: string | undefined;
  }): Promise<SessionMessageResult>;
  submitDecision(input: {
    streamKey: string;
    interruptId: string;
    decision: SessionDecision;
    origin: SessionOrigin;
    actor?: string | undefined;
  }): Promise<SessionDecisionResult>;
}

export function createSessionInputService(options: SessionInputOptions): SessionInputService {
  const { db, bus, upstream } = options;
  const now = options.now ?? Date.now;

  async function resolveBinding(
    streamKey: string,
  ): Promise<
    | { ok: true; agentId: string; chatId: string | null; userId: string }
    | { ok: false; error: string; code: SessionInputErrorCode }
  > {
    const parts = parseSessionKey(streamKey);
    if (parts === undefined) {
      return { ok: false, error: "会话键不合法", code: "INVALID_STREAM_KEY" };
    }
    const binding = await findSessionConversation(db, streamKey);
    if (binding === undefined) {
      return { ok: false, error: "会话不存在", code: "SESSION_NOT_FOUND" };
    }
    // 键的第一段是平台实例名，与绑定里记的必须一致（arch/08 §4.1）
    if (parts.platform !== binding.platform) {
      return { ok: false, error: "会话键不合法", code: "INVALID_STREAM_KEY" };
    }
    return {
      ok: true,
      agentId: binding.agentId,
      chatId: binding.chatId,
      userId: binding.userId,
    };
  }

  /** 判定链的共同部分：Agent 存在、active、已托管；发送类动作还要求上游在线 */
  async function checkAgent(
    agentId: string,
    options: { requireConnected: boolean },
  ): Promise<
    | { ok: true; conversation: AgentConversation }
    | { ok: false; error: string; code: SessionInputErrorCode }
  > {
    const agent = await findAgentById(db, agentId);
    if (agent === undefined) {
      return { ok: false, error: "Agent 不存在", code: "AGENT_NOT_FOUND" };
    }
    if (agent.status !== "active") {
      return { ok: false, error: "Agent 未处于 active 状态", code: "AGENT_NOT_ACTIVE" };
    }
    const conversation = await findAgentConversation(db, agentId);
    if (conversation === undefined || conversation.mode !== "managed") {
      return {
        ok: false,
        error: "该 Agent 未开启托管会话，不能从控制台发起会话",
        code: "NOT_MANAGED",
      };
    }
    if (options.requireConnected && !upstream.isConnected(agentId)) {
      return { ok: false, error: "Agent 未连入会话网关", code: "AGENT_OFFLINE" };
    }
    return { ok: true, conversation };
  }

  return {
    agentConnected(agentId) {
      return upstream.isConnected(agentId);
    },
    async createWebSession(agentId) {
      const checked = await checkAgent(agentId, { requireConnected: false });
      if (!checked.ok) {
        return { ok: false, error: checked.error, code: checked.code };
      }
      // 键的第一段是该 Agent 的 cloud_web 平台实例名，须与 cc-connect 配置一致
      const platform = platformSegment(checked.conversation.ccPlatformName);
      const streamKey = webSessionKey(agentId, platform);
      await upsertSessionConversation(db, {
        streamKey,
        agentId,
        platform,
        scope: webScope(agentId),
        userId: WEB_USER_ID,
        chatId: null,
        origin: "web",
        now: now(),
      });
      return { ok: true, streamKey };
    },

    async submitMessage(input) {
      const content = input.content.trim();
      if (content === "") {
        return { ok: false, error: "消息不能为空", code: "EMPTY_CONTENT" };
      }
      if (content.length > MAX_CONTENT_LENGTH) {
        return {
          ok: false,
          error: `消息过长（上限 ${MAX_CONTENT_LENGTH} 字）`,
          code: "CONTENT_TOO_LONG",
        };
      }
      const binding = await resolveBinding(input.streamKey);
      if (!binding.ok) {
        return { ok: false, error: binding.error, code: binding.code };
      }
      const checked = await checkAgent(binding.agentId, { requireConnected: true });
      if (!checked.ok) {
        return { ok: false, error: checked.error, code: checked.code };
      }
      const started = await bus.startRun({
        streamKey: input.streamKey,
        origin: input.origin,
        agentId: binding.agentId,
        message: content,
        ...(input.actor === undefined ? {} : { actor: input.actor }),
      });
      if (!started.ok) {
        return {
          ok: false,
          error: started.error,
          code: "PENDING_INTERRUPT",
          missing: started.missing,
        };
      }
      const injected = upstream.injectMessage({
        agentId: binding.agentId,
        sessionKey: input.streamKey,
        content,
        replyCtx: started.replyCtx,
        // msg_id 供上游去重；一轮一个，重复投递不会变成两条输入
        msgId: started.runId,
        ...(binding.chatId === null ? {} : { chatId: binding.chatId }),
        userId: binding.userId,
      });
      if (!injected) {
        // 注入没发出去：该轮不会有终态，判截断且**不补** RUN_FINISHED
        bus.markTruncated(input.streamKey, started.runId);
        return { ok: false, error: "上游未接受注入", code: "UPSTREAM_REJECTED" };
      }
      await touchSessionConversation(db, input.streamKey, now());
      return {
        ok: true,
        runId: started.runId,
        replyCtx: started.replyCtx,
        streamKey: input.streamKey,
      };
    },

    async submitDecision(input) {
      const binding = await resolveBinding(input.streamKey);
      if (!binding.ok) {
        return { ok: false, error: binding.error, code: binding.code };
      }
      const checked = await checkAgent(binding.agentId, { requireConnected: true });
      if (!checked.ok) {
        return { ok: false, error: checked.error, code: checked.code };
      }
      const pending = await bus.pendingInterrupts(input.streamKey);
      const target = pending.find((item) => item.id === input.interruptId);
      if (target === undefined) {
        // 幂等：同一 interruptId 只接受一次处置，重复点击返回既有结果
        return { ok: true, alreadyHandled: true, streamKey: input.streamKey };
      }
      const entries: ResumeEntry[] = pending.map((item) =>
        item.id === target.id
          ? {
              interruptId: item.id,
              status: input.decision === "cancel" ? "cancelled" : "resolved",
              payload: { decision: input.decision },
            }
          : {
              // 上游一次只阻塞一个权限请求；同流其余未决项随本次一并放弃
              interruptId: item.id,
              status: "cancelled",
              payload: { reason: "superseded" },
            },
      );
      // 答复沿用原轮的 reply_ctx：上游按它把答复送回同一轮（arch/08 §3.5 第 13 条）
      const replyCtx = target.replyCtx;
      const started = await bus.startRun({
        streamKey: input.streamKey,
        origin: input.origin,
        agentId: binding.agentId,
        resume: entries,
        ...(replyCtx === undefined ? {} : { replyCtx }),
        ...(input.actor === undefined ? {} : { actor: input.actor }),
      });
      if (!started.ok) {
        return {
          ok: false,
          error: started.error,
          code: "PENDING_INTERRUPT",
          missing: started.missing,
        };
      }
      const action = PERM_ACTION[input.decision];
      const injected = upstream.sendCardAction({
        agentId: binding.agentId,
        sessionKey: input.streamKey,
        action,
        replyCtx: started.replyCtx,
      });
      if (!injected) {
        bus.markTruncated(input.streamKey, started.runId);
        return { ok: false, error: "上游未接受处置回注", code: "UPSTREAM_REJECTED" };
      }
      await touchSessionConversation(db, input.streamKey, now());
      return {
        ok: true,
        runId: started.runId,
        replyCtx: started.replyCtx,
        streamKey: input.streamKey,
      };
    },
  };
}
