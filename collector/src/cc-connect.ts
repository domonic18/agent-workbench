/**
 * cc-connect 本地 API 客户端（镜像路径用）
 *
 * 只读回环上的 cc-connect：管理 API 读会话与历史，webhook 起轮。
 * 凭据只在本机读取与使用，永不进入任何上报。
 */
import { existsSync, readFileSync } from "node:fs";
import { parse as parseToml } from "smol-toml";
import { resolveConfigPaths } from "./discovery.js";

/** cc-connect 的本地 HTTP 端点 */
export interface CcEndpoints {
  /** 管理 API：读会话清单与历史 */
  management?: { port: number; token: string } | undefined;
  /** webhook：起一轮 Agent（注入路径） */
  webhook?: { port: number; token: string; path: string } | undefined;
}

interface ParsedSection {
  enabled?: unknown;
  port?: unknown;
  token?: unknown;
  path?: unknown;
}

function readSection(file: unknown, name: "management" | "webhook"): ParsedSection | undefined {
  if (typeof file !== "object" || file === null) {
    return undefined;
  }
  const section = (file as Record<string, unknown>)[name];
  if (typeof section !== "object" || section === null) {
    return undefined;
  }
  return section as ParsedSection;
}

function portOf(section: ParsedSection | undefined): number | undefined {
  if (section === undefined) {
    return undefined;
  }
  const port = typeof section.port === "number" ? section.port : Number(section.port);
  return Number.isInteger(port) && port > 0 ? port : undefined;
}

/**
 * 解析本机 cc-connect 的管理/webhook 端点。
 *
 * 端口为 0 或 enabled=false 视为未开；多份候选配置取第一个开了的。
 */
export function resolveCcEndpoints(configPaths?: string[]): CcEndpoints {
  const endpoints: CcEndpoints = {};
  for (const path of resolveConfigPaths(configPaths)) {
    if (!existsSync(path)) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = parseToml(readFileSync(path, "utf8"));
    } catch {
      continue;
    }
    const management = readSection(parsed, "management");
    if (endpoints.management === undefined) {
      const port = portOf(management);
      const token = management?.token;
      if (port !== undefined && typeof token === "string" && token !== "") {
        endpoints.management = { port, token };
      }
    }
    const webhook = readSection(parsed, "webhook");
    if (endpoints.webhook === undefined) {
      const port = portOf(webhook);
      const token = webhook?.token;
      if (port !== undefined && typeof token === "string" && token !== "") {
        endpoints.webhook = {
          port,
          token,
          path: typeof webhook?.path === "string" && webhook.path !== "" ? webhook.path : "/hook",
        };
      }
    }
    if (endpoints.management !== undefined && endpoints.webhook !== undefined) {
      break;
    }
  }
  return endpoints;
}

/** cc-connect 侧的会话摘要 */
export interface CcSessionSummary {
  id: string;
  sessionKey: string;
  platform: string;
  /** 是否是该 session_key 当前活跃的那条会话 */
  active: boolean;
  historyCount: number;
  lastMessage?: { role: string; content: string; timestamp: string } | undefined;
  updatedAt: string;
}

/** cc-connect 侧的历史条目 */
export interface CcHistoryEntry {
  role: string;
  content: string;
  timestamp: string;
}

/** cc-connect 侧的会话详情 */
export interface CcSessionDetail {
  agentSessionId: string;
  history: CcHistoryEntry[];
}

export interface CcConnectClient {
  /** 项目清单 */
  listProjects(): Promise<string[]>;
  /** 某项目的会话清单 */
  listSessions(project: string): Promise<CcSessionSummary[]>;
  /** 某会话的详情与历史尾部 */
  getSession(project: string, sessionId: string, historyLimit: number): Promise<CcSessionDetail>;
}

export interface CcConnectClientOptions {
  port: number;
  token: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function createCcConnectClient(options: CcConnectClientOptions): CcConnectClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;

  async function get(path: string): Promise<unknown> {
    const response = await fetchImpl(`http://127.0.0.1:${options.port}${path}`, {
      headers: { authorization: `Bearer ${options.token}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`cc-connect ${path} -> HTTP ${response.status}: ${text.slice(0, 200)}`);
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new Error(`cc-connect ${path} 返回的不是 JSON`);
    }
  }

  function dataOf(payload: unknown): Record<string, unknown> | undefined {
    return asRecord(asRecord(payload)?.data);
  }

  return {
    async listProjects() {
      const data = dataOf(await get("/api/v1/projects"));
      const list = data?.projects;
      if (!Array.isArray(list)) {
        return [];
      }
      return list
        .map((item) => asString(asRecord(item)?.name))
        .filter((name): name is string => name !== undefined && name !== "");
    },

    async listSessions(project) {
      const data = dataOf(await get(`/api/v1/projects/${encodeURIComponent(project)}/sessions`));
      const list = data?.sessions;
      if (!Array.isArray(list)) {
        return [];
      }
      const sessions: CcSessionSummary[] = [];
      for (const raw of list) {
        const item = asRecord(raw);
        if (item === undefined) {
          continue;
        }
        const id = asString(item.id);
        const sessionKey = asString(item.session_key);
        if (id === undefined || sessionKey === undefined) {
          continue;
        }
        const last = asRecord(item.last_message);
        sessions.push({
          id,
          sessionKey,
          platform: asString(item.platform) ?? "",
          active: item.active === true,
          historyCount: asNumber(item.history_count) ?? 0,
          updatedAt: asString(item.updated_at) ?? "",
          ...(last === undefined
            ? {}
            : {
                lastMessage: {
                  role: asString(last.role) ?? "",
                  content: asString(last.content) ?? "",
                  timestamp: asString(last.timestamp) ?? "",
                },
              }),
        });
      }
      return sessions;
    },

    async getSession(project, sessionId, historyLimit) {
      const data = dataOf(
        await get(
          `/api/v1/projects/${encodeURIComponent(project)}/sessions/${encodeURIComponent(sessionId)}?history_limit=${historyLimit}`,
        ),
      );
      const history: CcHistoryEntry[] = [];
      const list = data?.history;
      if (Array.isArray(list)) {
        for (const raw of list) {
          const item = asRecord(raw);
          if (item === undefined) {
            continue;
          }
          const role = asString(item.role);
          const content = asString(item.content);
          const timestamp = asString(item.timestamp);
          if (role === undefined || content === undefined || timestamp === undefined) {
            continue;
          }
          history.push({ role, content, timestamp });
        }
      }
      return {
        agentSessionId: asString(data?.agent_session_id) ?? "",
        history,
      };
    },
  };
}
