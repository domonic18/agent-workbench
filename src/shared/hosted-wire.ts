/**
 * 控制台 ↔ aw-node 的终端 Agent 会话宿主线上协议（snake_case）。
 *
 * 宿主形态（hosted）：控制台把注入与待批回注落 `session_injection`，aw-node
 * 拉取后交给本机后端 CLI 进程；后端事件归一化成 `HostedEvent` 批量上报，
 * 控制台再映射成 AG-UI 事件落 `session_event`（arch/08）。
 */
import type { SessionDecision } from "./constants.js";
import type { HostedBackend } from "./hosted-backends.js";

/**
 * 待批 interrupt id 的构造与分解：`<run_id>:<request_id>`。
 * 控制台宣告 interrupt 与 aw-node 回注应答用同一口径；run_id 不含冒号，
 * request_id 可含冒号，故按第一个冒号切。
 */
export function hostedInterruptId(runId: string, requestId: string): string {
  return `${runId}:${requestId}`;
}

export function hostedRequestIdOf(interruptId: string): string | undefined {
  const index = interruptId.indexOf(":");
  return index < 0 ? undefined : interruptId.slice(index + 1);
}

/** aw-node 归一化的后端事件（与具体 CLI 无关） */
export type HostedEvent =
  | { kind: "text_delta"; text: string }
  | { kind: "reasoning_delta"; text: string }
  | { kind: "tool_call_start"; call_id: string; name: string }
  | { kind: "tool_call_args"; call_id: string; delta: string }
  | { kind: "tool_call_end"; call_id: string }
  | { kind: "tool_result"; call_id: string; content: string; is_error?: boolean | undefined }
  | {
      kind: "approval_request";
      request_id: string;
      title: string;
      detail?: string | undefined;
      call_id?: string | undefined;
    }
  | { kind: "turn_outcome"; outcome: "success" | "cancelled" | "error"; error?: string | undefined };

/** 上报的一帧：挂在控制台开的某一轮下；seq 轮内递增，去重键 host:<run_id>:<seq> */
export interface HostedFrame {
  run_id: string;
  reply_ctx: string;
  seq: number;
  event: HostedEvent;
  /** 后端原帧（存档进 rawEvent，供复盘） */
  raw?: unknown;
}

/** POST /api/aw-node/host/pull 请求体（空对象） */
export type HostedPullRequest = Record<string, never>;

/** 本机持有的一条宿主会话（控制台按流键归属） */
export interface HostedSessionRef {
  stream_key: string;
  /** 后端原生会话 id（resume 指令按它续接） */
  backend_session_id: string;
}

/** 本机上的一个 hosted Agent */
export interface HostedAgentInfo {
  agent_id: string;
  project: string;
  backend: HostedBackend;
  sessions: HostedSessionRef[];
}

/** 待执行的一条宿主队列项（注入消息或待批处置回注） */
export interface HostedQueueItem {
  id: number;
  agent_id: string;
  stream_key: string;
  run_id: string;
  reply_ctx: string;
  kind: "message" | "decision";
  content: string;
  interrupt_id: string;
  decision: SessionDecision | "";
}

/** 本机既有原生会话（ACP `session/list` 归一化；控制台只读展示供按 id 恢复） */
export interface HostedCatalogEntry {
  session_id: string;
  title: string;
  cwd: string;
  /** 最近更新时间（毫秒时间戳；未知为 0） */
  updated_at: number;
}

/** 控制台随 host/pull 下发的原生会话列举请求（按 Agent 所在机器的后端探测） */
export interface HostedCatalogRequest {
  request_id: string;
  agent_id: string;
  backend: HostedBackend;
}

/** POST /api/aw-node/host/pull 响应体 */
export interface HostedPullResponse {
  agents: HostedAgentInfo[];
  items: HostedQueueItem[];
  catalog_requests?: HostedCatalogRequest[] | undefined;
}

/** POST /api/aw-node/host/catalog 请求体：原生会话列举结果（失败带 error） */
export interface HostedCatalogReport {
  request_id: string;
  backend: HostedBackend;
  entries: HostedCatalogEntry[];
  error?: string | undefined;
}

/** POST /api/aw-node/host/ack 请求体 */
export interface HostedAckRequest {
  id: number;
  ok: boolean;
  error?: string | undefined;
}

/** POST /api/aw-node/host/events 请求体：同一流的一批帧 */
export interface HostedEventsRequest {
  agent_id: string;
  stream_key: string;
  frames: HostedFrame[];
}

export interface HostedEventsResponse {
  ok: boolean;
  ingested: number;
  ignored: number;
}

/** POST /api/aw-node/host/abort 请求体：无终态的轮次由 aw-node 宣判截断 */
export interface HostedAbortRequest {
  agent_id: string;
  stream_key: string;
  run_ids: string[];
}

/** POST /api/aw-node/host/status 请求体：心跳与实例登记 */
export interface HostedStatusRequest {
  agent_id: string;
  stream_key: string;
  backend_session_id: string;
  instance_id: string;
}

export interface HostedStatusResponse {
  ok: boolean;
}
