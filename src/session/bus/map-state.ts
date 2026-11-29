/**
 * 映射状态：一条会话流的 AG-UI 可归约状态（arch/08 §4.2）。
 *
 * 与事件映射（map.ts）分开：这里是**纯数据 + 纯变换**，
 * map.ts 才是「一个 CWIP 入站事件 → 新状态 + 事件列表」。
 */
import {
  EventType,
  type Event as AgUiEvent,
  type Interrupt,
  type Message,
} from "@ag-ui/core";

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
  /**
   * 已开未收的文本消息 id（AG-UI 要求消息先 END 才能收尾）：
   * 预览消息开了不关，直接 RUN_FINISHED 会被客户端判为「text messages are still active」。
   */
  openMessages: string[];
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
  return { nextMessageId: 1, contents: {}, messages: [], previews: {}, openMessages: [] };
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

export function toAguiMessages(messages: readonly BusMessage[]): Message[] {
  return messages.map((message) => ({
    id: message.id,
    role: message.role,
    content: message.content,
  }));
}

export function replaceMessageContent(
  messages: readonly BusMessage[],
  messageId: string,
  content: string,
): BusMessage[] {
  return messages.map((message) =>
    message.id === messageId ? { ...message, content } : message,
  );
}

/** 记一条开着的文本消息 */
export function openMessage(state: MapState, messageId: string): MapState {
  return { ...state, openMessages: [...state.openMessages, messageId] };
}

/** 收掉一条开着的文本消息（不在开着列表里就不动） */
export function closeMessage(state: MapState, messageId: string): MapState {
  return {
    ...state,
    openMessages: state.openMessages.filter((id) => id !== messageId),
  };
}

/**
 * 收掉所有还开着的文本消息。
 * AG-UI 不允许消息开着就 RUN_FINISHED，收轮前必须先收干净。
 */
export function closeOpenMessages(state: MapState): { state: MapState; events: AgUiEvent[] } {
  if (state.openMessages.length === 0) {
    return { state, events: [] };
  }
  return {
    state: { ...state, openMessages: [] },
    events: state.openMessages.map((messageId) => ({
      type: EventType.TEXT_MESSAGE_END,
      messageId,
    })),
  };
}
