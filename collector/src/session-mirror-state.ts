/**
 * 镜像游标：记每个飞书会话「已经上报到哪了」。
 *
 * 单独一个文件，与采集断点（streams.json）分开：断点的版本语义是事故沉淀过的，
 * 不为镜像游标改它。
 */
import { closeSync, fsyncSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { join } from "node:path";

/** 一条会话的镜像游标 */
export interface MirrorCursor {
  /** 已上报的最后一条历史条目指纹（时间戳|角色|内容哈希） */
  lastEntry?: string | undefined;
  /** 已上报的最后一条历史条目时间戳（cc-connect 原样，RFC3339） */
  lastEntryAt?: string | undefined;
  /** 上次上报时的 cc-connect 会话 id（Agent 侧上下文指纹） */
  agentSessionId?: string | undefined;
  /** 上次上报时的历史条数；变化说明有新内容 */
  historyCount?: number | undefined;
  /**
   * 上次拉到的历史窗口内 user/assistant 条数（含未上报的头部）。
   * 随上报带给控制台对账：缺头部就回 backfill，届时这些字段会被重置以触发全窗拉取。
   */
  windowCount?: number | undefined;
  /** 已上报的最后一个飞书机器人消息时间（epoch ms） */
  lastMessageAt?: number | undefined;
  /** 已上报的飞书机器人消息 id（最近若干条，防同一秒重复） */
  seenMessageIds?: string[] | undefined;
}

export interface MirrorCursorFile {
  version: 1;
  cursors: Record<string, MirrorCursor>;
}

function cursorPath(stateDir: string): string {
  return join(stateDir, "state", "session-mirror.json");
}

export function emptyMirrorCursors(): MirrorCursorFile {
  return { version: 1, cursors: {} };
}

function isCursor(value: unknown): value is MirrorCursor {
  return typeof value === "object" && value !== null;
}

/** 读游标；文件缺失或坏了都当没有游标（重报由控制台去重兜住） */
export function loadMirrorCursors(stateDir: string): MirrorCursorFile {
  let raw: string;
  try {
    raw = readFileSync(cursorPath(stateDir), "utf8");
  } catch {
    return emptyMirrorCursors();
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const cursors = parsed.cursors;
    if (typeof cursors !== "object" || cursors === null) {
      return emptyMirrorCursors();
    }
    const result = emptyMirrorCursors();
    for (const [key, value] of Object.entries(cursors)) {
      if (isCursor(value)) {
        result.cursors[key] = value;
      }
    }
    return result;
  } catch {
    return emptyMirrorCursors();
  }
}

/** tmp + rename：半截 JSON 会让下次启动丢掉全部游标 */
export function saveMirrorCursors(stateDir: string, cursors: MirrorCursorFile): void {
  const path = cursorPath(stateDir);
  const tmp = `${path}.tmp`;
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, JSON.stringify(cursors));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
}
