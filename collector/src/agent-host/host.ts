/**
 * aw-node 会话宿主：为托管（hosted）形态的 Agent 会话持有本机后端 CLI 进程。
 *
 * 一轮（run）由控制台开：注入消息与待批回注从 host/pull 拉来，这里保证对应
 * 会话有后端进程在跑，把归一化事件按轮切好、带轮内 seq 攒成帧批，由调用方
 * 周期性 flush 上报；后端没发终态就退出时，登记该轮为待截断，不伪造收尾。
 */
import { randomUUID } from "node:crypto";
import type { HostedBackend } from "../../../src/shared/hosted-backends.js";
import {
  hostedRequestIdOf,
  type HostedAgentInfo,
  type HostedFrame,
  type HostedQueueItem,
} from "../../../src/shared/hosted-wire.js";
import { createLogger, type Logger } from "../log.js";
import type {
  HostedBackendCallbacks,
  HostedBackendProcess,
  HostedBackendStarter,
} from "./backend.js";
import {
  beginTurn,
  flushAborts,
  flushFrames,
  queueAbort,
  reapIdle,
  recordEvent,
} from "./outbox.js";
import { createHostedSession, type HostedInstance, type HostedSession } from "./session.js";

export interface HostedSessionHostDeps {
  /** 各后端的启动器；缺失的后端启动会失败回执 */
  starters: Partial<Record<HostedBackend, HostedBackendStarter>>;
  /** 项目名 → 本机 cwd；解析不到时不能起后端 */
  cwdOf: (project: string) => string | undefined;
  /** 空闲回收阈值（毫秒） */
  idleMs: number;
  /** 上报一批归一化帧；失败时整批留在缓冲下轮重试 */
  onEvents(agentId: string, streamKey: string, frames: HostedFrame[]): Promise<void>;
  /** 登记后端原生会话 id（best-effort） */
  onStatus?(
    agentId: string,
    streamKey: string,
    backendSessionId: string,
    instanceId: string,
  ): Promise<void>;
  /** 宣判轮次截断 */
  onAbort?(agentId: string, streamKey: string, runIds: string[]): Promise<void>;
  /** 归因登记：spawn 前把原生会话 id 挂到项目，采集器才能归因 */
  attributeSession?: (sessionId: string, project: string) => void;
  now?: () => number;
  logger?: Logger;
}

export type HostedItemResult = { ok: true } | { ok: false; error: string };

export interface HostedSessionHost {
  /** 对齐控制台的宿主会话清单：登记新会话、采纳原生 id、关闭已退出的会话进程 */
  handleAgents(agents: readonly HostedAgentInfo[]): void;
  /** 执行一条拉取到的队列项（注入消息 / 待批回注） */
  handleItem(item: HostedQueueItem): HostedItemResult;
  /** 一轮收尾：上报帧批 → 宣判截断 → 空闲回收 */
  tick(): Promise<void>;
  /** 停机：杀掉所有后端进程 */
  stop(): void;
}

