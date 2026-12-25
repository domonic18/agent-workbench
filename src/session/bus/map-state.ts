/**
 * 映射状态：一条会话流的 AG-UI 可归约状态（arch/08 §4.2）。
 *
 * 与事件映射（map.ts）分开：这里是**纯数据 + 纯变换**，
 * map.ts 才是「一个 CWIP 入站事件 → 新状态 + 事件列表」。
 */
import { EventType, type Event as AgUiEvent, type Interrupt } from "@ag-ui/core";

/** 一条会话流的映射状态 */
export interface MapState {
  /** 消息 id 计数；跨轮次累加 */
  nextMessageId: number;
  /** 消息 id → 当前正文（整段刷新的前缀差分基准） */
  contents: Record<string, string>;
  /** preview_handle → 该预览对应的思考消息 id 与所属轮次关联键 */
  previews: Record<string, { messageId: string; replyCtx?: string }>;
  /**
   * 已开未收的思考消息 id（过程行）。
   * AG-UI 不允许推理段开着就 RUN_FINISHED——「reasoning spans are still active」。
   */
  openReasoning: string[];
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
  | { outcome: "cancelled" }
  | { outcome: "interrupt"; interrupts: Interrupt[] };

export interface MapResult {
  state: MapState;
  events: AgUiEvent[];
  /** 该帧是否意味着本轮收尾 */
  terminal?: Terminal;
}

export function createMapState(): MapState {
  return { nextMessageId: 1, contents: {}, previews: {}, openReasoning: [] };
}

/** 活动（输入态 / 按钮 / 附件）挂在本轮的活动消息上 */
export function activityMessageId(ctx: MapContext): string {
  return `act_${ctx.runId}`;
}

/**
 * 分配一个消息 id。
 *
 * 正文与用户消息共用 `msg_` 前缀，思考（过程行）用 `rsn_`；
 * 计数共用一个，保证同一条流里 id 不撞。
 */
export function allocateMessageId(
  state: MapState,
  prefix: "msg" | "rsn" | "tool" = "msg",
): { state: MapState; messageId: string } {
  return {
    state: { ...state, nextMessageId: state.nextMessageId + 1 },
    messageId: `${prefix}_${state.nextMessageId}`,
  };
}

/** 记一条开着的思考消息（过程行） */
export function openReasoningMessage(state: MapState, messageId: string): MapState {
  return { ...state, openReasoning: [...state.openReasoning, messageId] };
}

/**
 * 收掉一条开着的思考消息：先收消息、再收推理段（AG-UI 的顺序要求）。
 *
 * 顺带注销它的预览句柄与差分基准——预览已经收尾，后续不会再有增量。
 */
export function closeReasoningMessage(
  state: MapState,
  messageId: string,
): { state: MapState; events: AgUiEvent[] } {
  if (!state.openReasoning.includes(messageId)) {
    return { state, events: [] };
  }
  const contents = { ...state.contents };
  delete contents[messageId];
  const previews = Object.fromEntries(
    Object.entries(state.previews).filter(([, preview]) => preview.messageId !== messageId),
  );
  return {
    state: {
      ...state,
      openReasoning: state.openReasoning.filter((id) => id !== messageId),
      contents,
      previews,
    },
    events: [
      { type: EventType.REASONING_MESSAGE_END, messageId },
      { type: EventType.REASONING_END, messageId },
    ],
  };
}

/**
 * 收掉所有还开着的思考消息。
 * AG-UI 不允许推理段开着就 RUN_FINISHED，收轮前必须先收干净。
 */
export function closeOpenReasoningMessages(
  state: MapState,
): { state: MapState; events: AgUiEvent[] } {
  let current = state;
  const events: AgUiEvent[] = [];
  for (const messageId of [...state.openReasoning]) {
    const closed = closeReasoningMessage(current, messageId);
    current = closed.state;
    events.push(...closed.events);
  }
  return { state: current, events };
}
