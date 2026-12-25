import { randomUUID } from "node:crypto";
import type {
  ConfigAckRequest,
  ConfigAckResponse,
  DiscoveryReport,
  PullConfigResponse,
  SessionInjectionAckRequest,
  SessionInjectionPullRequest,
  SessionInjectionPullResponse,
  SessionMirrorRequestBody,
  SessionMirrorResponse,
} from "../../src/shared/aw-node-wire.js";
import type {
  HostedAckRequest,
  HostedAbortRequest,
  HostedCatalogReport,
  HostedEventsRequest,
  HostedEventsResponse,
  HostedPullResponse,
  HostedStatusRequest,
} from "../../src/shared/hosted-wire.js";

export interface OutgoingEvent {
  seq: number;
  inode: number;
  offset: number;
  kind: string;
  occurred_at: number;
  payload: unknown;
}

export interface BatchRequest {
  collector_id: string;
  agent_project: string;
  stream_id: string;
  batch: OutgoingEvent[];
  sent_at: number;
}

export interface BatchResponse {
  acked_seq: number;
  /** 被服务端跳过(内容存不下)的坏项数;大于 0 表示有事件没入库 */
  rejected?: number;
}

/** run 收尾权威宣告(04 §2 L1):派发会话进程退出时上报,机器 Bearer 鉴权 */
export interface RunEndRequest {
  agent_project: string;
  stream_id: string;
  ended_at: number;
  exit_code: number | null;
  signal: string | null;
}

export class ConsoleHttpError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, body: unknown) {
    super(`控制台返回 HTTP ${status}${describeError(body)}`);
    this.name = "ConsoleHttpError";
    this.status = status;
    this.body = body;
  }
}

function describeError(body: unknown): string {
  if (typeof body !== "object" || body === null) {
    return "";
  }
  const error = (body as Record<string, unknown>).error;
  if (typeof error !== "object" || error === null) {
    return "";
  }
  const message = (error as Record<string, unknown>).message;
  const detail = describeDetail((error as Record<string, unknown>).detail);
  if (typeof message !== "string") {
    return detail === "" ? "" : `: ${detail}`;
  }
  return detail === "" ? `: ${message}` : `: ${message}（${detail}）`;
}

/**
 * 校验失败明细转成一行短文案
 *
 * 控制台 422 的 detail 是字段路径与说明(不含取值)。带上它,
 * 执行机日志就能直接说清「哪个字段不合规」,不用靠猜。
 */
function describeDetail(detail: unknown): string {
  if (!Array.isArray(detail)) {
    return "";
  }
  return detail
    .slice(0, 3)
    .map((item) => {
      if (typeof item !== "object" || item === null) return "";
      const path = (item as Record<string, unknown>).path;
      const message = (item as Record<string, unknown>).message;
      const at = typeof path === "string" && path !== "" ? path : "(根)";
      const why = typeof message === "string" ? message : "";
      return `${at}${why === "" ? "" : `: ${why}`}`;
    })
    .filter((text) => text !== "")
    .join("; ");
}

export interface ConsoleClientOptions {
  ingestUrl: string;
  baseUrl: string;
  collectorId: string;
  secret: string;
  timeoutMs?: number;
}

export interface ConsoleClient {
  postBatch(request: BatchRequest): Promise<BatchResponse>;
  postHeartbeat(payload: Record<string, unknown>): Promise<{ ok: boolean; projects: string[] }>;
  getProjects(): Promise<string[]>;
  healthz(): Promise<boolean>;
  postDiscovery(report: DiscoveryReport): Promise<{ ok: boolean; received_at: number }>;
  pullConfig(): Promise<PullConfigResponse>;
  ackConfig(acks: ConfigAckRequest["agents"]): Promise<ConfigAckResponse>;
  /** 宣告派发会话进程退出;无 running run 时控制台返回 run_id=null,幂等 */
  postRunEnd(request: RunEndRequest): Promise<{ run_id: string | null }>;
  /** 镜像增量上报:cc-connect 会话历史与飞书富媒体;应答带 backfill 要求重推缺头部历史的会话 */
  postSessionMirror(request: SessionMirrorRequestBody): Promise<SessionMirrorResponse>;
  /** 拉取待注入的控制台消息 */
  pullSessionInjections(projects: string[]): Promise<SessionInjectionPullResponse>;
  /** 回执注入结果 */
  ackSessionInjection(request: SessionInjectionAckRequest): Promise<{ ok: boolean }>;
  /** 拉取本机 hosted 形态 Agent 的会话清单与待执行项 */
  pullHosted(): Promise<HostedPullResponse>;
  /** 回执宿主队列项执行结果 */
  ackHosted(request: HostedAckRequest): Promise<{ ok: boolean }>;
  /** 上报宿主后端归一化帧批 */
  postHostedEvents(request: HostedEventsRequest): Promise<HostedEventsResponse>;
  /** 登记后端原生会话 id 并保活 */
  postHostedStatus(request: HostedStatusRequest): Promise<{ ok: boolean }>;
  /** 宣判无终态轮次截断 */
  abortHostedRuns(request: HostedAbortRequest): Promise<{ ok: boolean }>;
  /** 上报原生会话目录列举结果 */
  postHostedCatalog(request: HostedCatalogReport): Promise<{ ok: boolean }>;
}

