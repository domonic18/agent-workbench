/**
 * session_injection 仓储：控制台发消息的注入队列。
 *
 * 控制台落库、aw-node 拉取执行：镜像形态调本机 cc-connect 的 webhook 起轮；
 * hosted 形态交给终端 Agent 会话宿主（kind 区分注入消息与待批回注），
 * 控制台不直连任何执行机。
 */
import type { SessionDecision } from "../../shared/constants.js";
import type { Db } from "../database.js";

export type SessionInjectionStatus = "pending" | "sent" | "failed";
export type SessionInjectionKind = "message" | "decision";

export interface SessionInjection {
  id: number;
  streamKey: string;
  agentId: string;
  runId: string;
  content: string;
  ccProject: string;
  ccSessionKey: string;
  kind: SessionInjectionKind;
  replyCtx: string;
  interruptId: string;
  decision: SessionDecision | "";
  status: SessionInjectionStatus;
  error: string;
  createdAt: number;
  sentAt: number | null;
}

const COLUMNS = `
  id, stream_key AS "streamKey", agent_id AS "agentId", run_id AS "runId", content,
  cc_project AS "ccProject", cc_session_key AS "ccSessionKey",
  kind, reply_ctx AS "replyCtx", interrupt_id AS "interruptId", decision,
  status, error, created_at AS "createdAt", sent_at AS "sentAt"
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
    kind?: SessionInjectionKind | undefined;
    replyCtx?: string | undefined;
    interruptId?: string | undefined;
    decision?: SessionDecision | "" | undefined;
    now: number;
  },
): Promise<SessionInjection> {
  const row = await db.get<{ id: string | number }>(
    `INSERT INTO session_injection
       (stream_key, agent_id, run_id, content, cc_project, cc_session_key,
        kind, reply_ctx, interrupt_id, decision, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
     RETURNING id`,
    input.streamKey,
    input.agentId,
    input.runId,
    input.content,
    input.ccProject,
    input.ccSessionKey,
    input.kind ?? "message",
    input.replyCtx ?? "",
    input.interruptId ?? "",
    input.decision ?? "",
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

/**
 * 拉取待注入：按项目过滤（一台 aw-node 只管本机的 cc-connect 项目）。
 * 宿主形态（hosted）的 Agent 走自己的宿主拉取端点，不从这里漏出去——
 * 否则镜像路径的 aw-node 会把宿主注入当 webhook 注入调给 cc-connect。
 */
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
       AND NOT EXISTS (
         SELECT 1 FROM agent_conversation ac
         WHERE ac.agent_id = session_injection.agent_id AND ac.mode = 'hosted'
       )
     ORDER BY created_at ASC, id ASC LIMIT ${limit}`,
    ...query.projects,
  )) as SessionInjection[];
}

/** 拉取宿主形态的待执行项：按本机持有的 hosted Agent 归属过滤 */
export async function listPendingHostedInjections(
  db: Db,
  query: { agentIds: readonly string[]; limit?: number },
): Promise<SessionInjection[]> {
  if (query.agentIds.length === 0) {
    return [];
  }
  const placeholders = query.agentIds.map(() => "?").join(", ");
  const limit = Math.min(Math.max(query.limit ?? 20, 1), 100);
  return (await db.all(
    `SELECT ${COLUMNS} FROM session_injection
     WHERE status = 'pending' AND agent_id IN (${placeholders})
     ORDER BY created_at ASC, id ASC LIMIT ${limit}`,
    ...query.agentIds,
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

/** 切换形态时的在途清理：该 Agent 尚未被拉取的注入全部置 failed */
export async function failPendingSessionInjections(
  db: Db,
  input: { agentId: string; error: string; now: number },
): Promise<number> {
  const result = await db.run(
    `UPDATE session_injection
     SET status = 'failed', error = ?, sent_at = ?
     WHERE agent_id = ? AND status = 'pending'`,
    input.error,
    input.now,
    input.agentId,
  );
  return result.changes;
}
