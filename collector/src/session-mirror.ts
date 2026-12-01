/**
 * 飞书会话镜像（collector 侧）
 *
 * 本机 cc-connect 的管理 API 只读轮询：发现会话、增量上报历史；
 * 富媒体（bot 发到群里的图片/文件）从飞书群消息只读拉取并下载字节。
 * 控制台不持有任何飞书凭据——凭据只在本机读取与使用。
 */
import { createHash } from "node:crypto";
import type {
  SessionMirrorAttachment,
  SessionMirrorEntry,
  SessionMirrorSession,
} from "../../src/shared/aw-node-wire.js";
import { createCcConnectClient, resolveCcEndpoints, type CcConnectClient, type CcEndpoints, type CcSessionSummary } from "./cc-connect.js";
import { scanDiscoveryState, type FeishuBotCredentials } from "./discovery.js";
import {
  createFeishuMessagesReader,
  type FeishuMediaKind,
} from "./feishu-messages.js";
import type { FeishuTokenProvider, FetchLike } from "./feishu-token.js";
import { createLogger, type Logger } from "./log.js";
import { loadMirrorCursors, saveMirrorCursors, type MirrorCursor, type MirrorCursorFile } from "./session-mirror-state.js";

const MEDIA_KINDS: FeishuMediaKind[] = ["image", "file", "audio", "media"];

/** 已上报的最后一条历史条目指纹（时间戳|角色|内容哈希） */
function entryFingerprint(entry: { role: string; content: string; timestamp: string }): string {
  const digest = createHash("sha256").update(entry.content).digest("hex").slice(0, 16);
  return `${entry.timestamp}|${entry.role}|${digest}`;
}

export interface SessionMirrorCycleDeps {
  client: import("./http.js").ConsoleClient;
  /** cc-connect 配置候选路径 */
  configs: string[];
  stateDir: string;
  tokens: FeishuTokenProvider;
  logger?: Logger;
  now?: () => number;
  fetchImpl?: FetchLike;
  /** 每次拉取的历史条数上限 */
  historyLimit?: number;
  /** 附件字节上限；超过只带元数据不传字节 */
  maxAttachmentBytes?: number;
  /** 端点与凭据的解析缓存时长 */
  endpointTtlMs?: number;
}

export interface SessionMirrorCycle {
  /** 一轮镜像：发现 → 增量 → 上报；失败不致命，下轮重试 */
  once(): Promise<void>;
}

interface MirrorContext {
  endpoints: CcEndpoints;
  credentials: Map<string, FeishuBotCredentials>;
  expiresAt: number;
}

