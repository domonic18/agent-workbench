/**
 * CWIP → AG-UI 1.0 映射（arch/08 §4.2）。
 *
 * 纯函数：入参是映射状态 + 一个 CWIP 入站事件，出参是新状态 + 事件列表。
 * 不碰数据库、不碰时钟、不发网络——落库与轮次收尾由总线（service.ts）负责。
 * 状态本身与状态变换在 map-state.ts。
 *
 * 纪律「只认实际信号源」：映射表里有的行，wire 上真有那个信号；
 * 没有信号源的（如区分工具行 / 思考行）不写进映射。
 */
import { EventType, type Event as AgUiEvent, type Interrupt } from "@ag-ui/core";
import type { CwipEvent } from "../cwip/events.js";
import {
  activityMessageId,
  closeMessage,
  closeOpenMessages,
  openMessage,
  replaceMessageContent,
  toAguiMessages,
  type MapContext,
  type MapResult,
  type MapState,
} from "./map-state.js";

/**
 * 映射一个 CWIP 入站事件。
 *
 * rawEvent 逐字挂在**该帧的第一个事件**上：rawEvent 的用途是后补解析与复盘
 * （arch/08 §4.5 ③），一份原帧存一次即可，逐事件复制会把正文体积翻数倍。
 */
export function mapCwipEvent(
  state: MapState,
  event: CwipEvent,
  ctx: MapContext,
): MapResult {
  const result = mapCwipEventInner(state, event, ctx);
  if (result.terminal === undefined) {
    return result;
  }
  // 收尾前把还开着的文本消息收掉：AG-UI 不允许消息开着就 RUN_FINISHED
  const closed = closeOpenMessages(result.state);
  return {
    state: closed.state,
    events: [...closed.events, ...result.events],
    terminal: result.terminal,
  };
}

function mapCwipEventInner(
  state: MapState,
  event: CwipEvent,
  ctx: MapContext,
): MapResult {
  switch (event.kind) {
    case "reply":
      return mapReply(state, event);
    case "preview_started":
      return mapPreviewStarted(state, event);
    case "preview_updated":
      return mapPreviewUpdated(state, event);
    case "message_deleted":
      return mapMessageDeleted(state, event);
    case "buttons":
      return mapButtons(state, event, ctx);
    case "typing":
      return mapTyping(state, event, ctx);
    case "attachment":
      return mapAttachment(state, event, ctx);
    default:
      // registered / disconnected / capabilities_changed 是控制帧，不进事件流
      return { state, events: [] };
  }
}

function mapReply(state: MapState, event: Extract<CwipEvent, { kind: "reply" }>): MapResult {
  const messageId = `msg_${state.nextMessageId}`;
  const events: AgUiEvent[] = [
    { type: EventType.TEXT_MESSAGE_START, messageId, role: "assistant", rawEvent: event.raw },
    { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta: event.content },
    { type: EventType.TEXT_MESSAGE_END, messageId },
  ];
  return {
    state: {
      ...state,
      nextMessageId: state.nextMessageId + 1,
      contents: { ...state.contents, [messageId]: event.content },
      messages: [...state.messages, { id: messageId, role: "assistant", content: event.content }],
    },
    events,
  };
}

function mapPreviewStarted(
  state: MapState,
  event: Extract<CwipEvent, { kind: "preview_started" }>,
): MapResult {
  const messageId = `msg_${state.nextMessageId}`;
  const events: AgUiEvent[] = [
    { type: EventType.TEXT_MESSAGE_START, messageId, role: "assistant", rawEvent: event.raw },
    { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta: event.content },
  ];
  const nextState: MapState = {
    ...state,
    nextMessageId: state.nextMessageId + 1,
    contents: { ...state.contents, [messageId]: event.content },
    messages: [...state.messages, { id: messageId, role: "assistant", content: event.content }],
    previews: {
      ...state.previews,
      [event.previewHandle]: {
        messageId,
        ...(event.replyCtx === undefined ? {} : { replyCtx: event.replyCtx }),
      },
    },
  };
  return { state: openMessage(nextState, messageId), events };
}

/**
 * 预览原地刷新：上游每次给全量正文。
 * 是前缀延伸就只发增量；不是（上游重写或截断）就收尾旧消息另起一条。
 */