export function createHostedSessionHost(deps: HostedSessionHostDeps): HostedSessionHost {
  const logger = deps.logger ?? createLogger();
  const now = deps.now ?? Date.now;
  const sessions = new Map<string, HostedSession>();

  function reportStatus(session: HostedSession, instance: HostedInstance): void {
    if (deps.onStatus === undefined || session.backendSessionId === "") {
      return;
    }
    void deps
      .onStatus(session.agentId, session.streamKey, session.backendSessionId, instance.instanceId)
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        logger.warn("宿主会话身份登记失败", {
          agentId: session.agentId,
          streamKey: session.streamKey,
          error: message,
        });
      });
  }

  function spawnInstance(session: HostedSession): HostedInstance | string {
    const starter = deps.starters[session.backend];
    if (starter === undefined) {
      return `本机未配置后端 ${session.backend}`;
    }
    const cwd = deps.cwdOf(session.project);
    if (cwd === undefined) {
      return `无法解析项目 ${session.project} 的本机工作目录`;
    }
    const resumeSessionId = session.backendSessionId;
    const sessionId = resumeSessionId === "" ? randomUUID() : resumeSessionId;
    const instanceId = randomUUID();
    let instance: HostedInstance | null = null;
    const isLive = (): boolean => instance !== null && session.instance === instance;
    const callbacks: HostedBackendCallbacks = {
      onEvent: (event, raw) => {
        if (instance !== null && isLive()) {
          recordEvent(session, instance, event, raw, logger, now());
        }
      },
      onSessionId: (id) => {
        if (!isLive() || id === "" || id === session.backendSessionId) {
          return;
        }
        session.backendSessionId = id;
        if (instance !== null) {
          instance.backendSessionId = id;
          deps.attributeSession?.(id, session.project);
          reportStatus(session, instance);
        }
      },
      onExit: (result) => {
        if (!isLive()) {
          return;
        }
        session.instance = null;
        if (session.current !== null) {
          // 后端没发终态就没了：该轮不会有 RUN_FINISHED，登记截断而不伪造收尾
          queueAbort(session, session.current.runId);
          session.current = null;
        }
        logger.warn("宿主后端进程退出", {
          agentId: session.agentId,
          streamKey: session.streamKey,
          code: result.code,
          signal: result.signal,
        });
      },
    };
    let proc: HostedBackendProcess;
    try {
      proc = starter({
        backend: session.backend,
        cwd,
        sessionId,
        resumeSessionId,
        callbacks,
      });
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    instance = { instanceId, backendSessionId: "", proc };
    session.instance = instance;
    // spawn 时已知原生会话 id 的后端（预生成 id / 续接既有会话）立即登记归属与身份；
    // 自行分配会话 id 的后端（codex）等 onSessionId 回传再登记
    if (proc.adoptsPresetSessionId || resumeSessionId !== "") {
      instance.backendSessionId = sessionId;
      session.backendSessionId = sessionId;
      deps.attributeSession?.(sessionId, session.project);
      reportStatus(session, instance);
    }
    return instance;
  }

  function ensureInstance(session: HostedSession): HostedInstance | string {
    if (session.instance !== null) {
      return session.instance;
    }
    return spawnInstance(session);
  }

  return {
    handleAgents(agents) {
      const seen = new Set<string>();
      const at = now();
      for (const agent of agents) {
        for (const ref of agent.sessions) {
          seen.add(ref.stream_key);
          const existing = sessions.get(ref.stream_key);
          if (existing === undefined) {
            sessions.set(
              ref.stream_key,
              createHostedSession({
                agentId: agent.agent_id,
                streamKey: ref.stream_key,
                project: agent.project,
                backend: agent.backend,
                backendSessionId: ref.backend_session_id,
                now: at,
              }),
            );
            continue;
          }
          existing.agentId = agent.agent_id;
          existing.project = agent.project;
          if (existing.backend !== agent.backend) {
            // 后端切换：旧实例不再可用，在途轮次判截断；原生会话 id 以控制台重置后的值为准
            const instance = existing.instance;
            existing.instance = null;
            if (instance !== null) {
              instance.proc.kill();
            }
            if (existing.current !== null) {
              queueAbort(existing, existing.current.runId);
              existing.current = null;
            }
            existing.backend = agent.backend;
            existing.backendSessionId = ref.backend_session_id;
            logger.info("宿主会话后端已切换,重建后端实例", {
              agentId: existing.agentId,
              streamKey: ref.stream_key,
              backend: agent.backend,
            });
            continue;
          }
          existing.backend = agent.backend;
          const refSessionId = ref.backend_session_id;
          if (refSessionId !== "" && refSessionId !== existing.backendSessionId) {
            // 原生会话交接（或重启后按控制台记录续接）：旧实例作废，下轮按新 id 恢复
            const instance = existing.instance;
            if (instance !== null) {
              existing.instance = null;
              instance.proc.kill();
              if (existing.current !== null) {
                queueAbort(existing, existing.current.runId);
                existing.current = null;
              }
              logger.info("宿主会话原生 id 已切换,重建后端实例", {
                agentId: existing.agentId,
                streamKey: ref.stream_key,
              });
            }
            existing.backendSessionId = refSessionId;
          }
        }
      }
      for (const [streamKey, session] of sessions) {
        if (seen.has(streamKey)) {
          continue;
        }
        if (session.instance !== null) {
          const instance = session.instance;
          session.instance = null;
          instance.proc.kill();
          logger.info("宿主会话已不在托管清单,关闭后端", {
            agentId: session.agentId,
            streamKey,
          });
        }
        sessions.delete(streamKey);
      }
    },

    handleItem(item) {
      const session = sessions.get(item.stream_key);
      if (session === undefined) {
        return { ok: false, error: "本机未持有该宿主会话" };
      }
      if (item.kind === "decision") {
        const requestId = hostedRequestIdOf(item.interrupt_id);
        if (requestId === undefined || item.decision === "") {
          return { ok: false, error: "待批回注缺少 request_id 或处置决定" };
        }
        const instance = session.instance;
        if (instance === null) {
          return { ok: false, error: "宿主后端实例已不存在,无法应答待批" };
        }
        beginTurn(session, item, now());
        if (!instance.proc.respondApproval(requestId, item.decision)) {
          session.current = null;
          return { ok: false, error: "后端没有这个待批请求" };
        }
        return { ok: true };
      }
      if (item.content.trim() === "") {
        return { ok: false, error: "注入消息为空" };
      }
      const instance = ensureInstance(session);
      if (typeof instance === "string") {
        return { ok: false, error: instance };
      }
      if (instance.proc.busy()) {
        return { ok: false, error: "宿主后端正在处理上一轮" };
      }
      beginTurn(session, item, now());
      try {
        instance.proc.sendMessage(item.content);
      } catch (error) {
        session.current = null;
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
      return { ok: true };
    },

    async tick() {
      await flushFrames(sessions.values(), deps.onEvents, logger);
      await flushAborts(sessions.values(), deps.onAbort, logger);
      reapIdle(sessions.values(), deps.idleMs, now(), logger);
    },

    stop() {
      for (const session of sessions.values()) {
        const instance = session.instance;
        if (instance === null) {
          continue;
        }
        session.instance = null;
        instance.proc.kill();
      }
    },
  };
}
