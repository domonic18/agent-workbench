import { parseJsonLine } from "./jsonrpc.js";
import { APPROVAL_OPTIONS, blockKey, summarizeToolResult } from "./claude-content.js";
import { summarize, truncate } from "../text.js";

const MAX_TEXT = 20000;

// Claude 风格 stream-json(Claude Code 与 WorkBuddy 共用)：一轮 = 若干 assistant 消息 + tool_result + result。
export function createClaudeStreamProtocol(hooks) {
  const { write, emit, delta, meta } = hooks;
  let lastSessionRef;
  let messageCounter = 0;
  let currentMessageId;
  let blocks = new Map();
  let openItems = new Map();
  let startedItems = new Set();
  let pendingApprovals = new Map();
  let cancelRequested = false;
  let interruptCounter = 0;
  let turnActive = false;

  function sendLine(message) {
    try {
      write(typeof message === "string" ? message : JSON.stringify(message));
    } catch {
      /* stdin 已关闭 */
    }
  }

  function captureSession(ref) {
    if (typeof ref === "string" && ref.length > 0 && ref !== lastSessionRef) {
      lastSessionRef = ref;
      meta({ sessionRef: ref });
    }
  }

  function startItem(itemId, kind, extra = {}) {
    if (startedItems.has(itemId)) return;
    startedItems.add(itemId);
    emit({ type: "item-start", itemId, kind, ...extra });
  }

  function finalizeTextItem(itemId, entry, kind, text) {
    const value = truncate(typeof text === "string" ? text : (entry?.text ?? ""), MAX_TEXT);
    initializeBlockItem(itemId, kind);
    if (entry !== undefined) entry.finalized = true;
    emit({ type: "item-final", itemId, patch: { text: value } });
    openItems.delete(itemId);
  }

  function initializeBlockItem(itemId, kind) {
    startItem(itemId, kind);
  }

  // Claude 的 assistant 消息按块分批给出(thinking 一条、text 一条)，内容数组下标是块局部序号，
  // 与流式 content_block 下标对不上：先按 kind 找未收尾的流式条目，再退回下标。
  function resolveTextEntry(index, kind) {
    const byIndex = blocks.get(blockKey(index));
    if (byIndex?.kind === kind) return byIndex;
    for (const entry of blocks.values()) {
      if (entry.kind === kind && entry.finalized !== true) return entry;
    }
    return undefined;
  }

  function claimBlockIndex(index) {
    if (!blocks.has(blockKey(index))) return index;
    let candidate = 0;
    while (blocks.has(blockKey(candidate))) candidate += 1;
    return candidate;
  }

  function finishTextBlock(index, kind, text) {
    const existing = resolveTextEntry(index, kind);
    if (existing !== undefined) {
      finalizeTextItem(existing.itemId, existing, kind, text);
      return;
    }
    if (text.length === 0) return;
    const slot = claimBlockIndex(index);
    const itemId = `m${String(messageCounter)}b${String(slot)}`;
    const entry = { itemId, kind, text: "" };
    blocks.set(blockKey(slot), entry);
    finalizeTextItem(itemId, entry, kind, text);
  }

  function handleStreamEvent(event) {
    if (event === null || typeof event !== "object") return;
    if (event.type === "message_start") {
      messageCounter += 1;
      currentMessageId = event.message?.id;
      blocks = new Map();
      return;
    }
    if (event.type === "content_block_start") {
      const index = event.index;
      const block = event.content_block;
      if (typeof index !== "number" || block === null || typeof block !== "object") return;
      if (block.type === "text" || block.type === "thinking") {
        const kind = block.type === "text" ? "assistant" : "reasoning";
        const itemId = `m${String(messageCounter)}b${String(index)}`;
        const entry = { itemId, kind, text: "", streamed: true };
        blocks.set(blockKey(index), entry);
        openItems.set(itemId, entry);
        startItem(itemId, kind);
      } else if (block.type === "tool_use") {
        const itemId = typeof block.id === "string" && block.id.length > 0 ? block.id : `m${String(messageCounter)}t${String(index)}`;
        const entry = { itemId, kind: "tool", toolName: block.name, text: "" };
        blocks.set(blockKey(index), entry);
        openItems.set(itemId, entry);
        startItem(itemId, "tool", {
          toolName: typeof block.name === "string" && block.name.length > 0 ? block.name : "tool",
          title: typeof block.name === "string" && block.name.length > 0 ? block.name : "tool",
          status: "running",
        });
      }
      return;
    }
    if (event.type === "content_block_delta") {
      const entry = blocks.get(blockKey(event.index));
      const payload = event.delta;
      if (entry === undefined || payload === null || typeof payload !== "object") return;
      if (payload.type === "text_delta" && entry.kind === "assistant" && typeof payload.text === "string") {
        entry.text += payload.text;
        delta(entry.itemId, "text", payload.text);
      } else if (payload.type === "thinking_delta" && entry.kind === "reasoning" && typeof payload.thinking === "string") {
        entry.text += payload.thinking;
        delta(entry.itemId, "text", payload.thinking);
      } else if (payload.type === "input_json_delta" && entry.kind === "tool" && typeof payload.partial_json === "string") {
        delta(entry.itemId, "input", payload.partial_json);
      }
    }
  }

  function handleAssistant(message, sessionId) {
    captureSession(sessionId);
    if (message === null || typeof message !== "object") return;
    if (typeof message.id === "string" && message.id !== currentMessageId) {
      messageCounter += 1;
      currentMessageId = message.id;
      blocks = new Map();
    }
    if (messageCounter === 0) messageCounter = 1;
    if (typeof message.model === "string" && message.model.length > 0) meta({ model: message.model });
    const content = Array.isArray(message.content) ? message.content : [];
    content.forEach((block, index) => {
      if (block === null || typeof block !== "object") return;
      if (block.type === "text") {
        finishTextBlock(index, "assistant", typeof block.text === "string" ? block.text : "");
        return;
      }
      if (block.type === "thinking") {
        finishTextBlock(index, "reasoning", typeof block.thinking === "string" ? block.thinking : "");
        return;
      }
      if (block.type === "tool_use") {
        const existing = blocks.get(blockKey(index));
        const itemId = typeof block.id === "string" && block.id.length > 0 ? block.id : (existing?.itemId ?? `m${String(messageCounter)}t${String(claimBlockIndex(index))}`);
        const toolName = typeof block.name === "string" && block.name.length > 0 ? block.name : "tool";
        const input = summarize(block.input);
        if (existing?.kind === "tool" && existing.itemId === itemId) {
          existing.toolName = toolName;
          emit({ type: "item-update", itemId, patch: { input } });
        } else {
          const entry = { itemId, kind: "tool", toolName, text: "" };
          if (!blocks.has(blockKey(index)) || existing?.kind === "tool") blocks.set(blockKey(index), entry);
          openItems.set(itemId, entry);
          startItem(itemId, "tool", { toolName, title: toolName, status: "running", ...(input.length > 0 ? { input } : {}) });
        }
      }
    });
  }

  function handleUser(message, sessionId) {
    captureSession(sessionId);
    const content = message?.content;
    if (!Array.isArray(content)) return;
    for (const block of content) {
      if (block === null || typeof block !== "object" || block.type !== "tool_result") continue;
      const itemId = typeof block.tool_use_id === "string" ? block.tool_use_id : "";
      if (itemId.length === 0) continue;
      const output = summarizeToolResult(block.content);
      const status = block.is_error === true ? "failed" : "done";
      startItem(itemId, "tool", { toolName: "tool", title: "tool", status: "running" });
      openItems.delete(itemId);
      emit({ type: "item-final", itemId, patch: { status, output } });
    }
  }

  function handleControlRequest(message) {
    const request = message.request;
    if (request === null || typeof request !== "object" || request.subtype !== "can_use_tool") return;
    const requestId = typeof message.request_id === "string" ? message.request_id : String(message.request_id ?? "");
    if (requestId.length === 0) return;
    const itemId = `approval-${requestId}`;
    const toolName = typeof request.tool_name === "string" && request.tool_name.length > 0 ? request.tool_name : "tool";
    const title = typeof request.display_name === "string" && request.display_name.length > 0 ? request.display_name : toolName;
    const input = summarize(request.input);
    pendingApprovals.set(requestId, { itemId, input: request.input });
    startedItems.add(itemId);
    const metaFields = {
      requestId,
      title,
      options: APPROVAL_OPTIONS,
      status: "pending",
      ...(typeof request.description === "string" && request.description.length > 0 ? { detail: truncate(request.description, 1000) } : {}),
      ...(input.length > 0 ? { input } : {}),
    };
    emit({ type: "item-start", itemId, kind: "approval", ...metaFields });
  }

  function finalizeOpenItems() {
    for (const [itemId, entry] of openItems) {
      if (entry.kind === "assistant" || entry.kind === "reasoning") {
        emit({ type: "item-final", itemId, patch: { text: truncate(entry.text, MAX_TEXT) } });
      } else if (entry.kind === "tool") {
        emit({ type: "item-final", itemId, patch: { status: "interrupted" } });
      }
    }
    openItems.clear();
  }

  function pickError(message) {
    if (Array.isArray(message.errors)) {
      const joined = message.errors.filter((item) => typeof item === "string" && item.length > 0).join("; ");
      if (joined.length > 0) return truncate(joined, 2000);
    }
    if (typeof message.result === "string" && message.result.length > 0) return truncate(message.result, 2000);
    if (typeof message.subtype === "string" && message.subtype.length > 0) return message.subtype;
    return "执行失败";
  }

  function handleResult(message) {
    captureSession(message.session_id);
    finalizeOpenItems();
    for (const pending of pendingApprovals.values()) {
      emit({ type: "item-final", itemId: pending.itemId, patch: { status: "cancelled" } });
    }
    pendingApprovals.clear();
    const cancelled = cancelRequested;
    cancelRequested = false;
    turnActive = false;
    let status = "ok";
    let error;
    if (cancelled) {
      status = "cancelled";
    } else if (message.is_error === true || (typeof message.subtype === "string" && message.subtype !== "success")) {
      status = "error";
      error = pickError(message);
    }
    emit({ type: "turn-end", status, ...(error === undefined ? {} : { error }) });
  }

  function start(opts) {
    lastSessionRef = undefined;
    messageCounter = 0;
    currentMessageId = undefined;
    blocks = new Map();
    openItems = new Map();
    startedItems = new Set();
    pendingApprovals = new Map();
    cancelRequested = false;
    interruptCounter = 0;
    turnActive = false;
    if (opts?.sessionRef) lastSessionRef = opts.sessionRef;
  }

  function prompt(text) {
    turnActive = true;
    cancelRequested = false;
    sendLine({ type: "user", message: { role: "user", content: [{ type: "text", text }] } });
  }

  function respond(requestId, decision) {
    const pending = pendingApprovals.get(requestId);
    if (pending === undefined) return { ok: false, error: "未知或已处理的审批请求" };
    const optionId = decision?.optionId;
    const option = APPROVAL_OPTIONS.find((candidate) => candidate.id === optionId);
    if (option === undefined) return { ok: false, error: "审批选项须为 allow 或 deny" };
    if (option.id === "allow") {
      sendLine({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: requestId,
          response: { behavior: "allow", updatedInput: pending.input ?? {} },
        },
      });
    } else {
      sendLine({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: requestId,
          response: { behavior: "deny", message: "用户拒绝" },
        },
      });
    }
    pendingApprovals.delete(requestId);
    emit({ type: "item-final", itemId: pending.itemId, patch: { status: "resolved", decision: { optionId: option.id, label: option.label } } });
    return { ok: true };
  }

  function cancel() {
    cancelRequested = true;
    if (!turnActive) return;
    interruptCounter += 1;
    sendLine({
      type: "control_request",
      request_id: `aw-interrupt-${String(interruptCounter)}`,
      request: { subtype: "interrupt" },
    });
  }

  function handleLine(line) {
    const message = parseJsonLine(line);
    if (message === undefined) return;
    switch (message.type) {
      case "system": {
        if (message.subtype === "init") {
          captureSession(message.session_id);
          if (typeof message.model === "string" && message.model.length > 0) meta({ model: message.model });
        }
        return;
      }
      case "stream_event":
        handleStreamEvent(message.event);
        return;
      case "assistant":
        handleAssistant(message.message, message.session_id);
        return;
      case "user":
        handleUser(message.message, message.session_id);
        return;
      case "control_request":
        handleControlRequest(message);
        return;
      case "result":
        handleResult(message);
        return;
      default:
        return;
    }
  }

  return { start, prompt, respond, cancel, handleLine };
}
