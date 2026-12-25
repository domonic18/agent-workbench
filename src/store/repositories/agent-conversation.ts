import type { ConversationMode } from "../../shared/constants.js";
import type { HostedBackend } from "../../shared/hosted-backends.js";
import type { Db } from "../database.js";

export interface AgentConversation {
  agentId: string;
  mode: ConversationMode;
  ccProject: string;
  /** cc-connect 里 cloud_web 平台实例的 name;会话键第一段必须与它一致 */
  ccPlatformName: string;
  /** 镜像形态：控制台旁路观察 cc-connect 的飞书会话，输入经 webhook 注入 */
  mirrorEnabled: boolean;
  /** 宿主形态（hosted）：由 aw-node 起该后端 CLI 进程 */
  backend: HostedBackend;
  /** 后端原生会话 id（resume 按它续接），空串表示尚未建立 */
  backendSessionId: string;
  enabledAt: number;
}

const COLUMNS = `
  agent_id AS "agentId", mode, cc_project AS "ccProject",
  cc_platform_name AS "ccPlatformName", mirror_enabled AS "mirrorEnabled",
  backend, backend_session_id AS "backendSessionId",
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

/** upsert 会话形态开关;enabledAt 只在切到托管/宿主时落时间,其余形态保留首次开启时间 */
export async function upsertAgentConversation(
  db: Db,
  input: {
    agentId: string;
    mode: ConversationMode;
    ccProject: string;
    ccPlatformName: string;
    mirrorEnabled?: boolean | undefined;
    backend?: HostedBackend | undefined;
    backendSessionId?: string | undefined;
    enabledAt: number;
  },
): Promise<AgentConversation> {
  await db.run(
    `INSERT INTO agent_conversation
       (agent_id, mode, cc_project, cc_platform_name, mirror_enabled,
        backend, backend_session_id, enabled_at)
     VALUES (?, ?, ?, ?, ?, COALESCE(?, 'claude'), COALESCE(?, ''), ?)
     ON CONFLICT (agent_id) DO UPDATE SET
       mode = excluded.mode,
       cc_project = excluded.cc_project,
       cc_platform_name = excluded.cc_platform_name,
       mirror_enabled = excluded.mirror_enabled,
       backend = COALESCE(?, agent_conversation.backend),
       backend_session_id = COALESCE(?, agent_conversation.backend_session_id),
       enabled_at = CASE
         WHEN excluded.mode IN ('managed', 'hosted') THEN excluded.enabled_at
         ELSE agent_conversation.enabled_at END`,
    input.agentId,
    input.mode,
    input.ccProject,
    input.ccPlatformName,
    input.mirrorEnabled ?? false,
    input.backend ?? null,
    input.backendSessionId ?? null,
    input.enabledAt,
    input.backend ?? null,
    input.backendSessionId ?? null,
  );
  const record = await findAgentConversation(db, input.agentId);
  if (record === undefined) {
    throw new Error("会话形态开关写入后读不到");
  }
  return record;
}

/** 回填后端原生会话 id（aw-node 上报 status 时落账） */
export async function updateAgentBackendSessionId(
  db: Db,
  agentId: string,
  backendSessionId: string,
): Promise<void> {
  await db.run(
    `UPDATE agent_conversation SET backend_session_id = ?
     WHERE agent_id = ? AND mode = 'hosted'`,
    backendSessionId,
    agentId,
  );
}
