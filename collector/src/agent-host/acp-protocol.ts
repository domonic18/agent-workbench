/**
 * ACP（Agent Client Protocol，JSON-RPC 2.0 over stdio JSONL）归一化的纯函数部分（宿主形态，Batch 4）。
 *
 * 逐条 `session/update` 改写轮内工具调用状态并产出 HostedEvent；权限请求与
 * 应答决定、停止原因与目录条目的归一化也收在这一处，不碰进程与状态机。
 */
import type { SessionDecision } from "../../../src/shared/constants.js";
import type { HostedCatalogEntry, HostedEvent } from "../../../src/shared/hosted-wire.js";
import { isRecord } from "./stdio.js";
import { asString, capped, compactJson } from "./text.js";

export type ApprovalEvent = Extract<HostedEvent, { kind: "approval_request" }>;

export interface AcpPermissionOption {
  optionId: string;
  kind: string;
}

export interface AcpPermissionSpec {
  options: AcpPermissionOption[];
  event: Omit<ApprovalEvent, "request_id">;
}

interface AcpCallState {
  argsSent: boolean;
  finished: boolean;
}

export interface AcpTurnState {
  calls: Map<string, AcpCallState>;
}

export function createAcpTurnState(): AcpTurnState {
  return { calls: new Map<string, AcpCallState>() };
}

export function resetAcpTurnState(state: AcpTurnState): void {
  state.calls.clear();
}

/** ACP `initialize` 入参：会话后端与目录列举两处握手必须同口径 */
export function acpInitializeParams(): Record<string, unknown> {
  return {
    protocolVersion: 1,
    clientCapabilities: {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
    },
    clientInfo: { name: "agent-workbench", version: "1.0.0" },
  };
}

function contentBlockText(block: unknown): string {
  return isRecord(block) ? asString(block.text) : "";
}

function toolContentText(content: unknown): string {
  if (!Array.isArray(content)) {
    return "";
  }
  const parts: string[] = [];
  for (const entry of content) {
    if (!isRecord(entry)) {
      continue;
    }
    const type = asString(entry.type);
    if (type === "content") {
      const text = contentBlockText(entry.content);
      if (text !== "") {
        parts.push(text);
      }
    } else if (type === "diff") {
      const path = asString(entry.path);
      if (path !== "") {
        parts.push(path);
      }
    } else if (type === "terminal") {
      const terminalId = asString(entry.terminalId);
      if (terminalId !== "") {
        parts.push(`terminal ${terminalId}`);
      }
    }
  }
  return parts.join("\n");
}

function toolResultText(update: Record<string, unknown>, failed: boolean): string {
  const content = toolContentText(update.content);
  if (content !== "") {
    return capped(content);
  }
  if (update.rawOutput !== undefined) {
    return compactJson(update.rawOutput, 2000);
  }
  return failed ? "工具调用失败" : "工具调用完成";
}

function applyToolUpdate(
  update: Record<string, unknown>,
  callId: string,
  state: AcpTurnState,
  events: HostedEvent[],
): void {
  let call = state.calls.get(callId);
  if (call === undefined) {
    const title = asString(update.title).trim();
    const kind = asString(update.kind).trim();
    events.push({
      kind: "tool_call_start",
      call_id: callId,
      name: title !== "" ? title : kind !== "" ? kind : "tool",
    });
    call = { argsSent: false, finished: false };
    state.calls.set(callId, call);
  }
  if (!call.argsSent && update.rawInput !== undefined) {
    call.argsSent = true;
    events.push({ kind: "tool_call_args", call_id: callId, delta: compactJson(update.rawInput) });
  }
  const status = asString(update.status);
  if ((status === "completed" || status === "failed") && !call.finished) {
    call.finished = true;
    const failed = status === "failed";
    events.push({
      kind: "tool_result",
      call_id: callId,
      content: toolResultText(update, failed),
      ...(failed ? { is_error: true } : {}),
    });
  }
}

