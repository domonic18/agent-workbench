/**
 * 宿主形态的后端 CLI 适配器契约（collector 侧）。
 *
 * 适配器只负责「起后端进程 ↔ 收发归一化事件」：把本机 CLI 的原生协议翻译成
 * `HostedEvent`，把权限请求挂起等控制台处置；轮次归属、帧序号、上报队列
 * 由 host.ts 管，不在这里。
 */
import type { SessionDecision } from "../../../src/shared/constants.js";
import type { HostedBackend } from "../../../src/shared/hosted-backends.js";
import type {
  HostedCatalogEntry,
  HostedCatalogRequest,
  HostedEvent,
} from "../../../src/shared/hosted-wire.js";

export interface HostedBackendCallbacks {
  /** 一条归一化事件；raw 是后端原帧（存档进 HostedFrame.raw 供复盘） */
  onEvent(event: HostedEvent, raw?: unknown): void;
  /** 后端原生会话 id（init 时确认） */
  onSessionId(sessionId: string): void;
  /** 后端进程退出 */
  onExit(result: { code: number | null; signal: NodeJS.Signals | null }): void;
}

export interface HostedBackendProcess {
  /** spawn 前预生成的 sessionId 是否即该后端的原生会话 id；codex 由后端建线程后回传为 false */
  readonly adoptsPresetSessionId: boolean;
  /** 发一条用户消息，开启一回合 */
  sendMessage(content: string): void;
  /** 应答一次权限请求（按后端 request_id）；找不到该待批返回 false */
  respondApproval(requestId: string, decision: SessionDecision): boolean;
  /** 是否还在处理一回合或正等权限应答（此时不接受新消息） */
  busy(): boolean;
  /** 终止后端进程 */
  kill(): void;
}

export interface HostedBackendSpawnOptions {
  backend: HostedBackend;
  cwd: string;
  /** 新会话预生成的原生会话 id（传给后端） */
  sessionId: string;
  /** 续接既有后端会话；空串表示新会话 */
  resumeSessionId: string;
  callbacks: HostedBackendCallbacks;
}

export type HostedBackendStarter = (options: HostedBackendSpawnOptions) => HostedBackendProcess;

/** 原生会话目录列举：按请求的后端在指定 cwd 列出本机既有会话 */
export type HostCatalogLister = (
  request: HostedCatalogRequest,
  cwd: string,
) => Promise<HostedCatalogEntry[]>;
