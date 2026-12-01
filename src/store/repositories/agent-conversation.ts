import type { Db } from "../database.js";

/** Agent 的会话形态 */
export type ConversationMode = "classic" | "managed";

export interface AgentConversation {
  agentId: string;
  mode: ConversationMode;
  ccProject: string;
  /** cc-connect 里 cloud_web 平台实例的 name;会话键第一段必须与它一致 */
  ccPlatformName: string;
  /** 镜像形态：控制台旁路观察 cc-connect 的飞书会话，输入经 webhook 注入 */
  mirrorEnabled: boolean;
  enabledAt: number;
}

const COLUMNS = `
  agent_id AS "agentId", mode, cc_project AS "ccProject",
  cc_platform_name AS "ccPlatformName", mirror_enabled AS "mirrorEnabled",
  enabled_at AS "enabledAt"
`;

export async function findAgentConversation(
  db: Db,
  agentId: string,
): Promise<AgentConversation | undefined> {
  return (await db.get(
    `SELECT ${COLUMNS} FROM agent_conversation WHERE agent_id = ?`,
    agentId,
  )) as AgentConversation | undefined;
}

export async function listAgentConversations(db: Db): Promise<AgentConversation[]> {
  return (await db.all(
    `SELECT ${COLUMNS} FROM agent_conversation ORDER BY agent_id`,
  )) as AgentConversation[];
}

/** upsert 会话形态开关;enabledAt 只在切到托管时落时间,切回经典形态保留首次开启时间 */
export async function upsertAgentConversation(
  db: Db,
  input: {
    agentId: string;
    mode: ConversationMode;
    ccProject: string;
    ccPlatformName: string;
    mirrorEnabled?: boolean | undefined;
    enabledAt: number;
  },
): Promise<AgentConversation> {
  await db.run(
    `INSERT INTO agent_conversation
       (agent_id, mode, cc_project, cc_platform_name, mirror_enabled, enabled_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (agent_id) DO UPDATE SET
       mode = excluded.mode,
       cc_project = excluded.cc_project,
       cc_platform_name = excluded.cc_platform_name,
       mirror_enabled = excluded.mirror_enabled,
       enabled_at = CASE
         WHEN excluded.mode = 'managed' THEN excluded.enabled_at
         ELSE agent_conversation.enabled_at END`,
    input.agentId,
    input.mode,
    input.ccProject,
    input.ccPlatformName,
    input.mirrorEnabled ?? false,
    input.enabledAt,
  );
  const record = await findAgentConversation(db, input.agentId);
  if (record === undefined) {
    throw new Error("会话形态开关写入后读不到");
  }
  return record;
}
