import { cpus } from "node:os";
import { join } from "node:path";
import type { CollectorConfig } from "./config.js";
import { ensureStateDirs } from "./config.js";
import {
  createConfigSyncCycle,
  createDiscoveryCycle,
  createHeartbeatCycle,
} from "./cycles.js";
import {
  createConsoleClient,
  type ConsoleClient,
} from "./http.js";
import { createDispatchCycle, createRunEndReporter, type DispatchCycle } from "./dispatch.js";
import { resolveClaudePath } from "./dispatch-session.js";
import { DispatchStatusTracker } from "./dispatch-status.js";
import { mountHostCycle } from "./agent-host-sync.js";
import { availableHostedBackends, resolveHostBackendPaths } from "./agent-host/registry.js";
import { scanCwdByProject } from "./discovery.js";
import { createLogger, type Logger } from "./log.js";
import { acquireLock, type SingleInstanceLock } from "./lock.js";
import { createPusher, type Pusher } from "./push.js";
import { createScanCycle } from "./scan-cycle.js";
import { createSessionMirrorCycle } from "./session-mirror.js";
import { createSessionInjectCycle } from "./session-inject.js";
import { createFeishuTokenProvider } from "./feishu-token.js";
import { loadState, saveState, type PersistedState } from "./state.js";
import { Spool } from "./spool.js";

export interface DaemonDeps {
  config: CollectorConfig;
  logger?: Logger;
  client?: ConsoleClient;
  now?: () => number;
}

export interface CollectorDaemon {
  /** 常驻运行,收到 SIGTERM / SIGINT 后返回 */
  start(): Promise<void>;
  /** 单轮扫描 + 推送,供测试与 doctor 使用 */
  runOnce(): Promise<void>;
  stop(): void;
}

