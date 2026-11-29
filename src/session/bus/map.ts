/**
 * CWIP → AG-UI 1.0 映射（arch/08 §4.2）。
 *
 * 纯函数：入参是映射状态 + 一个 CWIP 入站事件，出参是新状态 + 事件列表。
 * 不碰数据库、不碰时钟、不发网络——落库与轮次收尾由总线（service.ts）负责。
 *
 * 纪律「只认实际信号源」：映射表里有的行，wire 上真有那个信号；
 * 没有信号源的（如区分工具行 / 思考行）不写进映射。
 */
import {
  EventType,
  type Event as AgUiEvent,
  type Interrupt,
  type Message,
} from "@ag-ui/core";
import type { CwipEvent } from "../cwip/events.js";

/** 会话里的一条消息（AG-UI 视角的 user / assistant 文本） */
export interface BusMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
}

/** 一条会话流的映射状态 */
export interface MapState {
  /** 消息 id 计数；跨轮次累加 */
  nextMessageId: number;
  /** 消息 id → 当前正文（整段刷新的前缀差分基准） */
  contents: Record<string, string>;
  /** 会话消息列表（撤消息时整表回写） */
  messages: BusMessage[];
  /** preview_handle → 该预览对应的消息 id 与所属轮次关联键 */
  previews: Record<string, { messageId: string; replyCtx?: string }>;
}

export interface MapContext {
  /** 会话流键 = AG-UI 的 threadId */
  streamKey: string;
  /** 当前轮次 id（RUN_* 事件必带） */
  runId: string;
}

/** 本轮收尾信号：终态事件由总线按此落 */
export type Terminal =
  | { outcome: "success" }
  | { outcome: "interrupt"; interrupts: Interrupt[] };

export interface MapResult {
  state: MapState;
  events: AgUiEvent[];
  /** 该帧是否意味着本轮收尾 */
  terminal?: Terminal;
}

export function createMapState(): MapState {
  return { nextMessageId: 1, contents: {}, messages: [], previews: {} };
}

/** 活动（输入态 / 按钮 / 附件）挂在本轮的活动消息上 */
export function activityMessageId(ctx: MapContext): string {
  return `act_${ctx.runId}`;
}

/** 往消息列表里补一条用户消息（控制台注入时调用） */
export function appendUserMessage(
  state: MapState,
  content: string,
): { state: MapState; messageId: string } {
  const id = `msg_${state.nextMessageId}`;
  return {
    state: {
      ...state,
      nextMessageId: state.nextMessageId + 1,
      messages: [...state.messages, { id, role: "user", content }],
      contents: { ...state.contents, [id]: content },
    },
    messageId: id,
  };
}

function toAguiMessages(messages: BusMessage[]): Message[] {
  return messages.map((message) => ({
    id: message.id,
    role: message.role,
    content: message.content,
  }));
}

function replaceMessageContent(
  messages: BusMessage[],
  messageId: string,
  content: string,
): BusMessage[] {
  return messages.map((message) =>
    message.id === messageId ? { ...message, content } : message,
  );
}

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
  return {
    state: {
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
    },
    events,
  };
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
  return {
    state: {
      ...state,
      nextMessageId: state.nextMessageId + 1,
      contents: { ...state.contents, [messageId]: previous, [nextMessageId]: event.content },
      messages: [
        ...state.messages.filter((message) => message.id !== messageId),
        { id: nextMessageId, role: "assistant", content: event.content },
      ],
      previews: { ...state.previews, [event.previewHandle]: { messageId: nextMessageId } },
    },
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
  return {
    state: { ...state, messages, contents, previews },
    events: [
      {
        type: EventType.MESSAGES_SNAPSHOT,
        messages: toAguiMessages(messages),
        rawEvent: event.raw,
      },
    ],
  };
}

/**
 * 按钮帧：`Data` 带 `perm:` 前缀是权限待批，本轮以 interrupt 收尾；
 * 其余（上游的提问 / 通用按钮）当一条工具调用活动。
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
  const toolCallId = `tc_${ctx.runId}_${state.nextMessageId}`;
  const events: AgUiEvent[] = [
    {
      type: EventType.TOOL_CALL_START,
      toolCallId,
      toolCallName: "buttons",
      rawEvent: event.raw,
    },
    {
      type: EventType.ACTIVITY_SNAPSHOT,
      messageId: activityMessageId(ctx),
      activityType: "buttons",
      content: { content: event.content, rows: event.rows },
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