/** 一条 `session/update` 的 `update` 体 → HostedEvent 序列；未知更新类型忽略 */
export function acpUpdateEvents(
  update: Record<string, unknown>,
  state: AcpTurnState,
): HostedEvent[] {
  const kind = asString(update.sessionUpdate);
  if (kind === "agent_message_chunk") {
    const text = contentBlockText(update.content);
    return text === "" ? [] : [{ kind: "text_delta", text }];
  }
  if (kind === "agent_thought_chunk") {
    const text = contentBlockText(update.content);
    return text === "" ? [] : [{ kind: "reasoning_delta", text }];
  }
  if (kind === "tool_call" || kind === "tool_call_update") {
    const callId = asString(update.toolCallId).trim();
    if (callId === "") {
      return [];
    }
    const events: HostedEvent[] = [];
    applyToolUpdate(update, callId, state, events);
    return events;
  }
  return [];
}

export function acpPermissionSpec(params: Record<string, unknown>): AcpPermissionSpec | null {
  const toolCall = isRecord(params.toolCall) ? params.toolCall : {};
  const rawOptions = Array.isArray(params.options) ? params.options : [];
  const options: AcpPermissionOption[] = [];
  for (const option of rawOptions) {
    if (!isRecord(option)) {
      continue;
    }
    const optionId = asString(option.optionId).trim();
    if (optionId === "") {
      continue;
    }
    options.push({ optionId, kind: asString(option.kind).trim() || optionId });
  }
  if (options.length === 0) {
    return null;
  }
  const title = asString(toolCall.title).trim();
  const kind = asString(toolCall.kind).trim();
  const callId = asString(toolCall.toolCallId).trim();
  const detailParts: string[] = [];
  const content = toolContentText(toolCall.content);
  if (content !== "") {
    detailParts.push(content);
  } else if (toolCall.rawInput !== undefined) {
    detailParts.push(compactJson(toolCall.rawInput, 2000));
  }
  const detail = capped(detailParts.join("\n"), 2000);
  return {
    options,
    event: {
      kind: "approval_request",
      title:
        title !== ""
          ? `${title} 需要授权`
          : kind !== ""
            ? `${kind} 需要授权`
            : "工具调用需要授权",
      ...(detail === "" ? {} : { detail }),
      ...(callId === "" ? {} : { call_id: callId }),
    },
  };
}

const DECISION_PREFERENCE: Record<
  Exclude<SessionDecision, "cancel">,
  readonly [string, string]
> = {
  allow: ["allow_once", "allow_always"],
  allow_all: ["allow_always", "allow_once"],
  deny: ["reject_once", "reject_always"],
};

export function acpPermissionResult(
  decision: SessionDecision,
  options: readonly AcpPermissionOption[],
): Record<string, unknown> {
  if (decision === "cancel") {
    return { outcome: { outcome: "cancelled" } };
  }
  for (const target of DECISION_PREFERENCE[decision]) {
    const hit = options.find((option) => option.kind === target || option.optionId === target);
    if (hit !== undefined) {
      return { outcome: { outcome: "selected", optionId: hit.optionId } };
    }
  }
  return { outcome: { outcome: "cancelled" } };
}

export interface AcpOutcome {
  outcome: "success" | "cancelled" | "error";
  error?: string;
}

export function acpStopOutcome(stopReason: string): AcpOutcome {
  if (stopReason === "end_turn" || stopReason === "max_tokens" || stopReason === "max_turn_requests") {
    return { outcome: "success" };
  }
  if (stopReason === "cancelled" || stopReason === "canceled") {
    return { outcome: "cancelled" };
  }
  if (stopReason === "refusal") {
    return { outcome: "error", error: "模型拒绝继续该请求" };
  }
  return {
    outcome: "error",
    error: capped(
      `后端未正常结束：${stopReason === "" ? "未知原因" : stopReason}`,
      1000,
    ),
  };
}

/** `session/list` 条目 → 上报目录条目（updatedAt 兼容 ISO 字符串与毫秒数） */
export function acpCatalogEntry(raw: unknown): HostedCatalogEntry | null {
  if (!isRecord(raw)) {
    return null;
  }
  const sessionId = asString(raw.sessionId).trim();
  if (sessionId === "") {
    return null;
  }
  let updatedAt = 0;
  if (typeof raw.updatedAt === "string") {
    const parsed = Date.parse(raw.updatedAt);
    updatedAt = Number.isFinite(parsed) ? parsed : 0;
  } else if (typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt)) {
    updatedAt = raw.updatedAt;
  }
  return {
    session_id: capped(sessionId, 256),
    title: capped(asString(raw.title).trim(), 200),
    cwd: capped(asString(raw.cwd).trim(), 512),
    updated_at: updatedAt,
  };
}
