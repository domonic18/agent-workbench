import { LIST_LIMITS, type SessionOrigin } from "../../shared/constants.js";
import type { Db } from "../database.js";

export interface SessionConversation {
  streamKey: string;
  agentId: string;
  platform: string;
  scope: string;
  userId: string;
  /** 飞书群;Web 起源的会话没有群 */
  chatId: string | null;
  origin: SessionOrigin;
  /** cc-connect 项目名(镜像形态) */
  ccProject: string;
  /** cc-connect 侧会话 id(镜像形态) */
  ccSessionId: string;
  /** Agent 侧会话 id:上下文指纹(镜像形态) */
  agentSessionId: string;
  createdAt: number;
  updatedAt: number;
}

const COLUMNS = `
  stream_key AS "streamKey", agent_id AS "agentId", platform, scope, user_id AS "userId",
  chat_id AS "chatId", origin, cc_project AS "ccProject", cc_session_id AS "ccSessionId",
  agent_session_id AS "agentSessionId", created_at AS "createdAt", updated_at AS "updatedAt"
`;

export async function findSessionConversation(
  db: Db,
  streamKey: string,
): Promise<SessionConversation | undefined> {
  return (await db.get(
    `SELECT ${COLUMNS} FROM session_conversation WHERE stream_key = ?`,
    streamKey,
  )) as SessionConversation | undefined;
}

export async function listSessionConversations(
  db: Db,
  query: { agentId?: string; limit?: number } = {},
): Promise<SessionConversation[]> {
  const limit = Math.min(Math.max(query.limit ?? LIST_LIMITS.default, 1), LIST_LIMITS.max);
  if (query.agentId !== undefined) {
    return (await db.all(
      `SELECT ${COLUMNS} FROM session_conversation
       WHERE agent_id = ? ORDER BY updated_at DESC LIMIT ?`,
      query.agentId,
      limit,
    )) as SessionConversation[];
  }
  return (await db.all(
    `SELECT ${COLUMNS} FROM session_conversation ORDER BY updated_at DESC LIMIT ?`,
    limit,
  )) as SessionConversation[];
}

/**
 * 建绑定;同一把流键重复建时只更新可变字段(飞书群、活跃时间、cc-connect 会话身份),
 * 不覆盖归属。流键是上游会话身份,归属变了就是另一条会话,不能被后来者顶掉。
 */
export async function upsertSessionConversation(
  db: Db,
  input: {
    streamKey: string;
    agentId: string;
    platform: string;
    scope: string;
    userId: string;
    chatId: string | null;
    origin: SessionOrigin;
    ccProject?: string | undefined;
    ccSessionId?: string | undefined;
    agentSessionId?: string | undefined;
    now: number;
  },
): Promise<SessionConversation> {
  await db.run(
    `INSERT INTO session_conversation
       (stream_key, agent_id, platform, scope, user_id, chat_id, origin,
        cc_project, cc_session_id, agent_session_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (stream_key) DO UPDATE SET
       chat_id = excluded.chat_id,
       updated_at = excluded.updated_at,
       cc_project = CASE WHEN excluded.cc_project = '' THEN session_conversation.cc_project ELSE excluded.cc_project END,
       cc_session_id = CASE WHEN excluded.cc_session_id = '' THEN session_conversation.cc_session_id ELSE excluded.cc_session_id END,
       agent_session_id = CASE WHEN excluded.agent_session_id = '' THEN session_conversation.agent_session_id ELSE excluded.agent_session_id END`,
    input.streamKey,
    input.agentId,
    input.platform,
    input.scope,
    input.userId,
    input.chatId,
    input.origin,
    input.ccProject ?? "",
    input.ccSessionId ?? "",
    input.agentSessionId ?? "",
    input.now,
    input.now,
  );
  const record = await findSessionConversation(db, input.streamKey);
  if (record === undefined) {
    throw new Error("会话绑定写入后读不到");
  }
  return record;
}

/** 触达时间;用于会话清单按最近活跃排序 */
export async function touchSessionConversation(
  db: Db,
  streamKey: string,
  now: number,
): Promise<void> {
  await db.run(
    "UPDATE session_conversation SET updated_at = ? WHERE stream_key = ?",
    now,
    streamKey,
  );
}