export function createDaemon(deps: DaemonDeps): CollectorDaemon {
  const { config } = deps;
  const logger = deps.logger ?? createLogger();
  const now = deps.now ?? Date.now;
  const client = deps.client ?? createConsoleClient({
    ingestUrl: config.ingestUrl,
    baseUrl: config.baseUrl,
    collectorId: config.collectorId,
    secret: config.secret,
    timeoutMs: config.requestTimeoutMs,
  });

  ensureStateDirs(config.stateDir);
  const spool = new Spool(join(config.stateDir, "spool"), config.spoolMaxBytes);
  const loaded = loadState(config.stateDir);
  const state: PersistedState = loaded.state;
  const registered = new Set(config.registeredProjects);
  const startedAt = now();
  const pusher: Pusher = createPusher({
    spool,
    state,
    client,
    batchMax: config.batchMax,
    collectorId: config.collectorId,
    logger,
    now,
    isRunning: () => running,
  });
  // 宿主后端探测:发现上报与控制台宿主同步共用同一份结果(AW_HOST_MS=0 视为无宿主能力)
  const hostBackendPaths = resolveHostBackendPaths({
    claudeHint: config.hostClaude ?? config.dispatchClaude,
    codexHint: config.hostCodex,
    acpPresets: config.hostAcp,
  });
  const discovery = createDiscoveryCycle({
    configs: config.ccConnectConfigs,
    extraProjects: config.extraProjects,
    client,
    logger,
    ccConnectDir: config.ccConnectDir,
    backendsOf: () => (config.hostMs > 0 ? availableHostedBackends(hostBackendPaths) : []),
  });
  const configSync = createConfigSyncCycle({
    client,
    stateDir: config.stateDir,
    baseUrl: config.baseUrl,
    claudeJsonPath: config.claudeJsonPath,
    cwdByProject: discovery.cwdByProject,
    logger,
    now,
    onRefreshBotNames: () => discovery.refreshBotNames(),
  });
  /** 心跳活跃流(L2,04 §2):扫描读到新字节的流,下一跳上报给控制台豁免 L3 收敛 */
  const activeSinceHeartbeat = new Set<string>();
  /** 派发状态登记(M3.12):dispatch 写、heartbeat 捎带——被挡必须对控制台可见 */
  const dispatchStatus = new DispatchStatusTracker(now);
  const heartbeat = createHeartbeatCycle({
    client,
    spool,
    state,
    registered,
    startedAt,
    logger,
    now,
    activeStreams: () => {
      const streams = [...activeSinceHeartbeat];
      activeSinceHeartbeat.clear();
      return streams;
    },
    collectorVersion: config.collectorVersion,
    dispatchStatus,
  });
  // 调度模块:AW_DISPATCH_MS=0 关闭;claude 路径解析不到也不挂载,采集不受影响
  const claudePath = config.dispatchMs > 0 ? resolveClaudePath(config.dispatchClaude) : undefined;
  /** 派发会话归因登记:活引用叠加进索引,登记即刻命中,不吃 60s 刷新 */
  const dispatchSessions = new Map<string, Set<string>>();
  /** 每轮现算 project→cwd(M3.12):cc-connect 配置是事实源,额外声明的项目兜底补齐 */
  const scanCwds = (): Map<string, string> => {
    const cwds = scanCwdByProject(config.ccConnectConfigs);
    for (const extra of config.extraProjects) {
      if (!cwds.has(extra.name)) {
        cwds.set(extra.name, extra.cwd);
      }
    }
    return cwds;
  };
  const dispatch: DispatchCycle | null =
    config.dispatchMs > 0 && claudePath !== undefined
      ? createDispatchCycle({
          baseUrl: config.baseUrl,
          stateDir: config.stateDir,
          claudeJsonPath: config.claudeJsonPath,
          claudeDir: config.claudeDir,
          sessionTimeoutMs: config.sessionTimeoutMs,
          requestTimeoutMs: config.requestTimeoutMs,
          model: config.dispatchModel,
          claudePath,
          busySessionWindowMs: config.busySessionWindowMs,
          maxMachineSessions: config.maxMachineSessions,
          dispatchBackoffRounds: config.dispatchBackoffRounds,
          batchMaxItems: config.batchMaxItems,
          scanCwds,
          status: dispatchStatus,
          reportRunEnd: createRunEndReporter({ client, logger, now }),
          attributeSession: (sessionId, project) => {
            dispatchSessions.set(sessionId, new Set([project]));
          },
          logger,
        })
      : null;
  // 宿主形态(hosted):aw-node 起本机后端 CLI 承接控制台会话
  const hostMount = mountHostCycle({
    client,
    config,
    cwdOf: (project) => scanCwds().get(project),
    attributeSession: (id, project) => dispatchSessions.set(id, new Set([project])),
    logger,
    now,
    paths: hostBackendPaths,
  });
  const agentHost = hostMount?.cycle ?? null;
  let lock: SingleInstanceLock | null = null;
  let running = true;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let discoveryTimer: ReturnType<typeof setInterval> | null = null;
  let configSyncTimer: ReturnType<typeof setInterval> | null = null;
  let dispatchTimer: ReturnType<typeof setInterval> | null = null;
  let hostTimer: ReturnType<typeof setInterval> | null = null;
  let stopping: (() => void) | null = null;

  if (loaded.migrated) {
    logger.warn("采集器状态格式升级:断点按物理文件重建,清空旧格式的待推送队列", {});
    spool.clear();
  }
  spool.load();

  const scanCycle = createScanCycle({
    config,
    state,
    spool,
    registered,
    dispatchSessions,
    activeSinceHeartbeat,
    logger,
    now,
  });
  // 飞书会话镜像(AW_MIRROR_MS=0 关闭):本机 cc-connect 只读轮询,控制台旁路观察
  const mirror =
    config.mirrorMs > 0
      ? createSessionMirrorCycle({
          client,
          configs: config.ccConnectConfigs,
          stateDir: config.stateDir,
          tokens: createFeishuTokenProvider({ fetchImpl: fetch, now }),
          logger,
          now,
        })
      : null;
  // 控制台注入执行:与镜像同一节奏,AW_MIRROR_MS=0 一并关闭会话平面
  const inject =
    config.mirrorMs > 0
      ? createSessionInjectCycle({
          client,
          configs: config.ccConnectConfigs,
          logger,
        })
      : null;
  let mirrorTimer: ReturnType<typeof setInterval> | null = null;

  async function runOnce(): Promise<void> {
    await scanCycle.scanOnce();
    await pusher.pushAll();
    saveState(config.stateDir, state);
  }

  async function loop(): Promise<void> {
    if (!running) {
      return;
    }
    try {
      await runOnce();
    } catch (error) {
      const message = error instanceof Error ? error.stack ?? error.message : String(error);
      logger.error("采集轮次异常", { error: message });
    }
    timer = setTimeout(() => {
      void loop();
    }, config.pollMs);
  }

  function stop(): void {
    if (!running) {
      return;
    }
    running = false;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (discoveryTimer !== null) {
      clearInterval(discoveryTimer);
      discoveryTimer = null;
    }
    if (configSyncTimer !== null) {
      clearInterval(configSyncTimer);
      configSyncTimer = null;
    }
    if (dispatchTimer !== null) {
      clearInterval(dispatchTimer);
      dispatchTimer = null;
    }
    if (hostTimer !== null) {
      clearInterval(hostTimer);
      hostTimer = null;
    }
    if (mirrorTimer !== null) {
      clearInterval(mirrorTimer);
      mirrorTimer = null;
    }
    dispatch?.stop();
    agentHost?.stop();
    saveState(config.stateDir, state);
    lock?.release();
    lock = null;
    logger.info("采集器已停止", { streams: Object.keys(state.streams).length });
    stopping?.();
  }

  async function start(): Promise<void> {
    // 每机单 aw-node:拿不到锁直接失败退出,launchd 不会误拉起第二份副作用
    lock = acquireLock(config.stateDir);
    logger.info("采集器启动", {
      collectorId: config.collectorId,
      ingestUrl: config.ingestUrl,
      stateDir: config.stateDir,
      backfill: config.backfill,
      cpus: cpus().length,
      dispatch:
        config.dispatchMs === 0 ? "off" : dispatch === null ? "claude 未找到,未挂载" : "on",
    });
    try {
      const projects = await client.getProjects();
      if (projects.length > 0) {
        registered.clear();
        for (const project of projects) {
          registered.add(project);
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn("启动时拉取已登记项目失败,使用本地配置", { error: message });
    }

    const stopped = new Promise<void>((resolve) => {
      stopping = resolve;
    });
    const onSignal = (signal: string) => {
      logger.info("收到退出信号", { signal });
      stop();
    };
    process.once("SIGTERM", () => onSignal("SIGTERM"));
    process.once("SIGINT", () => onSignal("SIGINT"));

    await heartbeat.once();
    heartbeatTimer = setInterval(() => {
      void heartbeat.once();
    }, config.heartbeatMs);
    await discovery.once();
    discoveryTimer = setInterval(() => {
      void discovery.once();
    }, config.discoveryMs);
    await configSync.once();
    configSyncTimer = setInterval(() => {
      void configSync.once();
    }, config.configSyncMs);
    if (dispatch !== null) {
      logger.info("调度模块已挂载", { claudePath, dispatchMs: config.dispatchMs });
      void dispatch.once();
      dispatchTimer = setInterval(() => {
        void dispatch.once();
      }, config.dispatchMs);
    }
    if (agentHost !== null) {
      logger.info("宿主会话模块已挂载", { hostMs: config.hostMs, backends: hostMount?.backends });
      const runHostOnce = (): void => {
        void agentHost.once().catch((error: unknown) => {
          logger.error("宿主会话轮次异常", { error: error instanceof Error ? error.message : String(error) });
        });
      };
      runHostOnce();
      hostTimer = setInterval(runHostOnce, config.hostMs);
    }
    if (mirror !== null) {
      logger.info("会话镜像已挂载", { mirrorMs: config.mirrorMs });
      void mirror.once();
      void inject?.once();
      mirrorTimer = setInterval(() => {
        void mirror.once();
        void inject?.once();
      }, config.mirrorMs);
    }
    void loop();
    await stopped;
  }

  return { start, runOnce, stop };
}
