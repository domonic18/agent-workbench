/**
 * 飞书投递身份池（arch/08 §5.1）。
 *
 * 一条播报由**谁**发出去，决定用户看到的是控制台在说话还是 Agent 在说话：
 * - 不带 `agentId` 的载荷用控制台自己的应用（协作群播报、审批卡片）
 * - 带 `agentId` 的载荷用**该 Agent 自己的飞书应用**（托管形态的会话回复）
 *
 * 凭据热读（`system_config` 直读不缓存）；客户端按 Agent 缓存，凭据轮换后
 * 缓存与库里的凭据对不上就重建——用旧 secret 建的应用客户端会一直 401。
 */
import * as Lark from "@larksuiteoapi/node-sdk";
import type { Db } from "../../store/database.js";
import {
  listAgentFeishuCredentialAgentIds,
  readAgentFeishuCredential,
} from "../../store/repositories/agent-feishu-credential.js";
import type { FeishuIdentityResolver } from "./card.js";

export interface FeishuClientPoolOptions {
  db: Db;
  /** 控制台自己的飞书应用;没有则 undefined(此时只能以 Agent 的身份投递) */
  consoleApp: { appId: string; appSecret: string } | undefined;
}

interface CachedClient {
  appId: string;
  appSecret: string;
  client: Lark.Client;
}

export function createFeishuClientPool(options: FeishuClientPoolOptions): FeishuIdentityResolver {
  const { db } = options;
  const consoleClient =
    options.consoleApp === undefined
      ? undefined
      : new Lark.Client({ appId: options.consoleApp.appId, appSecret: options.consoleApp.appSecret });
  const agentClients = new Map<string, CachedClient>();

  async function agentClient(agentId: string): Promise<Lark.Client | undefined> {
    const credential = await readAgentFeishuCredential(db, agentId);
    if (credential === undefined) {
      return undefined;
    }
    const cached = agentClients.get(agentId);
    if (
      cached !== undefined &&
      cached.appId === credential.appId &&
      cached.appSecret === credential.appSecret
    ) {
      return cached.client;
    }
    const client = new Lark.Client({
      appId: credential.appId,
      appSecret: credential.appSecret,
    });
    agentClients.set(agentId, {
      appId: credential.appId,
      appSecret: credential.appSecret,
      client,
    });
    return client;
  }

  return {
    async resolve(agentId) {
      if (agentId === undefined) {
        return consoleClient;
      }
      return await agentClient(agentId);
    },
    async any() {
      if (consoleClient !== undefined) {
        return true;
      }
      const agentIds = await listAgentFeishuCredentialAgentIds(db);
      for (const agentId of agentIds) {
        if ((await readAgentFeishuCredential(db, agentId)) !== undefined) {
          return true;
        }
      }
      return false;
    },
  };
}
