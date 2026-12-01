import { createHash } from "node:crypto";
import type { Db } from "../database.js";
import { parseJsonObject, toJsonbText } from "../json.js";

/**
 * 会话事件流的一行（arch/08 §4.4）。
 *
 * stream_key = 会话键 = AG-UI 的 threadId；seq 在流内严格递增、无洞。
 * payload 是 AG-UI 事件原文（含 rawEvent 逐字存档），seq 与 stream_key 由列自持。
 */
export interface SessionEventRow {
  streamKey: string;
  seq: number;
  type: string;
  payload: Record<string, unknown>;
  createdAt: number;
}

export interface SessionEventInput {
  type: string;
  payload: Record<string, unknown>;
}

/** 每流一把事务级咨询锁：并发追加同一流时串行分配 seq，保证无洞 */
function streamLockId(streamKey: string): bigint {
  return createHash("sha256").update(streamKey).digest().readBigInt64BE(0);
}

/**
 * 追加一批事件（同属一个上游帧）。
 *
 * dedupeKey 是上游帧的自然标识：重复投递同一帧时整批不落库，返回 duplicate。
 * 一帧可能映射出多个 AG-UI 事件，seq 按顺序连号；去重键只在首个事件上用原值，
 * 其余带 #序号后缀（唯一索引要求流内不重复）。
 */
export async function appendSessionEvents(
  db: Db,
  input: {
    streamKey: string;
    dedupeKey: string;
    events: SessionEventInput[];
    createdAt: number;
  },
): Promise<{ seqs: number[] } | { duplicate: true }> {
  if (input.events.length === 0) {
    return { seqs: [] };
  }
  return db.transaction(async (tx) => {
    await tx.get("SELECT pg_advisory_xact_lock(?)", streamLockId(input.streamKey));
    const seen = await tx.get<{ seq: number }>(
      "SELECT seq FROM session_event WHERE stream_key = ? AND dedupe_key = ?",
      input.streamKey,
      input.dedupeKey,
    );
    if (seen !== undefined) {
      return { duplicate: true as const };
    }
    const head = await tx.get<{ last: number }>(
      "SELECT COALESCE(MAX(seq), 0) AS last FROM session_event WHERE stream_key = ?",
      input.streamKey,
    );
    const base = head?.last ?? 0;
    const seqs: number[] = [];
    for (const [index, event] of input.events.entries()) {
      const seq = base + index + 1;
      await tx.run(
        `INSERT INTO session_event (stream_key, seq, type, payload_json, dedupe_key, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        input.streamKey,
        seq,
        event.type,
        toJsonbText(event.payload),
        index === 0 ? input.dedupeKey : `${input.dedupeKey}#${index}`,
        input.createdAt,
      );
      seqs.push(seq);
    }
    return { seqs };
  });
}

/**
 * 对账镜像流的已见条目数（arch/08 镜像节）。
 *
 * 每条镜像条目恰好落一个无 `#` 后缀的头键：user 条目是 `mirror:usr:<指纹>`、
 * assistant 条目是 `mirror:txt:<指纹>`（同批其余帧带 `#序号` 后缀）。
 * 控制台注入的轮没有 mirror 键，RUN_STARTED 由 startRun 落（origin=web），
 * 单独计——aw-node 报的窗口条数含注入回显，两边口径要补齐才不误报回填。
 */
export async function countMirroredEntries(
  db: Db,
  streamKey: string,
): Promise<{ mirrored: number; injected: number }> {
  const row = await db.get<{ mirrored: number; injected: number }>(
    `SELECT
       COUNT(*) FILTER (WHERE
         (dedupe_key LIKE 'mirror:usr:%' OR dedupe_key LIKE 'mirror:txt:%')
         AND dedupe_key NOT LIKE '%#%') AS "mirrored",
       COUNT(*) FILTER (WHERE
         type = 'RUN_STARTED'
         AND payload_json::jsonb #> '{metadata,aw}' ->> 'origin' = 'web') AS "injected"
     FROM session_event
     WHERE stream_key = ?`,
    streamKey,
  );
  return {
    mirrored: Number(row?.mirrored ?? 0),
    injected: Number(row?.injected ?? 0),
  };
}

/** 取流内最近的 RUN_STARTED 原文（新→旧；镜像的注入回显判定用） */
export async function listRecentRunStartedPayloads(
  db: Db,
  streamKey: string,
  limit: number,
): Promise<Record<string, unknown>[]> {
  const rows = (await db.all(
    `SELECT payload_json AS "payloadJson" FROM session_event
     WHERE stream_key = ? AND type = 'RUN_STARTED'
     ORDER BY seq DESC LIMIT ?`,
    streamKey,
    limit,
  )) as { payloadJson: string }[];
  return rows.map((row) => parseJsonObject(row.payloadJson));
}

/**
 * 一次取多条流的**轮次级事件**（`RUN_STARTED` / `RUN_FINISHED`）。
 * 清单页要按流推导未决待批数：逐流扫全量太贵，只取轮次级事件一次查完。
 */export async function listSessionRunEvents(
  db: Db,
  streamKeys: readonly string[],
): Promise<{ streamKey: string; type: string; payload: Record<string, unknown> }[]> {
  if (streamKeys.length === 0) {
    return [];
  }
  const placeholders = streamKeys.map(() => "?").join(", ");
  const rows = (await db.all(
    `SELECT stream_key AS "streamKey", type, payload_json AS "payloadJson"
       FROM session_event
      WHERE stream_key IN (${placeholders})
        AND type IN ('RUN_STARTED', 'RUN_FINISHED')
      ORDER BY stream_key ASC, seq ASC`,
    ...streamKeys,
  )) as { streamKey: string; type: string; payloadJson: string }[];

  return rows.map((row) => ({
    streamKey: row.streamKey,
    type: row.type,
    payload: parseJsonObject(row.payloadJson),
  }));
}

/** 取流内 seq 大于 afterSeq 的事件（续传补发）；afterSeq 省略时取全流 */
export async function listSessionEvents(
  db: Db,
  query: { streamKey: string; afterSeq?: number; limit?: number },
): Promise<SessionEventRow[]> {
  const params: unknown[] = [query.streamKey];
  let after = "";
  if (query.afterSeq !== undefined) {
    after = "AND seq > ?";
    params.push(query.afterSeq);
  }
  params.push(query.limit ?? 1000);
  const rows = (await db.all(
    `SELECT stream_key AS "streamKey", seq, type,
            payload_json AS "payloadJson", created_at AS "createdAt"
       FROM session_event
      WHERE stream_key = ? ${after}
      ORDER BY seq ASC
      LIMIT ?`,
    ...params,
  )) as { streamKey: string; seq: number; type: string; payloadJson: string; createdAt: number }[];

  return rows.map((row) => ({
    streamKey: row.streamKey,
    seq: row.seq,
    type: row.type,
    payload: parseJsonObject(row.payloadJson),
    createdAt: row.createdAt,
  }));
}
