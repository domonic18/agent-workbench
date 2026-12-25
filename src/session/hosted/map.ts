/**
 * 宿主形态（hosted）事件 → AG-UI 1.0 映射。
 *
 * aw-node 把后端 CLI 子进程的输出归一化成与 CLI 无关的 HostedEvent，
 * 控制台在这一层落成 AG-UI 帧：轮内正文 / 推理 / 工具调用可交错，
 * 切换通道先收掉开着的段；权限待批以 RUN_FINISHED 的 interrupt 结局收尾；
 * 收轮前把还开着的过程段与工具调用逐个收尾（AG-UI 不允许带着开着的东西结束）。
 *
 * 纯函数：入参是轮内状态 + 流级 id 计数 + 一个归一化事件，不出网不落库。
 * 落库与轮次收尾由总线（bus/service.ts）负责。
 */
import { EventType, type Event as AgUiEvent, type Interrupt } from "@ag-ui/core";
import { hostedInterruptId, type HostedEvent } from "../../shared/hosted-wire.js";
import {
  allocateMessageId,
  type MapContext,
  type MapState,
  type Terminal,
} from "../bus/map-state.js";

/** 一轮内还开着的段（正文消息 / 推理消息 / 工具调用） */
export interface HostedRunState {
  openText: string | null;
  openReasoning: string | null;
  openToolCalls: string[];
}

export function createHostedRunState(): HostedRunState {
  return { openText: null, openReasoning: null, openToolCalls: [] };
}

export interface HostedMapResult {
  state: HostedRunState;
  /** 分配过消息 id 后的流级映射状态（计数只增，跨轮跨形态不撞 id） */
  map: MapState;
  events: AgUiEvent[];
  terminal?: Terminal;
  /** 后端宣告的失败原因（turn_outcome=error）；由调用方记账，不进事件流 */
  error?: string;
}

export function mapHostedEvent(
  state: HostedRunState,
  map: MapState,
  event: HostedEvent,
  ctx: MapContext,
): HostedMapResult {
  switch (event.kind) {
    case "text_delta":
      return mapTextDelta(state, map, event.text);
    case "reasoning_delta":
      return mapReasoningDelta(state, map, event.text);
    case "tool_call_start":
      return mapToolCallStart(state, map, event.call_id, event.name);
    case "tool_call_args":
      return mapToolCallArgs(state, map, event.call_id, event.delta);
    case "tool_call_end":
      return mapToolCallEnd(state, map, event.call_id);
    case "tool_result":
      return mapToolResult(state, map, event.call_id, event.content);
    case "approval_request":
      return mapApprovalRequest(state, map, event, ctx);
    case "turn_outcome":
      return mapTurnOutcome(state, map, event.outcome, event.error);
  }
}

function closeText(state: HostedRunState, events: AgUiEvent[]): HostedRunState {
  if (state.openText === null) {
    return state;
  }
  events.push({ type: EventType.TEXT_MESSAGE_END, messageId: state.openText });
  return { ...state, openText: null };
}

function closeReasoning(state: HostedRunState, events: AgUiEvent[]): HostedRunState {
  if (state.openReasoning === null) {
    return state;
  }
  events.push({ type: EventType.REASONING_MESSAGE_END, messageId: state.openReasoning });
  events.push({ type: EventType.REASONING_END, messageId: state.openReasoning });
  return { ...state, openReasoning: null };
}

function closeToolCalls(state: HostedRunState, events: AgUiEvent[]): HostedRunState {
  if (state.openToolCalls.length === 0) {
    return state;
  }
  for (const toolCallId of state.openToolCalls) {
    events.push({ type: EventType.TOOL_CALL_END, toolCallId });
  }
  return { ...state, openToolCalls: [] };
}

function closeAll(state: HostedRunState, events: AgUiEvent[]): HostedRunState {
  const afterText = closeText(state, events);
  const afterReasoning = closeReasoning(afterText, events);
  return closeToolCalls(afterReasoning, events);
}

function mapTextDelta(state: HostedRunState, map: MapState, text: string): HostedMapResult {
  if (text === "") {
    return { state, map, events: [] };
  }
  const events: AgUiEvent[] = [];
  let next = closeReasoning(state, events);
  let nextMap = map;
  if (next.openText === null) {
    const allocated = allocateMessageId(nextMap, "msg");
    nextMap = allocated.state;
    next = { ...next, openText: allocated.messageId };
    events.push({
      type: EventType.TEXT_MESSAGE_START,
      messageId: allocated.messageId,
      role: "assistant",
    });
  }
  const messageId = next.openText;
  if (messageId === null) {
    return { state: next, map: nextMap, events };
  }
  events.push({ type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta: text });
  return { state: next, map: nextMap, events };
}

