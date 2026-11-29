/**
 * CWIP 网关的 HTTP 侧接线：把 `/bridge/cwip` 的 WS 升级请求交给网关。
 *
 * 协议与状态机在 `src/session/cwip/`；本文件只做「Fastify 的 http.Server ↔ 网关」这一层。
 */
import type { FastifyInstance } from "fastify";
import { verifySecret } from "../../domain/security/secrets.js";
import type { CwipEvent } from "../../session/cwip/events.js";
import { createCwipGateway, type CwipGateway, type CwipIdentity } from "../../session/cwip/gateway.js";
import type { Db } from "../../store/database.js";
import { findAgentById } from "../../store/repositories/agent.js";

/** 网关端点（arch/08 §3.1）：同端口、独立路径 */
export const CWIP_PATH = "/bridge/cwip";

declare module "fastify" {
  interface FastifyInstance {
    /** CWIP 网关；仅在注入 db 的应用里存在（事件总线下游在 M3.13-3 接入） */
    cwipGateway?: CwipGateway;
  }
}

export interface CwipRouteOptions {
  db: Db;
  /** 网关声明的能力集；缺省用 arch/08 §3.3 的必须声明集 */
  capabilities?: readonly string[];
  /** 入站事件出口 */
  onEvent?: (event: CwipEvent) => void;
}

/**
 * 令牌即 Agent 凭据（`<agent_id>.<secret>`）：与 `/mcp`、`/api/aw-node/*` 同一把密钥，
 * 库里只存哈希。校验通过即绑定到该 Agent，并以其登记的项目名约束 register 帧的 project。
 */
export async function authenticateCwipToken(
  db: Db,
  token: string,
): Promise<CwipIdentity | undefined> {
  const index = token.indexOf(".");
  if (index <= 0 || index === token.length - 1) {
    return undefined;
  }
  const agent = await findAgentById(db, token.slice(0, index));
  if (agent === undefined || agent.status !== "active" || agent.secretHash === null) {
    return undefined;
  }
  if (!(await verifySecret(token.slice(index + 1), agent.secretHash))) {
    return undefined;
  }
  return { agentId: agent.id, project: agent.project };
}

export function registerCwipGateway(app: FastifyInstance, options: CwipRouteOptions): CwipGateway {
  const gateway = createCwipGateway({
    authenticate: (token) => authenticateCwipToken(options.db, token),
    ...(options.capabilities === undefined ? {} : { capabilities: options.capabilities }),
    ...(options.onEvent === undefined ? {} : { onEvent: options.onEvent }),
    log: app.log,
  });

  const onUpgrade = (
    request: import("node:http").IncomingMessage,
    socket: import("node:stream").Duplex,
    head: Buffer,
  ): void => {
    const path = (request.url ?? "").split("?")[0];
    if (path !== CWIP_PATH) {
      // 不是网关路径的升级请求不归我们管,也不能吞掉
      socket.destroy();
      return;
    }
    void gateway.handleUpgrade(request, socket, head);
  };

  app.server.on("upgrade", onUpgrade);
  app.addHook("onClose", async () => {
    app.server.off("upgrade", onUpgrade);
    gateway.close();
  });
  app.decorate("cwipGateway", gateway);
  return gateway;
}
