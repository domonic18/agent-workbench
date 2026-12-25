import { api, newIdempotencyKey } from "./client.js";
import type { HostedBackend } from "@shared/hosted-backends.js";
import type { HostedCatalogEntry } from "@shared/hosted-wire.js";

/** 宿主后端可用性：aw-node 发现上报探测到的后端标识，控制台按机器聚合 */
export interface HostedBackendAvailability {
  id: HostedBackend;
  available: boolean;
  machines: string[];
}

export function fetchAgentBackends(
  machineId?: string | null,
): Promise<{ items: HostedBackendAvailability[] }> {
  const scoped =
    machineId === undefined || machineId === null || machineId === ""
      ? ""
      : `?machineId=${encodeURIComponent(machineId)}`;
  return api.get<{ items: HostedBackendAvailability[] }>(`/api/agent-backends${scoped}`);
}

/**
 * 宿主原生会话目录视图：entries 是执行机按后端列举到的既有会话，
 * pending 表示列举请求在途，error 是列举失败或超时的说明（空串表示无错误）。
 */
export interface NativeSessionCatalog {
  backend: HostedBackend;
  pending: boolean;
  entries: HostedCatalogEntry[];
  /** 快照取得时间（毫秒时间戳；尚无快照为 0） */
  fetchedAt: number;
  error: string;
}

/** 读当前快照（不触发列举） */
export function fetchNativeSessions(
  agentId: string,
): Promise<{ nativeSessions: NativeSessionCatalog }> {
  return api.get<{ nativeSessions: NativeSessionCatalog }>(
    `/api/agents/${encodeURIComponent(agentId)}/native-sessions`,
  );
}

/** 登记一次列举请求：随 aw-node 的下一次 host/pull 下发，回传后落快照 */
export function refreshNativeSessions(
  agentId: string,
): Promise<{ nativeSessions: NativeSessionCatalog }> {
  return api.post<{ nativeSessions: NativeSessionCatalog }>(
    `/api/agents/${encodeURIComponent(agentId)}/native-sessions/refresh`,
    {},
    { idempotencyKey: newIdempotencyKey() },
  );
}
