/**
 * 托管 Agent 的飞书应用凭据（arch/08 §5.1）。
 *
 * 存 `system_config` 动态键：沿用 2026-11-26「运行时凭据入库」的裁决（库内明文、
 * API 对密钥只写不读、日志不记值、备份含凭据属已知取舍），不另建表——控制台自己的
 * app secret 与 Agent 的 app secret 同一套规则。
 *
 * 键名：`feishu.agent.<agentId>.app_id` / `feishu.agent.<agentId>.app_secret`。
 */
import type { Db } from "../database.js";
import {
  deleteSystemConfig,
  readSystemConfigKeys,
  writeSystemConfig,
} from "./system-config.js";

const PREFIX = "feishu.agent.";
const APP_ID_SUFFIX = ".app_id";
const APP_SECRET_SUFFIX = ".app_secret";

export interface AgentFeishuCredential {
  agentId: string;
  appId: string;
  appSecret: string;
}

/** 键名构造；凭据的键空间是动态的，不进 `SYSTEM_CONFIG_KEYS` 闭集 */
export function agentFeishuAppIdKey(agentId: string): string {
  return `${PREFIX}${agentId}${APP_ID_SUFFIX}`;
}

export function agentFeishuAppSecretKey(agentId: string): string {
  return `${PREFIX}${agentId}${APP_SECRET_SUFFIX}`;
}

/**
 * 读某 Agent 的凭据。只配一半（缺 appId 或 secret）算没配——
 * 半套凭据连不上长连接，与其连出一个半死不活的连接，不如当没配。
 */
export async function readAgentFeishuCredential(
  db: Db,
  agentId: string,
): Promise<AgentFeishuCredential | undefined> {
  const appIdKey = agentFeishuAppIdKey(agentId);
  const appSecretKey = agentFeishuAppSecretKey(agentId);
  const rows = await readSystemConfigKeys(db, [appIdKey, appSecretKey]);
  const appId = rows[appIdKey]?.trim();
  const appSecret = rows[appSecretKey]?.trim();
  if (appId === undefined || appId === "" || appSecret === undefined || appSecret === "") {
    return undefined;
  }
  return { agentId, appId, appSecret };
}

/** 写凭据；两行一次事务写入，不留「只写了一半」的中间态 */
export async function writeAgentFeishuCredential(
  db: Db,
  input: { agentId: string; appId: string; appSecret: string; now: number; updatedBy: string },
): Promise<void> {
  await writeSystemConfig(
    db,
    [
      { key: agentFeishuAppIdKey(input.agentId), value: input.appId },
      { key: agentFeishuAppSecretKey(input.agentId), value: input.appSecret },
    ],
    input.now,
    input.updatedBy,
  );
}

/** 删凭据；Agent 转回经典形态或不再托管时调用 */
export async function deleteAgentFeishuCredential(db: Db, agentId: string): Promise<void> {
  await deleteSystemConfig(db, [
    agentFeishuAppIdKey(agentId),
    agentFeishuAppSecretKey(agentId),
  ]);
}

/** 配过凭据的 Agent id 列表（只认 appId 行：secret 行可能先于 appId 写入） */
export async function listAgentFeishuCredentialAgentIds(db: Db): Promise<string[]> {
  const rows = (await db.all(
    `SELECT key FROM system_config WHERE key LIKE ?`,
    `${PREFIX}%${APP_ID_SUFFIX}`,
  )) as { key: string }[];
  return rows
    .map((row) => row.key.slice(PREFIX.length, row.key.length - APP_ID_SUFFIX.length))
    .filter((agentId) => agentId !== "");
}
