/**
 * 宿主会话管理器用例的夹具：假后端进程与带捕获回调的宿主管理器。
 */
import type { SessionDecision } from "../../../src/shared/constants.js";
import type { HostedBackend } from "../../../src/shared/hosted-backends.js";
import type { HostedAgentInfo, HostedEvent, HostedFrame, HostedQueueItem } from "../../../src/shared/hosted-wire.js";
import type {
  HostedBackendProcess,
  HostedBackendSpawnOptions,
  HostedBackendStarter,
} from "./backend.js";
import { createHostedSessionHost, type HostedSessionHost } from "./host.js";
import { createLogger } from "../log.js";

export const STREAM = "console:web-ag_1:admin";

export class FakeBackend implements HostedBackendProcess {
  readonly options: HostedBackendSpawnOptions;
  readonly adoptsPresetSessionId: boolean;
  sent: string[] = [];
  approvals: Array<{ requestId: string; decision: SessionDecision }> = [];
  busyFlag = false;
  acceptApproval = true;
  throwOnSend: string | null = null;
  killed = false;

  constructor(options: HostedBackendSpawnOptions) {
    this.options = options;
    this.adoptsPresetSessionId = options.backend !== "codex";
  }

  sendMessage(content: string): void {
    if (this.throwOnSend !== null) {
      throw new Error(this.throwOnSend);
    }
    this.sent.push(content);
  }

  respondApproval(requestId: string, decision: SessionDecision): boolean {
    this.approvals.push({ requestId, decision });
    return this.acceptApproval;
  }

  busy(): boolean {
    return this.busyFlag;
  }

  kill(): void {
    this.killed = true;
  }

  emit(event: HostedEvent, raw?: unknown): void {
    this.options.callbacks.onEvent(event, raw);
  }

  emitSessionId(id: string): void {
    this.options.callbacks.onSessionId(id);
  }

  exit(code: number | null = 0): void {
    this.options.callbacks.onExit({ code, signal: null });
  }
}

export interface Harness {
  host: HostedSessionHost;
  spawned: FakeBackend[];
  batches: Array<{ agentId: string; streamKey: string; frames: HostedFrame[] }>;
  statuses: Array<{ agentId: string; streamKey: string; backendSessionId: string; instanceId: string }>;
  aborts: Array<{ agentId: string; streamKey: string; runIds: string[] }>;
  attributed: Array<{ sessionId: string; project: string }>;
  clock: { value: number };
  failEvents: { value: boolean };
}

export function makeHost(options: {
  starters?: boolean;
  startError?: string;
  cwd?: string | null;
  idleMs?: number;
} = {}): Harness {
  const spawned: FakeBackend[] = [];
  const batches: Harness["batches"] = [];
  const statuses: Harness["statuses"] = [];
  const aborts: Harness["aborts"] = [];
  const attributed: Harness["attributed"] = [];
  const clock = { value: 1_000 };
  const failEvents = { value: false };
  const cwdByProject = new Map<string, string>();
  if (options.cwd !== null) {
    cwdByProject.set("proj", options.cwd ?? "/work/proj");
  }
  const starter: HostedBackendStarter = (spawnOptions) => {
    if (options.startError !== undefined) {
      throw new Error(options.startError);
    }
    const proc = new FakeBackend(spawnOptions);
    spawned.push(proc);
    return proc;
  };
  const starters: Partial<Record<HostedBackend, HostedBackendStarter>> =
    options.starters === false ? {} : { claude: starter, codex: starter };
  const host = createHostedSessionHost({
    starters,
    cwdOf: (project) => cwdByProject.get(project),
    idleMs: options.idleMs ?? 30 * 60_000,
    async onEvents(agentId, streamKey, frames) {
      if (failEvents.value) {
        throw new Error("控制台不可达");
      }
      batches.push({ agentId, streamKey, frames });
    },
    async onStatus(agentId, streamKey, backendSessionId, instanceId) {
      statuses.push({ agentId, streamKey, backendSessionId, instanceId });
    },
    async onAbort(agentId, streamKey, runIds) {
      aborts.push({ agentId, streamKey, runIds });
    },
    attributeSession: (sessionId, project) => attributed.push({ sessionId, project }),
    now: () => clock.value,
    logger: createLogger({ level: "error", sink: () => undefined, now: () => 0 }),
  });
  return { host, spawned, batches, statuses, aborts, attributed, clock, failEvents };
}

export function agentInfo(
  backendSessionId = "",
  backend: HostedBackend = "claude",
): HostedAgentInfo {
  return {
    agent_id: "ag_1",
    project: "proj",
    backend,
    sessions: [{ stream_key: STREAM, backend_session_id: backendSessionId }],
  };
}

export function messageItem(id: number, overrides: Partial<HostedQueueItem> = {}): HostedQueueItem {
  return {
    id,
    agent_id: "ag_1",
    stream_key: STREAM,
    run_id: "run_1",
    reply_ctx: "rc_1",
    kind: "message",
    content: "你好",
    interrupt_id: "",
    decision: "",
    ...overrides,
  };
}

export function decisionItem(
  id: number,
  interruptId: string,
  decision: SessionDecision | "",
  overrides: Partial<HostedQueueItem> = {},
): HostedQueueItem {
  return {
    id,
    agent_id: "ag_1",
    stream_key: STREAM,
    run_id: "run_2",
    reply_ctx: "rc_1",
    kind: "decision",
    content: "",
    interrupt_id: interruptId,
    decision,
    ...overrides,
  };
}

