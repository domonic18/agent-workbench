import type { SessionDecision, SessionOrigin } from "@shared/constants.js";
import { api, newIdempotencyKey } from "./client.js";

export type { SessionDecision, SessionOrigin };

/** 会话形态：经典（未开启控制面）/ 托管（CWIP 网关）/ 宿主（aw-node 起后端 CLI）/ 镜像（旁路观察飞书会话） */
export type ConversationSurface = "classic" | "managed" | "hosted" | "mirror";

/** 会话绑定：归属与活跃时间 */
export interface SessionBinding {
  streamKey: string;
  agentId: string;
  origin: SessionOrigin;
  chatId: string | null;
  updatedAt: number;
  surface: ConversationSurface;
}

/** 清单条目：绑定 + 当前状态 */
export interface SessionSummary extends SessionBinding {
  /** 有轮次在跑 */
  running: boolean;
  /** 未决待批数 */
  pendingInterrupts: number;
  /** Agent 是否连着会话网关 */
  connected: boolean;
}

/** 事件库的一行；`payload` 是 AG-UI 事件对象 */
export interface SessionEventRow {
  streamKey: string;
  seq: number;
  type: string;
  payload: Record<string, unknown>;
  createdAt: number;
}

export interface SessionDetail {
  session: SessionBinding;
  events: SessionEventRow[];
}

export interface SessionActionResult {
  runId?: string;
  replyCtx?: string;
  alreadyHandled?: boolean;
}

/** 会话清单：按最近活跃排序 */
export async function listSessions(agentId?: string): Promise<SessionSummary[]> {
  const query = agentId === undefined ? "" : `?agentId=${encodeURIComponent(agentId)}`;
  const body = await api.get<{ items: SessionSummary[] }>(`/api/sessions${query}`);
  return body.items;
}

/** 建一条 Web 起源的会话；流键由控制台生成 */
export async function createSession(agentId: string): Promise<string> {
  const body = await api.post<{ streamKey: string }>(
    "/api/sessions",
    { agentId },
    { idempotencyKey: newIdempotencyKey() },
  );
  return body.streamKey;
}

/** 会话详情：绑定 + 事件历史 */
export async function getSession(streamKey: string): Promise<SessionDetail> {
  return api.get<SessionDetail>(`/api/sessions/${encodeURIComponent(streamKey)}`);
}

/** Web 侧发消息：过判定链后注入上游 */
export async function sendSessionMessage(
  streamKey: string,
  content: string,
): Promise<{ runId: string }> {
  return api.post<{ runId: string }>(
    `/api/sessions/${encodeURIComponent(streamKey)}/messages`,
    { content },
    { idempotencyKey: newIdempotencyKey() },
  );
}

/** Web 侧处置待批：构造 resume 并回注上游 */
export async function sendSessionAction(
  streamKey: string,
  interruptId: string,
  decision: SessionDecision,
): Promise<SessionActionResult> {
  return api.post<SessionActionResult>(
    `/api/sessions/${encodeURIComponent(streamKey)}/actions`,
    { interruptId, decision },
    { idempotencyKey: newIdempotencyKey() },
  );
}
