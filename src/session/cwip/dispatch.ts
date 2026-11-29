/**
 * CWIP 入站帧分发：帧 → 中立事件 + 必要的出站应答。
 *
 * 与握手、连接状态无关，故与 gateway.ts 分开：网关管「连接能不能来」，
 * 这里管「来的帧怎么落地」。
 */
import { buildPreviewAckFrame, buildRegisterAck, readPermissionRequest } from "./codec.js";
import type { CwipConnectionRegistry, CwipConnection } from "./connection.js";
import type { CwipEvent } from "./events.js";
import type { CwipInboundFrame } from "./protocol.js";

export interface CwipLogger {
  info(payload: unknown, message?: string): void;
  warn(payload: unknown, message?: string): void;
  error(payload: unknown, message?: string): void;
}

export interface CwipDispatchContext {
  registry: CwipConnectionRegistry;
  log: CwipLogger;
  emit: (event: CwipEvent) => void;
  /** 网关声明的能力集 */
  declared: readonly string[];
  /** register_ack.server 的标识 */
  server: { name: string; version: string; protocol_version: number };
}

/**
 * 注册握手：校验 register 的 project 与令牌绑定是否一致，然后回 register_ack。
 * 返回 false 表示握手被拒（已回失败帧并要求断开）。
 */
export function handleRegister(
  connection: CwipConnection,
  frame: Extract<CwipInboundFrame, { type: "register" }>,
  ctx: CwipDispatchContext,
): boolean {
  const bound = connection.identity.project;
  if (bound !== undefined && bound !== null && bound !== frame.project) {
    ctx.registry.send(
      connection,
      buildRegisterAck({
        capabilities: [],
        server: ctx.server,
        error: "项目与令牌绑定不符",
      }),
    );
    connection.socket.close(1008, "project mismatch");
    ctx.log.warn(
      { agentId: connection.identity.agentId, project: frame.project },
      "CWIP 注册项目与令牌绑定不符",
    );
    return false;
  }
  // 必须先回 register_ack：它得是这条连接上的第一条回帧
  ctx.registry.send(connection, buildRegisterAck({ capabilities: ctx.declared, server: ctx.server }));
  connection.registered = true;
  ctx.emit({
    kind: "registered",
    agentId: connection.identity.agentId,
    project: frame.project,
    platform: frame.platform,
    capabilities: ctx.declared,
    raw: frame,
  });
  return true;
}

function handlePreviewStart(
  connection: CwipConnection,
  frame: Extract<CwipInboundFrame, { type: "preview_start" }>,
  ctx: CwipDispatchContext,
): void {
  if (!connection.capabilities.has("preview")) {
    ctx.log.warn({ agentId: connection.identity.agentId }, "未声明 preview,忽略预览起始帧");
    return;
  }
  const previewHandle = ctx.registry.nextId("ph");
  ctx.registry.send(connection, buildPreviewAckFrame({ refId: frame.ref_id, previewHandle }));
  ctx.emit({
    kind: "preview_started",
    agentId: connection.identity.agentId,
    sessionKey: frame.session_key,
    refId: frame.ref_id,
    ...(frame.reply_ctx === undefined ? {} : { replyCtx: frame.reply_ctx }),
    content: frame.content,
    previewHandle,
    raw: frame,
  });
}

function handleButtons(
  connection: CwipConnection,
  frame: Extract<CwipInboundFrame, { type: "buttons" }>,
  ctx: CwipDispatchContext,
): void {
  // 帧没有类型标记,只能靠 perm: 前缀判定;少声明 buttons 时上游本就发不出待批
  if (!connection.capabilities.has("buttons")) {
    ctx.log.warn({ agentId: connection.identity.agentId }, "未声明 buttons,忽略待批帧");
    return;
  }
  const request = readPermissionRequest(frame);
  ctx.emit({
    kind: "buttons",
    agentId: connection.identity.agentId,
    sessionKey: frame.session_key,
    ...(frame.reply_ctx === undefined ? {} : { replyCtx: frame.reply_ctx }),
    content: frame.content,
    rows: frame.buttons,
    ...(request === undefined ? {} : { request }),
    raw: frame,
  });
}

/** 已注册的连接上收到业务帧 */
export function dispatchFrame(
  connection: CwipConnection,
  frame: CwipInboundFrame,
  ctx: CwipDispatchContext,
): void {
  switch (frame.type) {
    case "reply":
      ctx.emit({
        kind: "reply",
        agentId: connection.identity.agentId,
        sessionKey: frame.session_key,
        ...(frame.reply_ctx === undefined ? {} : { replyCtx: frame.reply_ctx }),
        content: frame.content,
        raw: frame,
      });
      return;
    case "preview_start":
      handlePreviewStart(connection, frame, ctx);
      return;
    case "update_message":
      ctx.emit({
        kind: "preview_updated",
        agentId: connection.identity.agentId,
        sessionKey: frame.session_key,
        previewHandle: frame.preview_handle,
        content: frame.content,
        raw: frame,
      });
      return;
    case "buttons":
      handleButtons(connection, frame, ctx);
      return;
    case "typing_start":
    case "typing_stop":
      ctx.emit({
        kind: "typing",
        agentId: connection.identity.agentId,
        sessionKey: frame.session_key,
        ...(frame.reply_ctx === undefined ? {} : { replyCtx: frame.reply_ctx }),
        active: frame.type === "typing_start",
        raw: frame,
      });
      return;
    case "delete_message":
      ctx.emit({
        kind: "message_deleted",
        agentId: connection.identity.agentId,
        sessionKey: frame.session_key,
        previewHandle: frame.preview_handle,
        raw: frame,
      });
      return;
    case "capabilities_changed":
      connection.capabilities = new Set(frame.capabilities);
      ctx.emit({
        kind: "capabilities_changed",
        agentId: connection.identity.agentId,
        capabilities: frame.capabilities,
        raw: frame,
      });
      return;
    case "image":
    case "file":
    case "audio":
      ctx.emit({
        kind: "attachment",
        agentId: connection.identity.agentId,
        sessionKey: frame.session_key,
        ...(frame.reply_ctx === undefined ? {} : { replyCtx: frame.reply_ctx }),
        attachmentKind: frame.type,
        data: frame.data,
        ...(frame.mime_type === undefined ? {} : { mimeType: frame.mime_type }),
        ...(frame.file_name === undefined ? {} : { fileName: frame.file_name }),
        raw: frame,
      });
      return;
    case "card":
    case "pong":
    case "register":
      return;
    default:
      return;
  }
}
