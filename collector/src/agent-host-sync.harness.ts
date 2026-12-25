/**
 * 宿主会话同步周期用例的夹具：假控制台客户端、假后端启动器与周期装配。
 */
import type { HostedBackendSpawnOptions, HostedBackendStarter, HostCatalogLister } from "./agent-host/backend.js";
import { createAgentHostSyncCycle, type AgentHostSyncCycle } from "./agent-host-sync.js";
import type { CollectorConfig } from "./config.js";
import type { ConsoleClient } from "./http.js";
import { createLogger, type Logger } from "./log.js";
import type {
  HostedAckRequest,
  HostedAbortRequest,
  HostedAgentInfo,
  HostedCatalogReport,
  HostedEventsRequest,
  HostedEventsResponse,
  HostedPullResponse,
  HostedQueueItem,
  HostedStatusRequest,
} from "../../src/shared/hosted-wire.js";

export const STREAM = "console:web-ag_1:admin";

export class FakeConsole implements ConsoleClient {
  pulled: HostedPullResponse = { agents: [], items: [] };
  pullError: string | null = null;
  ackCalls: HostedAckRequest[] = [];
  ackError: string | null = null;
  eventPosts: HostedEventsRequest[] = [];
  eventError: string | null = null;
  statusPosts: HostedStatusRequest[] = [];
  abortCalls: HostedAbortRequest[] = [];
  abortError: string | null = null;
  catalogPosts: HostedCatalogReport[] = [];
  catalogError: string | null = null;

  async postBatch(): Promise<never> {
    throw new Error("unused");
  }
  async postHeartbeat(): Promise<{ ok: boolean; projects: string[] }> {
    return { ok: true, projects: [] };
  }
  async getProjects(): Promise<string[]> {
    return [];
  }
  async healthz(): Promise<boolean> {
    return true;
  }
  async postDiscovery(): Promise<never> {
    throw new Error("unused");
  }
  async pullConfig(): Promise<never> {
    throw new Error("unused");
  }
  async ackConfig(): Promise<never> {
    throw new Error("unused");
  }
  async postRunEnd(): Promise<{ run_id: string | null }> {
    return { run_id: null };
  }
  async postSessionMirror(): Promise<{ ok: boolean; sessions: number; backfill: string[] }> {
    return { ok: true, sessions: 0, backfill: [] };
  }
  async pullSessionInjections(): Promise<{ items: never[] }> {
    return { items: [] };
  }
  async ackSessionInjection(): Promise<{ ok: boolean }> {
    return { ok: true };
  }
  async pullHosted(): Promise<HostedPullResponse> {
    if (this.pullError !== null) {
      throw new Error(this.pullError);
    }
    return this.pulled;
  }
  async ackHosted(request: HostedAckRequest): Promise<{ ok: boolean }> {
    this.ackCalls.push(request);
    if (this.ackError !== null) {
      throw new Error(this.ackError);
    }
    return { ok: true };
  }
  async postHostedEvents(request: HostedEventsRequest): Promise<HostedEventsResponse> {
    if (this.eventError !== null) {
      throw new Error(this.eventError);
    }
    this.eventPosts.push(request);
    return { ok: true, ingested: request.frames.length, ignored: 0 };
  }
  async postHostedStatus(request: HostedStatusRequest): Promise<{ ok: boolean }> {
    this.statusPosts.push(request);
    return { ok: true };
  }
  async abortHostedRuns(request: HostedAbortRequest): Promise<{ ok: boolean }> {
    this.abortCalls.push(request);
    if (this.abortError !== null) {
      throw new Error(this.abortError);
    }
    return { ok: true };
  }
  async postHostedCatalog(request: HostedCatalogReport): Promise<{ ok: boolean }> {
    if (this.catalogError !== null) {
      throw new Error(this.catalogError);
    }
    this.catalogPosts.push(request);
    return { ok: true };
  }
}

export const silentLogger: Logger = createLogger({
  level: "error",
  sink: () => undefined,
  now: () => 0,
});

export function starterOf(
  spawned: HostedBackendSpawnOptions[],
  sent: string[],
): HostedBackendStarter {
  return (options) => {
    spawned.push(options);
    return {
      adoptsPresetSessionId: true,
      sendMessage(content) {
        sent.push(content);
        options.callbacks.onEvent(
          { kind: "text_delta", text: `答复:${content}` },
          { type: "assistant" },
        );
        options.callbacks.onEvent({ kind: "turn_outcome", outcome: "success" }, { type: "result" });
      },
      respondApproval() {
        return true;
      },
      busy() {
        return false;
      },
      kill() {},
    };
  };
}

export function agentInfo(): HostedAgentInfo {
  return {
    agent_id: "ag_1",
    project: "proj",
    backend: "claude",
    sessions: [{ stream_key: STREAM, backend_session_id: "" }],
  };
}

export function messageItem(id: number, runId: string, content: string): HostedQueueItem {
  return {
    id,
    agent_id: "ag_1",
    stream_key: STREAM,
    run_id: runId,
    reply_ctx: `rc_${id}`,
    kind: "message",
    content,
    interrupt_id: "",
    decision: "",
  };
}

export interface CycleHarness {
  client: FakeConsole;
  spawned: HostedBackendSpawnOptions[];
  sent: string[];
  attributed: Array<{ sessionId: string; project: string }>;
  cycle: AgentHostSyncCycle;
}

export function makeCycle(options: { listCatalog?: HostCatalogLister } = {}): CycleHarness {
  const client = new FakeConsole();
  const spawned: HostedBackendSpawnOptions[] = [];
  const sent: string[] = [];
  const attributed: Array<{ sessionId: string; project: string }> = [];
  const cycle = createAgentHostSyncCycle({
    client,
    cwdOf: (project) => (project === "proj" ? "/work/proj" : undefined),
    starters: { claude: starterOf(spawned, sent) },
    ...(options.listCatalog === undefined ? {} : { listCatalog: options.listCatalog }),
    idleMs: 30 * 60_000,
    attributeSession: (sessionId, project) => attributed.push({ sessionId, project }),
    logger: silentLogger,
  });
  return { client, spawned, sent, attributed, cycle };
}

export function configOf(overrides: Partial<CollectorConfig> = {}): CollectorConfig {
  return {
    ingestUrl: "http://127.0.0.1:8787/api/ingest",
    baseUrl: "http://127.0.0.1:8787",
    collectorId: "macmini-01",
    secret: "secret",
    registeredProjects: ["proj"],
    stateDir: "/tmp/unused",
    claudeDir: "/tmp/unused",
    ccConnectDir: "/tmp/unused",
    ccConnectConfigs: [],
    claudeJsonPath: "/tmp/unused/claude.json",
    extraProjects: [],
    pollMs: 1_000,
    heartbeatMs: 60_000,
    discoveryMs: 300_000,
    configSyncMs: 60_000,
    dispatchMs: 0,
    hostMs: 2_000,
    hostIdleMs: 30 * 60_000,
    hostClaude: null,
    hostCodex: null,
    hostAcp: [],
    mirrorMs: 0,
    sessionTimeoutMs: 30 * 60_000,
    dispatchModel: null,
    dispatchClaude: null,
    busySessionWindowMs: 15 * 60_000,
    maxMachineSessions: 2,
    dispatchBackoffRounds: 5,
    batchMaxItems: 8,
    batchMax: 500,
    backfill: "all",
    spoolMaxBytes: 512 * 1024 * 1024,
    requestTimeoutMs: 5_000,
    collectorVersion: "0.3.1",
    ...overrides,
  };
}
