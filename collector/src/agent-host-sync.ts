/**
 * 宿主会话同步轮次（collector 侧）。
 *
 * 每轮：拉取控制台的宿主会话清单与待执行项 → 对齐本机后端实例 → 逐项执行并回执
 * （失败的项连同它的轮次宣判截断，控制台不补 RUN_FINISHED）→ 上报帧批与截断。
 */
import type { HostedBackend } from "../../src/shared/hosted-backends.js";
import type {
  HostedAgentInfo,
  HostedCatalogReport,
  HostedCatalogRequest,
} from "../../src/shared/hosted-wire.js";
import type { HostCatalogLister, HostedBackendStarter } from "./agent-host/backend.js";
import { createHostedSessionHost, type HostedItemResult } from "./agent-host/host.js";
import {
  createHostBackendStarters,
  createHostCatalogLister,
  resolveHostBackendPaths,
  type HostedBackendPaths,
} from "./agent-host/registry.js";
import { capped } from "./agent-host/text.js";
import type { CollectorConfig } from "./config.js";
import type { ConsoleClient } from "./http.js";
import { createLogger, type Logger } from "./log.js";

/** 回执记忆上限（已执行队列项与目录上报共用）：回执丢失被重派时据此跳过重复执行与重复列举 */
const RECEIPT_MEMORY = 256;

export interface AgentHostSyncCycleDeps {
  client: ConsoleClient;
  /** 项目名 → 本机 cwd（每轮现算，配置改了即时生效） */
  cwdOf: (project: string) => string | undefined;
  /** 各后端的启动器 */
  starters: Partial<Record<HostedBackend, HostedBackendStarter>>;
  /** 原生会话目录列举（按控制台请求起临时后端进程） */
  listCatalog?: HostCatalogLister;
  /** 宿主后端空闲回收阈值（毫秒） */
  idleMs: number;
  /** 归因登记：spawn 前把原生会话 id 挂到项目 */
  attributeSession?: (sessionId: string, project: string) => void;
  logger?: Logger;
  now?: () => number;
}

export interface AgentHostSyncCycle {
  once(): Promise<void>;
  stop(): void;
}

