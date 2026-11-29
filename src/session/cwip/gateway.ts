/**
 * CWIP 网关：控制台侧的 cc-connect `cloud_web` 对端。
 *
 * 职责：WS 升级与鉴权、注册握手、连接状态。帧分发在 dispatch.ts，
 * 连接表与出站注入在 connection.ts，协议帧在 protocol.ts / codec.ts。
 *
 * 三条实现约束（arch/08 §3.1 / §3.3 / §3.5）：
 * ① `register_ack` 必须是连接后的第一条回帧，否则上游 90s 读超时判连通性失败；
 * ② 能力集必须显式列出（空数组在上游语义里等于「全都要」）；
 * ③ `preview_ack` 必须在 10s 内回，否则上游降级为普通回复。
 */
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { decodeInboundFrame } from "./codec.js";
import { CwipConnectionRegistry, type CwipIdentity } from "./connection.js";
import { dispatchFrame, handleRegister, type CwipDispatchContext, type CwipLogger } from "./dispatch.js";
import type { CwipEvent } from "./events.js";
import { CWIP_CAPABILITY_NAMES } from "./protocol.js";

export type { CwipIdentity };
export type { CwipLogger };

export interface CwipGatewayOptions {
  /** 令牌 → Agent 身份；未通过返回 undefined（网关回 401 且不升级） */
  authenticate: (token: string) => Promise<CwipIdentity | undefined>;
  /** 网关声明的能力集；缺省用 arch/08 §3.3 的必须声明集 */
  capabilities?: readonly string[];
  /** 入站事件出口；事件总线在 M3.13-3 接入 */
  onEvent?: (event: CwipEvent) => void;
  /** register_ack.server 的标识 */
  server?: { name: string; version: string; protocol_version?: number };
  log?: CwipLogger;
}

export interface CwipGateway {
  /** 处理 HTTP Upgrade；未通过鉴权回 401 且不升级 */
  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void>;
  isConnected(agentId: string): boolean;
  /** 把人的输入注入 Agent；返回 false 表示该 Agent 当前没有连入 */
  injectMessage(input: {
    agentId: string;
    sessionKey: string;
    content: string;
    chatId?: string;
    userId?: string;
    userName?: string;
    replyCtx?: string;
    msgId?: string;
  }): boolean;
  /** 审批 / 命令回注 */
  sendCardAction(input: {
    agentId: string;
    sessionKey: string;
    action: string;
    replyCtx?: string;
  }): boolean;
  recallMessage(input: { agentId: string; sessionKey: string; msgId: string }): boolean;
  sendPing(agentId: string): boolean;
  close(): void;
}

const NOOP_LOG: CwipLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/** 单帧上限：附件是 base64，留够余量又不让脏帧撑爆内存 */
const MAX_FRAME_BYTES = 8 * 1024 * 1024;

/** 令牌可来自查询参数 `?token=` 或 `Authorization: Bearer`（arch/08 §3.1） */
export function extractToken(request: IncomingMessage): string | undefined {
  const url = request.url ?? "";
  const queryIndex = url.indexOf("?");
  if (queryIndex >= 0) {
    const token = new URLSearchParams(url.slice(queryIndex + 1)).get("token");
    if (token !== null && token !== "") {
      return token;
    }
  }
  const header = request.headers.authorization;
  if (typeof header === "string") {
    const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
    if (match !== null) {
      return match[1];
    }
  }
  return undefined;
}

function rejectUpgrade(socket: Duplex, status: number, reason: string): void {
  socket.write(
    `HTTP/1.1 ${status} ${reason}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`,
  );
  socket.destroy();
}

export function createCwipGateway(options: CwipGatewayOptions): CwipGateway {
  const log = options.log ?? NOOP_LOG;
  const declared = options.capabilities ?? CWIP_CAPABILITY_NAMES;
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });
  const registry = new CwipConnectionRegistry();
  const context: CwipDispatchContext = {
    registry,
    log,
    emit: (event) => options.onEvent?.(event),
    declared,
    server: {
      name: options.server?.name ?? "agent-workbench",
      version: options.server?.version ?? "0.1.0",
      protocol_version: options.server?.protocol_version ?? 1,
    },
  };

  function onConnection(socket: WebSocket, identity: CwipIdentity): void {
    const connection = registry.attach(identity.agentId, socket, identity);
    connection.capabilities = new Set(declared);

    socket.on("message", (data) => {
      const decoded = decodeInboundFrame(data.toString());
      if (!decoded.ok) {
        log.warn({ agentId: identity.agentId, reason: decoded.reason }, "CWIP 收到非法帧");
        return;
      }
      const frame = decoded.frame;
      if (!connection.registered) {
        if (frame.type !== "register") {
          log.warn(
            { agentId: identity.agentId, type: frame.type },
            "CWIP 未注册即收到业务帧",
          );
          return;
        }
        handleRegister(connection, frame, context);
        return;
      }
      dispatchFrame(connection, frame, context);
    });
    socket.on("close", (code) => {
      if (registry.drop(identity.agentId, connection)) {
        context.emit({ kind: "disconnected", agentId: identity.agentId, reason: `close:${code}` });
      }
    });
    socket.on("error", (error) => {
      log.error({ err: error, agentId: identity.agentId }, "CWIP 连接出错");
    });
  }

  return {
    async handleUpgrade(request, socket, head) {
      const token = extractToken(request);
      if (token === undefined) {
        rejectUpgrade(socket, 401, "Unauthorized");
        return;
      }
      let identity: CwipIdentity | undefined;
      try {
        identity = await options.authenticate(token);
      } catch (error) {
        log.error({ err: error }, "CWIP 鉴权异常");
        identity = undefined;
      }
      if (identity === undefined) {
        rejectUpgrade(socket, 401, "Unauthorized");
        return;
      }
      if (socket.destroyed) {
        // 鉴权期间客户端已断开,不能再升级
        return;
      }
      const authed = identity;
      wss.handleUpgrade(request, socket, head, (ws) => {
        onConnection(ws, authed);
      });
    },

    isConnected(agentId) {
      return registry.get(agentId) !== undefined;
    },

    injectMessage(input) {
      return registry.injectMessage(input);
    },

    sendCardAction(input) {
      return registry.sendCardAction(input);
    },

    recallMessage(input) {
      return registry.recallMessage(input);
    },

    sendPing(agentId) {
      return registry.sendPing(agentId);
    },

    close() {
      registry.closeAll();
      wss.close();
    },
  };
}
