/**
 * CWIP 连接登记：一个 Agent 一条连接，其名下所有会话复用该连接（arch/08 §3.1）。
 *
 * 连接表与出站注入放这里，网关只管握手与帧分发。
 */
import { randomBytes } from "node:crypto";
import type { WebSocket } from "ws";
import {
  buildCardActionFrame,
  buildMessageFrame,
  buildMessageRecallFrame,
  buildPingFrame,
} from "./codec.js";
import type { CwipOutboundFrame } from "./protocol.js";

/** 通过鉴权的连接归属：令牌对应的 Agent 与它登记的项目 */
export interface CwipIdentity {
  /** 通过鉴权的 Agent 身份 */
  agentId: string;
  /** 该 Agent 绑定的 cc-connect 项目名；register 的 project 必须对上（null = 不校验） */
  project?: string | null;
}

export interface CwipConnection {
  socket: WebSocket;
  identity: CwipIdentity;
  /** 是否已完成注册握手（未注册时不接业务帧） */
  registered: boolean;
  /** 生效的能力集；上游可发 capabilities_changed 覆盖 */
  capabilities: Set<string>;
}

export class CwipConnectionRegistry {
  private readonly connections = new Map<string, CwipConnection>();
  private sequence = 0;

  /** 同一 Agent 重连时旧连接让位，免得两条连接抢同一个会话 */
  attach(agentId: string, socket: WebSocket, identity: CwipIdentity): CwipConnection {
    const previous = this.connections.get(agentId);
    if (previous !== undefined) {
      previous.socket.close(1000, "replaced");
      this.connections.delete(agentId);
    }
    const connection: CwipConnection = {
      socket,
      identity,
      registered: false,
      capabilities: new Set<string>(),
    };
    this.connections.set(agentId, connection);
    return connection;
  }

  get(agentId: string): CwipConnection | undefined {
    return this.connections.get(agentId);
  }

  /** 只有当前连接被移除才算断开（重连时旧连接的 close 事件不该误删新连接） */
  drop(agentId: string, connection: CwipConnection): boolean {
    if (this.connections.get(agentId) !== connection) {
      return false;
    }
    this.connections.delete(agentId);
    return true;
  }

  send(connection: CwipConnection, frame: CwipOutboundFrame): void {
    if (connection.socket.readyState === connection.socket.OPEN) {
      connection.socket.send(JSON.stringify(frame));
    }
  }

  /** 生成不重复的消息 id / 回复上下文 */
  nextId(prefix: string): string {
    this.sequence += 1;
    return `${prefix}-${this.sequence}-${randomBytes(4).toString("hex")}`;
  }

  injectMessage(input: {
    agentId: string;
    sessionKey: string;
    content: string;
    chatId?: string;
    userId?: string;
    userName?: string;
    replyCtx?: string;
    msgId?: string;
  }): boolean {
    const connection = this.get(input.agentId);
    if (connection === undefined) {
      return false;
    }
    // reply_ctx 必须每次注入都带:上游不附时拿 session_key 顶替,
    // 同一会话多次注入就分不出是哪一次,回注的 card_action 会找不到对应请求
    const replyCtx = input.replyCtx ?? this.nextId("rc");
    this.send(
      connection,
      buildMessageFrame({
        msgId: input.msgId ?? this.nextId("m"),
        sessionKey: input.sessionKey,
        chatId: input.chatId ?? input.sessionKey,
        userId: input.userId ?? "console",
        userName: input.userName ?? "控制台",
        content: input.content,
        replyCtx,
      }),
    );
    return true;
  }

  sendCardAction(input: {
    agentId: string;
    sessionKey: string;
    action: string;
    replyCtx?: string;
  }): boolean {
    const connection = this.get(input.agentId);
    if (connection === undefined) {
      return false;
    }
    this.send(
      connection,
      buildCardActionFrame({
        sessionKey: input.sessionKey,
        action: input.action,
        ...(input.replyCtx === undefined ? {} : { replyCtx: input.replyCtx }),
      }),
    );
    return true;
  }

  recallMessage(input: { agentId: string; sessionKey: string; msgId: string }): boolean {
    const connection = this.get(input.agentId);
    if (connection === undefined) {
      return false;
    }
    this.send(
      connection,
      buildMessageRecallFrame({ sessionKey: input.sessionKey, msgId: input.msgId }),
    );
    return true;
  }

  sendPing(agentId: string): boolean {
    const connection = this.get(agentId);
    if (connection === undefined) {
      return false;
    }
    this.send(connection, buildPingFrame(Date.now()));
    return true;
  }

  closeAll(): void {
    for (const connection of this.connections.values()) {
      connection.socket.close(1001, "shutting down");
    }
    this.connections.clear();
  }
}