function mapReasoningDelta(state: HostedRunState, map: MapState, text: string): HostedMapResult {
  if (text === "") {
    return { state, map, events: [] };
  }
  const events: AgUiEvent[] = [];
  let next = closeText(state, events);
  let nextMap = map;
  if (next.openReasoning === null) {
    const allocated = allocateMessageId(nextMap, "rsn");
    nextMap = allocated.state;
    next = { ...next, openReasoning: allocated.messageId };
    events.push({ type: EventType.REASONING_START, messageId: allocated.messageId });
    events.push({
      type: EventType.REASONING_MESSAGE_START,
      messageId: allocated.messageId,
      role: "reasoning",
    });
  }
  const messageId = next.openReasoning;
  if (messageId === null) {
    return { state: next, map: nextMap, events };
  }
  events.push({ type: EventType.REASONING_MESSAGE_CONTENT, messageId, delta: text });
  return { state: next, map: nextMap, events };
}

function mapToolCallStart(
  state: HostedRunState,
  map: MapState,
  callId: string,
  name: string,
): HostedMapResult {
  const events: AgUiEvent[] = [];
  const next = closeAll(state, events);
  if (next.openToolCalls.includes(callId)) {
    return { state: next, map, events };
  }
  events.push({ type: EventType.TOOL_CALL_START, toolCallId: callId, toolCallName: name });
  return {
    state: { ...next, openToolCalls: [...next.openToolCalls, callId] },
    map,
    events,
  };
}

function mapToolCallArgs(
  state: HostedRunState,
  map: MapState,
  callId: string,
  delta: string,
): HostedMapResult {
  if (delta === "" || !state.openToolCalls.includes(callId)) {
    return { state, map, events: [] };
  }
  return {
    state,
    map,
    events: [{ type: EventType.TOOL_CALL_ARGS, toolCallId: callId, delta }],
  };
}

function mapToolCallEnd(state: HostedRunState, map: MapState, callId: string): HostedMapResult {
  if (!state.openToolCalls.includes(callId)) {
    return { state, map, events: [] };
  }
  return {
    state: { ...state, openToolCalls: state.openToolCalls.filter((id) => id !== callId) },
    map,
    events: [{ type: EventType.TOOL_CALL_END, toolCallId: callId }],
  };
}

function mapToolResult(
  state: HostedRunState,
  map: MapState,
  callId: string,
  content: string,
): HostedMapResult {
  const events: AgUiEvent[] = [];
  let next = state;
  if (next.openToolCalls.includes(callId)) {
    events.push({ type: EventType.TOOL_CALL_END, toolCallId: callId });
    next = { ...next, openToolCalls: next.openToolCalls.filter((id) => id !== callId) };
  }
  const allocated = allocateMessageId(map, "tool");
  events.push({
    type: EventType.TOOL_CALL_RESULT,
    messageId: allocated.messageId,
    toolCallId: callId,
    content,
    role: "tool",
  });
  return { state: next, map: allocated.state, events };
}

function mapApprovalRequest(
  state: HostedRunState,
  map: MapState,
  event: Extract<HostedEvent, { kind: "approval_request" }>,
  ctx: MapContext,
): HostedMapResult {
  const events: AgUiEvent[] = [];
  const next = closeAll(state, events);
  const message =
    event.detail === undefined || event.detail === ""
      ? event.title
      : `${event.title}\n${event.detail}`;
  const interrupt: Interrupt = {
    id: hostedInterruptId(ctx.runId, event.request_id),
    reason: "permission_request",
    message,
    ...(event.call_id === undefined ? {} : { toolCallId: event.call_id }),
  };
  return {
    state: next,
    map,
    events,
    terminal: { outcome: "interrupt", interrupts: [interrupt] },
  };
}

function mapTurnOutcome(
  state: HostedRunState,
  map: MapState,
  outcome: "success" | "cancelled" | "error",
  error: string | undefined,
): HostedMapResult {
  const events: AgUiEvent[] = [];
  const next = closeAll(state, events);
  if (outcome === "cancelled") {
    return { state: next, map, events, terminal: { outcome: "cancelled" } };
  }
  if (outcome === "error") {
    return {
      state: next,
      map,
      events,
      terminal: { outcome: "success" },
      error: error ?? "后端轮次失败",
    };
  }
  return { state: next, map, events, terminal: { outcome: "success" } };
}