function asProjects(value: unknown): string[] {
  if (typeof value !== "object" || value === null) {
    return [];
  }
  const projects = (value as Record<string, unknown>).projects;
  if (!Array.isArray(projects)) {
    return [];
  }
  return projects.filter((item): item is string => typeof item === "string");
}

export function createConsoleClient(options: ConsoleClientOptions): ConsoleClient {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const auth = `Bearer ${options.collectorId}.${options.secret}`;

  async function request(path: string, init: RequestInit): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(path, {
        ...init,
        headers: {
          authorization: auth,
          "content-type": "application/json",
          ...init.headers,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`请求控制台失败: ${message}`, { cause: error });
    }
    const text = await response.text();
    let body: unknown = null;
    if (text !== "") {
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
    }
    if (!response.ok) {
      throw new ConsoleHttpError(response.status, body);
    }
    return body;
  }

  return {
    async postBatch(requestBody) {
      const body = await request(options.ingestUrl, {
        method: "POST",
        body: JSON.stringify(requestBody),
      });
      const acked = typeof body === "object" && body !== null
        ? (body as Record<string, unknown>).acked_seq
        : undefined;
      if (typeof acked !== "number" || !Number.isInteger(acked) || acked < 0) {
        throw new Error("控制台响应缺少有效的 acked_seq");
      }
      const rejected = typeof body === "object" && body !== null
        ? (body as Record<string, unknown>).rejected
        : undefined;
      return {
        acked_seq: acked,
        rejected: typeof rejected === "number" ? rejected : 0,
      };
    },

    async postHeartbeat(payload) {
      const body = await request(`${options.baseUrl}/api/ingest/heartbeat`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      return { ok: true, projects: asProjects(body) };
    },

    async getProjects() {
      const body = await request(`${options.baseUrl}/api/ingest/projects`, { method: "GET" });
      return asProjects(body);
    },

    async healthz() {
      try {
        const response = await fetch(`${options.baseUrl}/healthz`, {
          signal: AbortSignal.timeout(timeoutMs),
        });
        return response.ok;
      } catch {
        return false;
      }
    },

    async postDiscovery(report) {
      const body = await request(`${options.baseUrl}/api/aw-node/discovery`, {
        method: "POST",
        headers: { "idempotency-key": randomUUID() },
        body: JSON.stringify(report),
      });
      const ok = (body as Record<string, unknown> | null)?.ok === true;
      if (!ok) {
        throw new Error("发现上报响应异常");
      }
      return body as { ok: boolean; received_at: number };
    },

    async pullConfig() {
      return (await request(`${options.baseUrl}/api/aw-node/config`, {
        method: "POST",
        body: "{}",
      })) as PullConfigResponse;
    },

    async ackConfig(acks: ConfigAckRequest["agents"]) {
      return (await request(`${options.baseUrl}/api/aw-node/config/ack`, {
        method: "POST",
        headers: { "idempotency-key": randomUUID() },
        body: JSON.stringify({ agents: acks } satisfies ConfigAckRequest),
      })) as ConfigAckResponse;
    },

    async postRunEnd(requestBody) {
      const body = (await request(`${options.baseUrl}/api/aw-node/run-end`, {
        method: "POST",
        body: JSON.stringify(requestBody),
      })) as Record<string, unknown> | null;
      const runId = body?.run_id;
      return { run_id: typeof runId === "string" ? runId : null };
    },

    async postSessionMirror(requestBody) {
      return (await request(`${options.baseUrl}/api/aw-node/session-mirror`, {
        method: "POST",
        body: JSON.stringify(requestBody),
      })) as SessionMirrorResponse;
    },

    async pullSessionInjections(projects) {
      return (await request(`${options.baseUrl}/api/aw-node/session-injection/pull`, {
        method: "POST",
        body: JSON.stringify({ projects } satisfies SessionInjectionPullRequest),
      })) as SessionInjectionPullResponse;
    },

    async ackSessionInjection(requestBody: SessionInjectionAckRequest) {
      await request(`${options.baseUrl}/api/aw-node/session-injection/ack`, {
        method: "POST",
        body: JSON.stringify(requestBody),
      });
      return { ok: true };
    },

    async pullHosted() {
      return (await request(`${options.baseUrl}/api/aw-node/host/pull`, {
        method: "POST",
        body: "{}",
      })) as HostedPullResponse;
    },

    async ackHosted(requestBody) {
      await request(`${options.baseUrl}/api/aw-node/host/ack`, {
        method: "POST",
        body: JSON.stringify(requestBody),
      });
      return { ok: true };
    },

    async postHostedEvents(requestBody) {
      return (await request(`${options.baseUrl}/api/aw-node/host/events`, {
        method: "POST",
        body: JSON.stringify(requestBody),
      })) as HostedEventsResponse;
    },

    async postHostedStatus(requestBody) {
      await request(`${options.baseUrl}/api/aw-node/host/status`, {
        method: "POST",
        body: JSON.stringify(requestBody),
      });
      return { ok: true };
    },

    async abortHostedRuns(requestBody) {
      await request(`${options.baseUrl}/api/aw-node/host/abort`, {
        method: "POST",
        body: JSON.stringify(requestBody),
      });
      return { ok: true };
    },

    async postHostedCatalog(requestBody) {
      await request(`${options.baseUrl}/api/aw-node/host/catalog`, {
        method: "POST",
        body: JSON.stringify(requestBody),
      });
      return { ok: true };
    },
  };
}
