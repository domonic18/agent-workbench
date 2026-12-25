/**
 * Codex app-server 通知 → HostedEvent 的归约（宿主形态，Batch 3）。
 *
 * 逐条通知改写轮内状态（已开工具 / 已流式条目 / 兜底标记）并产出 HostedEvent；
 * 轮次生命周期与 JSON-RPC 收发热在 codex-backend.ts。
 */
import type { HostedEvent } from "../../../src/shared/hosted-wire.js";
import {
  itemCallId,
  itemMessageText,
  itemResultContent,
  itemToolIntro,
  normalizeLegacyEvent,
  type LegacyEvent,
} from "./codex-protocol.js";
import { isRecord } from "./stdio.js";
import { asString } from "./text.js";

export interface CodexTurnState {
  startedItems: Set<string>;
  streamedItems: Set<string>;
  sawUnscopedTextDelta: boolean;
  sawUnscopedReasoningDelta: boolean;
}

export function createCodexTurnState(): CodexTurnState {
  return {
    startedItems: new Set<string>(),
    streamedItems: new Set<string>(),
    sawUnscopedTextDelta: false,
    sawUnscopedReasoningDelta: false,
  };
}

export function resetCodexTurnState(state: CodexTurnState): void {
  state.startedItems.clear();
  state.streamedItems.clear();
  state.sawUnscopedTextDelta = false;
  state.sawUnscopedReasoningDelta = false;
}

export interface CodexEventSink {
  emit(event: HostedEvent): void;
  settleTurn(status: string, errorMessage: string): void;
  markTurnActive(): void;
  recordError(message: string): void;
}

function emitToolStart(
  item: Record<string, unknown>,
  callId: string,
  state: CodexTurnState,
  emit: (event: HostedEvent) => void,
): void {
  const tool = itemToolIntro(item);
  if (tool === null || state.startedItems.has(callId)) {
    return;
  }
  state.startedItems.add(callId);
  emit({ kind: "tool_call_start", call_id: callId, name: tool.name });
  emit({ kind: "tool_call_args", call_id: callId, delta: tool.args });
}

function handleItemCompleted(
  item: Record<string, unknown>,
  state: CodexTurnState,
  sink: CodexEventSink,
): void {
  const type = asString(item.type);
  const callId = itemCallId(item);
  if (type === "agentMessage") {
    const text = itemMessageText(item);
    if (text !== "" && !state.streamedItems.has(callId) && !state.sawUnscopedTextDelta) {
      sink.emit({ kind: "text_delta", text });
    }
    return;
  }
  if (type === "reasoning") {
    const text = itemMessageText(item);
    if (text !== "" && !state.streamedItems.has(callId) && !state.sawUnscopedReasoningDelta) {
      sink.emit({ kind: "reasoning_delta", text });
    }
    return;
  }
  if (callId === "") {
    return;
  }
  if (itemToolIntro(item) === null && !state.startedItems.has(callId)) {
    return;
  }
  emitToolStart(item, callId, state, sink.emit);
  const result = itemResultContent(item);
  sink.emit({
    kind: "tool_result",
    call_id: callId,
    content: result.content,
    ...(result.isError ? { is_error: true } : {}),
  });
}

function handleLegacyPiece(piece: LegacyEvent, state: CodexTurnState, sink: CodexEventSink): void {
  if (piece.kind === "text") {
    if (piece.fallback === true) {
      if (!state.sawUnscopedTextDelta && piece.text !== "") {
        sink.emit({ kind: "text_delta", text: piece.text });
      }
      return;
    }
    state.sawUnscopedTextDelta = true;
    sink.emit({ kind: "text_delta", text: piece.text });
    return;
  }
  if (piece.kind === "reasoning") {
    state.sawUnscopedReasoningDelta = true;
    sink.emit({ kind: "reasoning_delta", text: piece.text });
    return;
  }
  if (piece.kind === "tool_start") {
    if (state.startedItems.has(piece.callId)) {
      return;
    }
    state.startedItems.add(piece.callId);
    sink.emit({ kind: "tool_call_start", call_id: piece.callId, name: piece.name });
    sink.emit({ kind: "tool_call_args", call_id: piece.callId, delta: piece.args });
    return;
  }
  if (piece.kind === "tool_result") {
    if (state.startedItems.has(piece.callId)) {
      sink.emit({
        kind: "tool_result",
        call_id: piece.callId,
        content: piece.content,
        ...(piece.isError ? { is_error: true } : {}),
      });
    }
    return;
  }
  sink.settleTurn(piece.status, "");
}

export function handleCodexNotification(
  method: string,
  params: Record<string, unknown>,
  state: CodexTurnState,
  sink: CodexEventSink,
): void {
  switch (method) {
    case "item/agentMessage/delta": {
      const itemId = asString(params.itemId);
      if (itemId !== "") {
        state.streamedItems.add(itemId);
      } else {
        state.sawUnscopedTextDelta = true;
      }
      const delta = asString(params.delta) || asString(params.text);
      if (delta !== "") {
        sink.emit({ kind: "text_delta", text: delta });
      }
      return;
    }
    case "item/reasoning/summaryTextDelta":
    case "item/reasoning/textDelta": {
      const itemId = asString(params.itemId);
      if (itemId !== "") {
        state.streamedItems.add(itemId);
      } else {
        state.sawUnscopedReasoningDelta = true;
      }
      const delta = asString(params.delta) || asString(params.text);
      if (delta !== "") {
        sink.emit({ kind: "reasoning_delta", text: delta });
      }
      return;
    }
    case "item/started":
      if (isRecord(params.item)) {
        const callId = itemCallId(params.item);
        if (callId !== "") {
          emitToolStart(params.item, callId, state, sink.emit);
        }
      }
      return;
    case "item/completed":
      if (isRecord(params.item)) {
        handleItemCompleted(params.item, state, sink);
      }
      return;
    case "turn/started":
      sink.markTurnActive();
      return;
    case "turn/completed": {
      const turn = isRecord(params.turn) ? params.turn : params;
      const errorMessage = isRecord(turn.error) ? asString(turn.error.message) : "";
      sink.settleTurn(asString(turn.status), errorMessage);
      return;
    }
    case "error": {
      const message = isRecord(params.error)
        ? asString(params.error.message)
        : asString(params.message);
      if (message !== "") {
        sink.recordError(message);
      }
      return;
    }
    case "codex/event": {
      const msg = isRecord(params.msg) ? params.msg : params;
      for (const piece of normalizeLegacyEvent(msg)) {
        handleLegacyPiece(piece, state, sink);
      }
      return;
    }
    default:
      return;
  }
}
