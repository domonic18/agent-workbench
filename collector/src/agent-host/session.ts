/**
 * 宿主会话的运行时形状：一个流（stream_key）一个会话，最多挂一个后端实例。
 */
import type { HostedBackend } from "../../../src/shared/hosted-backends.js";
import type { HostedFrame } from "../../../src/shared/hosted-wire.js";
import type { HostedBackendProcess } from "./backend.js";

/** 一次 spawn 的后端实例；instanceId 作代次标识，旧实例的迟到回调按对象身份丢弃 */
export interface HostedInstance {
  instanceId: string;
  backendSessionId: string;
  proc: HostedBackendProcess;
}

export interface HostedSession {
  agentId: string;
  streamKey: string;
  project: string;
  backend: HostedBackend;
  /** 后端原生会话 id；空串表示新会话（首次 spawn 时生成） */
  backendSessionId: string;
  instance: HostedInstance | null;
  /** 当前归属轮次：由本轮首条输入设置，终态/待批后清空 */
  current: { runId: string; replyCtx: string; seq: number } | null;
  frames: HostedFrame[];
  aborts: string[];
  lastActiveAt: number;
}

export function createHostedSession(input: {
  agentId: string;
  streamKey: string;
  project: string;
  backend: HostedBackend;
  backendSessionId: string;
  now: number;
}): HostedSession {
  return {
    agentId: input.agentId,
    streamKey: input.streamKey,
    project: input.project,
    backend: input.backend,
    backendSessionId: input.backendSessionId,
    instance: null,
    current: null,
    frames: [],
    aborts: [],
    lastActiveAt: input.now,
  };
}
