/**
 * session_injection 仓储：控制台发消息的注入队列。
 *
 * 控制台落库、aw-node 拉取执行（调本机 cc-connect 的 webhook 起轮），
 * 控制台不直连任何执行机。
 */
import type { Db } from "../database.js";

export type SessionInjectionStatus = "pending" | "sent" | "failed";

export interface SessionInjection {
  id: number;
  streamKey: string;
  agentId: string;
  runId: string;
  content: string;
  ccProject: string;
  ccSessionKey: string;
  status: SessionInjectionStatus;
  error: string;
  createdAt: number;
  sentAt: number | null;
}

const COLUMNS = `
  id, stream_key AS "streamKey", agent_id AS "agentId", run_id AS "runId", content,
  cc_project AS "ccProject", cc_session_key AS "ccSessionKey", status, error,
  created_at AS "createdAt", sent_at AS "sentAt"
`;

export async function createSessionInjection(
  db: Db,
  input: {
    streamKey: string;
    agentId: string;
    runId: string;
    content: string;
    ccProject: string;
    ccSessionKey: string;
    now: number;
  },
): Promise<SessionInjection> {
  const row = await db.get<{ id: string | number }>(
    `INSERT INTO session_injection
       (stream_key, agent_id, run_id, content, cc_project, cc_session_key, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)
     RETURNING id`,
    input.streamKey,
    input.agentId,
    input.runId,
    input.content,
    input.ccProject,
    input.ccSessionKey,
    input.now,
  );
  const id = row?.id;
  if (id === undefined) {
    throw new Error("注入队列写入后读不到 id");
  }
  const created = await findSessionInjection(db, Number(id));
  if (created === undefined) {
    throw new Error("注入队列写入后读不到");
  }
  return created;
}

export async function findSessionInjection(
  db: Db,
  id: number,
): Promise<SessionInjection | undefined> {
  return (await db.get(
    `SELECT ${COLUMNS} FROM session_injection WHERE id = ?`,
    id,
  )) as SessionInjection | undefined;
}

/** 拉取待注入：按项目过滤（一台 aw-node 只管本机的 cc-connect 项目） */
export async function listPendingSessionInjections(
  db: Db,
  query: { projects: readonly string[]; limit?: number },
): Promise<SessionInjection[]> {
  if (query.projects.length === 0) {
    return [];
  }
  const placeholders = query.projects.map(() => "?").join(", ");
  const limit = Math.min(Math.max(query.limit ?? 20, 1), 100);
  return (await db.all(
    `SELECT ${COLUMNS} FROM session_injection
     WHERE status = 'pending' AND cc_project IN (${placeholders})
     ORDER BY created_at ASC LIMIT ${limit}`,
    ...query.projects,
  )) as SessionInjection[];
}

/** 回执：sent 成功，failed 带原因；重复回执幂等（已 sent/failed 不再改） */
export async function settleSessionInjection(
  db: Db,
  input: { id: number; ok: boolean; error?: string | undefined; now: number },
): Promise<SessionInjection | undefined> {
  await db.run(
    `UPDATE session_injection
     SET status = ?, error = ?, sent_at = ?
     WHERE id = ? AND status = 'pending'`,
    input.ok ? "sent" : "failed",
    input.error ?? "",
    input.now,
    input.id,
  );
  return findSessionInjection(db, input.id);
}