function mapPreviewUpdated(
  state: MapState,
  event: Extract<CwipEvent, { kind: "preview_updated" }>,
): MapResult {
  const preview = state.previews[event.previewHandle];
  if (preview === undefined) {
    // 没有对应的 preview_start（未声明 preview 能力或上游跳过起始帧）：按新消息处理
    return mapPreviewStarted(state, {
      kind: "preview_started",
      agentId: event.agentId,
      sessionKey: event.sessionKey,
      refId: event.previewHandle,
      content: event.content,
      previewHandle: event.previewHandle,
      raw: event.raw,
    });
  }
  const messageId = preview.messageId;
  const previous = state.contents[messageId] ?? "";
  if (event.content.startsWith(previous)) {
    const delta = event.content.slice(previous.length);
    if (delta === "") {
      return { state, events: [] };
    }
    return {
      state: {
        ...state,
        contents: { ...state.contents, [messageId]: event.content },
        messages: replaceMessageContent(state.messages, messageId, event.content),
      },
      events: [{ type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta }],
    };
  }
  const nextMessageId = `msg_${state.nextMessageId}`;
  const events: AgUiEvent[] = [
    { type: EventType.TEXT_MESSAGE_END, messageId },
    { type: EventType.TEXT_MESSAGE_START, messageId: nextMessageId, role: "assistant" },
    { type: EventType.TEXT_MESSAGE_CONTENT, messageId: nextMessageId, delta: event.content },
  ];
  const rewritten: MapState = {
    ...state,
    nextMessageId: state.nextMessageId + 1,
    contents: { ...state.contents, [messageId]: previous, [nextMessageId]: event.content },
    messages: [
      ...state.messages.filter((message) => message.id !== messageId),
      { id: nextMessageId, role: "assistant", content: event.content },
    ],
    previews: { ...state.previews, [event.previewHandle]: { messageId: nextMessageId } },
  };
  return {
    state: openMessage(closeMessage(rewritten, messageId), nextMessageId),
    events,
  };
}

/** 撤消息：整表回写快照（上游撤预览后重发最终答复，撤掉预览才不重复） */
function mapMessageDeleted(
  state: MapState,
  event: Extract<CwipEvent, { kind: "message_deleted" }>,
): MapResult {
  const preview = state.previews[event.previewHandle];
  const messageId = preview?.messageId;
  const messages =
    messageId === undefined
      ? state.messages
      : state.messages.filter((message) => message.id !== messageId);
  const contents = { ...state.contents };
  if (messageId !== undefined) {
    delete contents[messageId];
  }
  const previews = { ...state.previews };
  delete previews[event.previewHandle];
  const snapshot: AgUiEvent = {
    type: EventType.MESSAGES_SNAPSHOT,
    messages: toAguiMessages(messages),
    rawEvent: event.raw,
  };
  if (messageId === undefined) {
    return { state: { ...state, messages, contents, previews }, events: [snapshot] };
  }
  // 撤掉的消息若还开着，先收尾再回写快照（消息开着时快照/收尾都会被 AG-UI 判非法）
  const wasOpen = state.openMessages.includes(messageId);
  const closing: AgUiEvent[] = wasOpen
    ? [{ type: EventType.TEXT_MESSAGE_END, messageId }]
    : [];
  return {
    state: {
      ...state,
      messages,
      contents,
      previews,
      openMessages: closeMessage(state, messageId).openMessages,
    },
    events: [...closing, snapshot],
  };
}

/**
 * 按钮帧：`Data` 带 `perm:` 前缀是权限待批，本轮以 interrupt 收尾；
 * 其余（上游的提问 / 通用按钮）当一条活动快照。
 *
 * 不落工具调用：上游给不出工具结果，开了不收会让 AG-UI 判「tool calls are still active」。
 */
function mapButtons(
  state: MapState,
  event: Extract<CwipEvent, { kind: "buttons" }>,
  ctx: MapContext,
): MapResult {
  if (event.request !== undefined) {
    const interrupts: Interrupt[] = [
      {
        id: `${ctx.runId}:${event.request.id}`,
        reason: "permission_request",
        message: event.request.message,
      },
    ];
    return { state, events: [], terminal: { outcome: "interrupt", interrupts } };
  }
  const events: AgUiEvent[] = [
    {
      type: EventType.ACTIVITY_SNAPSHOT,
      messageId: activityMessageId(ctx),
      activityType: "buttons",
      content: { content: event.content, rows: event.rows },
      rawEvent: event.raw,
    },
  ];
  return { state, events };
}

/** 输入态：活动快照覆盖上一次；typing_stop 是本轮的收尾信号 */
function mapTyping(
  state: MapState,
  event: Extract<CwipEvent, { kind: "typing" }>,
  ctx: MapContext,
): MapResult {
  const events: AgUiEvent[] = [
    {
      type: EventType.ACTIVITY_SNAPSHOT,
      messageId: activityMessageId(ctx),
      activityType: "typing",
      content: { active: event.active },
      replace: true,
      rawEvent: event.raw,
    },
  ];
  return event.active
    ? { state, events }
    : { state, events, terminal: { outcome: "success" } };
}

/** 附件：正文走活动内容，原始字节同时留在 rawEvent 里 */
function mapAttachment(
  state: MapState,
  event: Extract<CwipEvent, { kind: "attachment" }>,
  ctx: MapContext,
): MapResult {
  const events: AgUiEvent[] = [
    {
      type: EventType.ACTIVITY_SNAPSHOT,
      messageId: activityMessageId(ctx),
      activityType: "attachment",
      content: {
        kind: event.attachmentKind,
        ...(event.mimeType === undefined ? {} : { mimeType: event.mimeType }),
        ...(event.fileName === undefined ? {} : { fileName: event.fileName }),
        data: event.data,
      },
      rawEvent: event.raw,
    },
  ];
  return { state, events };
}