export function createSessionMirrorCycle(deps: SessionMirrorCycleDeps): SessionMirrorCycle {
  const logger = deps.logger ?? createLogger();
  const now = deps.now ?? Date.now;
  const historyLimit = deps.historyLimit ?? 50;
  const maxAttachmentBytes = deps.maxAttachmentBytes ?? 8 * 1024 * 1024;
  const endpointTtlMs = deps.endpointTtlMs ?? 60_000;
  const fetchImpl = deps.fetchImpl ?? fetch;
  let context: MirrorContext | null = null;
  const cursors: MirrorCursorFile = loadMirrorCursors(deps.stateDir);

  function refreshContext(): MirrorContext | null {
    if (context !== null && context.expiresAt > now()) {
      return context;
    }
    const endpoints = resolveCcEndpoints(deps.configs);
    if (endpoints.management === undefined) {
      return null;
    }
    context = {
      endpoints,
      credentials: scanDiscoveryState(deps.configs).feishuCredentials,
      expiresAt: now() + endpointTtlMs,
    };
    return context;
  }

  /** 同一 session_key 可能有多条会话记录，只镜像当前活跃的那条 */
  function activeOf(list: CcSessionSummary[]): CcSessionSummary | undefined {
    const active = list.find((item) => item.active);
    if (active !== undefined) {
      return active;
    }
    return [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  }

  /** 与游标比对：只取游标之后的新条目；游标不在尾部取回的窗口里则整段都算新（控制台按内容去重） */
  function diffEntries(
    history: { role: string; content: string; timestamp: string }[],
    cursor: MirrorCursor,
  ): SessionMirrorEntry[] {
    const entries: SessionMirrorEntry[] = [];
    let past = cursor.lastEntry === undefined;
    for (const entry of history) {
      if (past) {
        if (entry.role !== "user" && entry.role !== "assistant") {
          continue;
        }
        entries.push({ role: entry.role, content: entry.content, timestamp: entry.timestamp });
        continue;
      }
      if (entryFingerprint(entry) === cursor.lastEntry) {
        past = true;
      }
    }
    return entries;
  }

  function readerFor(project: string) {
    const credentials = context?.credentials.get(project);
    if (credentials === undefined) {
      return undefined;
    }
    return createFeishuMessagesReader({
      appId: credentials.appId,
      appSecret: credentials.appSecret,
      tokens: deps.tokens,
      fetchImpl,
    });
  }

  /**
   * 收集群里的富媒体增量。游标只推进到已见消息的最早时间再退 2 秒——
   * 迟到的消息按 messageId 去重兜住，宁可重取不漏。
   */
  async function collectAttachments(
    project: string,
    chatId: string,
    cursor: MirrorCursor,
  ): Promise<{ attachments: SessionMirrorAttachment[]; lastMessageAt?: number; seen: string[] }> {
    const reader = readerFor(project);
    const seen = cursor.seenMessageIds ?? [];
    if (reader === undefined || chatId === "") {
      return { attachments: [], seen };
    }
    const { messages, error } = await reader.listBotMessages(chatId, cursor.lastMessageAt);
    if (error !== undefined) {
      logger.warn("飞书群消息读取失败", { project, error });
      return {
        attachments: [],
        ...(cursor.lastMessageAt === undefined ? {} : { lastMessageAt: cursor.lastMessageAt }),
        seen,
      };
    }
    const attachments: SessionMirrorAttachment[] = [];
    const fresh: string[] = [];
    let lastMessageAt = cursor.lastMessageAt ?? 0;
    for (const message of messages) {
      fresh.push(message.messageId);
      if (message.createTime > lastMessageAt) {
        lastMessageAt = message.createTime;
      }
      if (seen.includes(message.messageId)) {
        continue;
      }
      const kind = message.msgType as FeishuMediaKind;
      if (!MEDIA_KINDS.includes(kind) || message.fileKey === undefined) {
        continue;
      }
      const resource = await reader.download(message.messageId, message.fileKey, kind);
      if (resource === undefined) {
        continue;
      }
      const oversized = resource.bytes.byteLength > maxAttachmentBytes;
      attachments.push({
        message_id: message.messageId,
        created_at: message.createTime,
        kind,
        name: message.fileName ?? resource.name ?? `attachment.${kind}`,
        mime: resource.mime,
        size: resource.bytes.byteLength,
        ...(oversized ? {} : { data_base64: resource.bytes.toString("base64") }),
      });
    }
    return {
      attachments,
      ...(lastMessageAt > 0 ? { lastMessageAt: lastMessageAt - 2000 } : {}),
      seen: [...fresh, ...seen].slice(0, 200),
    };
  }

  async function once(): Promise<void> {
    const ctx = refreshContext();
    if (ctx === null || ctx.endpoints.management === undefined) {
      return;
    }
    const cc = createCcConnectClient({
      port: ctx.endpoints.management.port,
      token: ctx.endpoints.management.token,
      fetchImpl,
    });
    for (const project of await cc.listProjects()) {
      try {
        await mirrorProject(cc, project);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logger.warn("项目会话镜像失败,下轮重试", { project, error: message });
      }
    }
  }

  async function mirrorProject(cc: CcConnectClient, project: string): Promise<void> {
    const sessions = await cc.listSessions(project);
    const byKey = new Map<string, typeof sessions>();
    for (const session of sessions) {
      if (session.platform !== "feishu" || session.sessionKey === "") {
        continue;
      }
      const list = byKey.get(session.sessionKey) ?? [];
      list.push(session);
      byKey.set(session.sessionKey, list);
    }
    const mirrored: SessionMirrorSession[] = [];
    for (const [sessionKey, list] of byKey) {
      const active = activeOf(list);
      if (active === undefined) {
        continue;
      }
      const cursor = cursors.cursors[sessionKey] ?? {};
      const historyChanged =
        cursor.historyCount !== active.historyCount ||
        cursor.lastEntryAt !== (active.lastMessage?.timestamp ?? "");
      // 游标是旧版落的（量过窗口之前）：补量一次窗口条数，控制台才有对账依据
      const needsWindowCount =
        cursor.lastEntry !== undefined && cursor.windowCount === undefined;
      const detail =
        historyChanged || needsWindowCount
          ? await cc.getSession(project, active.id, historyLimit)
          : { agentSessionId: cursor.agentSessionId ?? "", history: [] };
      const entries = diffEntries(detail.history, cursor);
      const { attachments, lastMessageAt, seen } = await collectAttachments(
        project,
        sessionKey.split(":")[1] ?? "",
        cursor,
      );
      const last = detail.history[detail.history.length - 1];
      const windowCount =
        detail.history.length > 0
          ? detail.history.filter((item) => item.role === "user" || item.role === "assistant").length
          : cursor.windowCount;
      cursors.cursors[sessionKey] = {
        ...(last === undefined
          ? { lastEntry: cursor.lastEntry, lastEntryAt: cursor.lastEntryAt }
          : { lastEntry: entryFingerprint(last), lastEntryAt: last.timestamp }),
        ...(detail.agentSessionId === "" ? {} : { agentSessionId: detail.agentSessionId }),
        historyCount: active.historyCount,
        ...(windowCount === undefined ? {} : { windowCount }),
        ...(lastMessageAt === undefined ? {} : { lastMessageAt }),
        seenMessageIds: seen,
      };
      mirrored.push({
        session_key: sessionKey,
        session_id: active.id,
        agent_session_id: detail.agentSessionId,
        chat_id: sessionKey.split(":")[1] ?? "",
        entries,
        attachments,
        ...(windowCount === undefined ? {} : { history_count: windowCount }),
      });
    }
    if (mirrored.length > 0) {
      const response = await deps.client.postSessionMirror({
        agent_project: project,
        sessions: mirrored,
      });
      // 控制台缺头部历史：只重置历史游标（附件游标保留，免得重新下载字节），
      // 下轮历史被整窗重推，事件层按内容指纹去重
      for (const key of response.backfill ?? []) {
        const cursor = cursors.cursors[key];
        if (cursor === undefined) {
          continue;
        }
        cursors.cursors[key] = {
          ...(cursor.lastMessageAt === undefined ? {} : { lastMessageAt: cursor.lastMessageAt }),
          ...(cursor.seenMessageIds === undefined ? {} : { seenMessageIds: cursor.seenMessageIds }),
        };
      }
      logger.info("会话镜像已上报", {
        project,
        sessions: mirrored.length,
        entries: mirrored.reduce((sum, item) => sum + item.entries.length, 0),
        attachments: mirrored.reduce((sum, item) => sum + item.attachments.length, 0),
        backfill: response.backfill?.length ?? 0,
      });
    }
    saveMirrorCursors(deps.stateDir, cursors);
  }

  return { once };
}
