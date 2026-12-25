/**
 * 会话输入路径的契约：窄接口、错误码、结果形状与常量（arch/08 §6）。
 *
 * 类型集中在这一层，`service.ts` 只留判定链本体；托管入口（feishu/managed.ts）、
 * 会话路由（routes/sessions.ts）与测试都从这里取形状。
 */
import type { SessionDecision, SessionOrigin } from "../../shared/constants.js";
import type { SessionBus } from "../bus/service.js";
import type { Db } from "../../store/database.js";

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

/** 镜像形态所需的窄接口；镜像服务满足它，测试可用假实现 */
export interface SessionInputMirror {
  /** 控制台注入的轮已本地开过：镜像看到它的 user 条目不要再开 */
  beginInjectedTurn(streamKey: string, runId: string): void;
}

/**
 * 宿主形态（hosted）所需的窄接口：注入与待批回注落 `session_injection`，
 * 由 Agent 所在机器的 aw-node 拉取执行（控制台不直连任何执行机）。
 * 宿主上游（session/hosted/upstream.ts）满足它，测试可用假实现。
 */
export interface SessionInputHosted {
  /** 入队一条消息注入：runId / replyCtx 与总线开出的轮次对齐 */
  enqueueMessage(input: {
    streamKey: string;
    agentId: string;
    runId: string;
    replyCtx: string;
    content: string;
    ccProject: string;
  }): Promise<boolean>;
  /** 入队一条待批处置回注：interruptId 标出要应答的权限请求 */
  enqueueDecision(input: {
    streamKey: string;
    agentId: string;
    runId: string;
    replyCtx: string;
    interruptId: string;
    decision: SessionDecision;
    ccProject: string;
  }): Promise<boolean>;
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
  /** 镜像服务；缺省（测试/降级部署）时镜像形态发消息按未接受收口 */
  mirror?: SessionInputMirror;
  /** 宿主上游；缺省（测试/降级部署）时宿主形态发消息按未接受收口 */
  hosted?: SessionInputHosted;
  now?: () => number;
}

export interface SessionInputService {
  /** 建一条 Web 起源的会话绑定，返回流键 */
  createWebSession(agentId: string): Promise<{ ok: true; streamKey: string } | { ok: false; error: string; code: SessionInputErrorCode }>;
  /** 该 Agent 的会话链路是否可用（托管看网关连接，镜像看机器心跳） */
  agentConnected(agentId: string): Promise<boolean>;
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

/** 单条输入的上限；超出即拒，不做截断 */
export const MAX_CONTENT_LENGTH = 8000;

/** 上游权限动作前缀（arch/08 §3.2：靠按钮 Data 的 `perm:` 前缀判定待批） */
export const PERM_ACTION: Record<SessionDecision, string> = {
  allow: "perm:allow",
  deny: "perm:deny",
  allow_all: "perm:allow_all",
  cancel: "perm:deny",
};