export function createAgentHostSyncCycle(deps: AgentHostSyncCycleDeps): AgentHostSyncCycle {
  const logger = deps.logger ?? createLogger();
  const host = createHostedSessionHost({
    starters: deps.starters,
    cwdOf: deps.cwdOf,
    idleMs: deps.idleMs,
    async onEvents(agentId, streamKey, frames) {
      await deps.client.postHostedEvents({ agent_id: agentId, stream_key: streamKey, frames });
    },
    async onStatus(agentId, streamKey, backendSessionId, instanceId) {
      await deps.client.postHostedStatus({
        agent_id: agentId,
        stream_key: streamKey,
        backend_session_id: backendSessionId,
        instance_id: instanceId,
      });
    },
    async onAbort(agentId, streamKey, runIds) {
      await deps.client.abortHostedRuns({
        agent_id: agentId,
        stream_key: streamKey,
        run_ids: runIds,
      });
    },
    ...(deps.attributeSession === undefined ? {} : { attributeSession: deps.attributeSession }),
    logger,
    ...(deps.now === undefined ? {} : { now: deps.now }),
  });

  /** 已执行过的队列项：回执失败时控制台会重派，不能让同一消息跑两轮 */
  const handled = new Map<number, HostedItemResult>();
  function remember(id: number, result: HostedItemResult): void {
    handled.set(id, result);
    if (handled.size > RECEIPT_MEMORY) {
      const oldest = handled.keys().next().value;
      if (oldest !== undefined) {
        handled.delete(oldest);
      }
    }
  }

  async function abortRuns(agentId: string, streamKey: string, runId: string): Promise<void> {
    try {
      await deps.client.abortHostedRuns({
        agent_id: agentId,
        stream_key: streamKey,
        run_ids: [runId],
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn("宿主轮次截断上报失败", { agentId, streamKey, runId, error: message });
    }
  }

  /** 原生会话目录列举结果：按 request_id 缓存重发，回执丢失时不重复起后端进程 */
  const catalogReports = new Map<string, HostedCatalogReport>();
  const catalogInflight = new Set<string>();

  function rememberCatalog(report: HostedCatalogReport): void {
    catalogReports.set(report.request_id, report);
    if (catalogReports.size > RECEIPT_MEMORY) {
      const oldest = catalogReports.keys().next().value;
      if (oldest !== undefined) {
        catalogReports.delete(oldest);
      }
    }
  }

  async function postCatalog(report: HostedCatalogReport): Promise<void> {
    try {
      await deps.client.postHostedCatalog(report);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn("原生会话目录上报失败,控制台将重派", {
        requestId: report.request_id,
        error: message,
      });
    }
  }

  async function resolveCatalog(
    request: HostedCatalogRequest,
    project: string | undefined,
  ): Promise<HostedCatalogReport> {
    const base = { request_id: request.request_id, backend: request.backend };
    if (deps.listCatalog === undefined) {
      return { ...base, entries: [], error: "本机未挂载原生会话列举" };
    }
    const cwd = project === undefined ? undefined : deps.cwdOf(project);
    if (cwd === undefined) {
      return { ...base, entries: [], error: "无法解析该 Agent 的本机工作目录" };
    }
    try {
      const entries = await deps.listCatalog(request, cwd);
      return { ...base, entries };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ...base, entries: [], error: capped(message, 500) };
    }
  }

  function handleCatalogRequests(
    requests: readonly HostedCatalogRequest[] | undefined,
    agents: readonly HostedAgentInfo[],
  ): void {
    if (requests === undefined || requests.length === 0) {
      return;
    }
    for (const request of requests) {
      if (catalogInflight.has(request.request_id)) {
        continue;
      }
      catalogInflight.add(request.request_id);
      const cached = catalogReports.get(request.request_id);
      const project = agents.find((agent) => agent.agent_id === request.agent_id)?.project;
      const job =
        cached !== undefined
          ? postCatalog(cached)
          : resolveCatalog(request, project).then((report) => {
              rememberCatalog(report);
              return postCatalog(report);
            });
      void job.finally(() => catalogInflight.delete(request.request_id));
    }
  }

  return {
    async once() {
      let pulled;
      try {
        pulled = await deps.client.pullHosted();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logger.warn("宿主队列拉取失败", { error: message });
        await host.tick();
        return;
      }
      host.handleAgents(pulled.agents);
      handleCatalogRequests(pulled.catalog_requests, pulled.agents);
      for (const item of pulled.items) {
        const prior = handled.get(item.id);
        let result: HostedItemResult;
        if (prior === undefined) {
          result = host.handleItem(item);
          remember(item.id, result);
          if (!result.ok) {
            await abortRuns(item.agent_id, item.stream_key, item.run_id);
          }
        } else {
          result = prior;
        }
        try {
          await deps.client.ackHosted(
            result.ok
              ? { id: item.id, ok: true }
              : { id: item.id, ok: false, error: result.error },
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          logger.warn("宿主队列回执失败,控制台将重派", { id: item.id, error: message });
        }
        if (result.ok) {
          if (prior === undefined) {
            logger.info("宿主队列项已执行", {
              id: item.id,
              agentId: item.agent_id,
              streamKey: item.stream_key,
              kind: item.kind,
            });
          }
        } else {
          logger.warn("宿主队列项执行失败", {
            id: item.id,
            agentId: item.agent_id,
            streamKey: item.stream_key,
            error: result.error,
          });
        }
      }
      await host.tick();
    },

    stop() {
      host.stop();
    },
  };
}

export interface HostCycleMountDeps {
  client: ConsoleClient;
  config: CollectorConfig;
  cwdOf: (project: string) => string | undefined;
  attributeSession: (sessionId: string, project: string) => void;
  logger: Logger;
  now: () => number;
  /** 预先解析好的后端路径（daemon 用它复用同一份探测结果上报发现） */
  paths?: HostedBackendPaths;
}

export interface HostCycleMount {
  cycle: AgentHostSyncCycle;
  /** 本机可用后端 → 可执行文件路径 */
  backends: HostedBackendPaths;
}

/** 按采集器配置挂载宿主同步周期：AW_HOST_MS=0 或一个后端都探测不到不挂载 */
export function mountHostCycle(deps: HostCycleMountDeps): HostCycleMount | null {
  if (deps.config.hostMs === 0) {
    return null;
  }
  const paths =
    deps.paths ??
    resolveHostBackendPaths({
      claudeHint: deps.config.hostClaude ?? deps.config.dispatchClaude,
      codexHint: deps.config.hostCodex,
      acpPresets: deps.config.hostAcp,
    });
  const starters = createHostBackendStarters(paths);
  if (Object.keys(starters).length === 0) {
    return null;
  }
  const cycle = createAgentHostSyncCycle({
    client: deps.client,
    cwdOf: deps.cwdOf,
    starters,
    listCatalog: createHostCatalogLister(paths),
    idleMs: deps.config.hostIdleMs,
    attributeSession: deps.attributeSession,
    logger: deps.logger,
    now: deps.now,
  });
  return { cycle, backends: paths };
}
