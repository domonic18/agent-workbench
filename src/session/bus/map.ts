/**
 * CWIP → AG-UI 1.0 映射（arch/08 §4.2）。
 *
 * 纯函数：入参是映射状态 + 一个 CWIP 入站事件，出参是新状态 + 事件列表。
 * 不碰数据库、不碰时钟、不发网络——落库与轮次收尾由总线（service.ts）负责。
 * 状态本身与状态变换在 map-state.ts。
 *
 * 纪律「只认实际信号源」：映射表里有的行，wire 上真有那个信号；
 * 没有信号源的（如区分工具行 / 思考行）不写进映射。
 *
 * 两类内容分两条 AG-UI 通道（前端据此区分「过程行」与「正文」）：
 * - 上游预览（`preview_start` / `update_message`）→ **推理（reasoning）**：
 *   过程行，可折叠可展开，不与正文混作一条自然语言回复。
 * - 上游答复（`reply`）→ **文本（text）**：正文。
 */
import { EventType, type Event as AgUiEvent, type Interrupt } from "@ag-ui/core";
import type { CwipEvent } from "../cwip/events.js";
import type { CwipInboundFrame } from "../cwip/protocol.js";
import {
  activityMessageId,
  allocateMessageId,
  closeOpenReasoningMessages,
  closeReasoningMessage,
  openReasoningMessage,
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
  // 收尾前把还开着的推理段收掉：AG-UI 不允许推理段开着就 RUN_FINISHED
  const closed = closeOpenReasoningMessages(result.state);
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

/** 把原帧挂到该帧的第一个事件上 */
function withRawEvent(events: AgUiEvent[], raw: CwipInboundFrame): AgUiEvent[] {
  const [first, ...rest] = events;
  return first === undefined ? events : [{ ...first, rawEvent: raw }, ...rest];
}

function mapReply(state: MapState, event: Extract<CwipEvent, { kind: "reply" }>): MapResult {
  const { state: next, messageId } = allocateMessageId(state);
  const events: AgUiEvent[] = [
    { type: EventType.TEXT_MESSAGE_START, messageId, role: "assistant", rawEvent: event.raw },
    { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta: event.content },
    { type: EventType.TEXT_MESSAGE_END, messageId },
  ];
  return { state: next, events };
}

/**
 * 预览起始：开一段推理（过程行）。
 *
 * 上游的预览有两条来路——命令进度（`⏰ ⏳` 那一类）与答复的流式草稿。
 * wire 上没有区分标记，一律按过程行落；草稿被上游撤回时（`delete_message`）
 * 再把这段推理收掉。
 */
function mapPreviewStarted(
  state: MapState,
  event: Extract<CwipEvent, { kind: "preview_started" }>,
): MapResult {
  const { state: allocated, messageId } = allocateMessageId(state, "rsn");
  const events: AgUiEvent[] = [
    { type: EventType.REASONING_START, messageId },
    { type: EventType.REASONING_MESSAGE_START, messageId, role: "reasoning" },
    { type: EventType.REASONING_MESSAGE_CONTENT, messageId, delta: event.content },
  ];
  const nextState: MapState = {
    ...allocated,
    contents: { ...allocated.contents, [messageId]: event.content },
    previews: {
      ...allocated.previews,
      [event.previewHandle]: {
        messageId,
        ...(event.replyCtx === undefined ? {} : { replyCtx: event.replyCtx }),
      },
    },
  };
  return { state: openReasoningMessage(nextState, messageId), events: withRawEvent(events, event.raw) };
}

/**
 * 预览原地刷新：上游每次给全量正文。
 * 是前缀延伸就只发增量；不是（上游重写或截断）就收掉旧段另起一段。
 */
function mapPreviewUpdated(
  state: MapState,
  event: Extract<CwipEvent, { kind: "preview_updated" }>,
): MapResult {
  const preview = state.previews[event.previewHandle];
  if (preview === undefined) {
    // 没有对应的 preview_start（未声明 preview 能力或上游跳过起始帧）：按新预览处理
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
      },
      events: [{ type: EventType.REASONING_MESSAGE_CONTENT, messageId, delta }],
    };
  }
  const closed = closeReasoningMessage(state, messageId);
  const { state: allocated, messageId: nextMessageId } = allocateMessageId(closed.state, "rsn");
  const events: AgUiEvent[] = [
    ...closed.events,
    { type: EventType.REASONING_START, messageId: nextMessageId },
    { type: EventType.REASONING_MESSAGE_START, messageId: nextMessageId, role: "reasoning" },
    { type: EventType.REASONING_MESSAGE_CONTENT, messageId: nextMessageId, delta: event.content },
  ];
  const rewritten: MapState = {
    ...allocated,
    contents: { ...allocated.contents, [nextMessageId]: event.content },
    previews: { ...allocated.previews, [event.previewHandle]: { messageId: nextMessageId } },
  };
  return {
    state: openReasoningMessage(rewritten, nextMessageId),
    events,
  };
}

/**
 * 撤消息：上游收尾时撤掉答复的流式草稿。
 *
 * 撤的是「过程行」——AG-UI 的推理段不能单独撤回（推理段只能整段收尾），
 * 所以这里收掉推理段而不是回写快照：草稿的内容与随后的正文重复，
 * 过程行整体收起即可，正文不受影响。
 */
function mapMessageDeleted(
  state: MapState,
  event: Extract<CwipEvent, { kind: "message_deleted" }>,
): MapResult {
  const preview = state.previews[event.previewHandle];
  if (preview === undefined) {
    return { state, events: [] };
  }
  const closed = closeReasoningMessage(state, preview.messageId);
  return { state: closed.state, events: withRawEvent(closed.events, event.raw) };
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
