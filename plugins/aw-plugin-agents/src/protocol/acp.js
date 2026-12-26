import {
  classifyMessage,
  errorResponse,
  notification,
  parseJsonLine,
  request,
  rpcErrorMessage,
  successResponse,
} from "./jsonrpc.js";
import {
  MAX_TEXT,
  extractText,
  normalizePermissionOptions,
  toolCallPatch,
  toolCallStart,
} from "./acp-content.js";
import { truncate } from "../text.js";

// ACP: JSON-RPC 2.0 会话协议；session/update 通知流式输出，session/request_permission 反向请求权限。
export function createAcpProtocol(hooks) {
  const { write, emit, delta, meta } = hooks;
  let nextId = 1;
  let options = {};
  let ready = false;
  let sessionId;
  let turnActive = false;
  let cancelRequested = false;
  let activeAssistant;
  let activeThought;
  let chunkCounter = 0;
  const pendingRequests = new Map();
  const pendingPrompts = [];
  const pendingPermissions = new Map();
  const openItems = new Map();
  const startedItems = new Set();

  function sendLine(message) {
    try {
      write(typeof message === "string" ? message : JSON.stringify(message));
    } catch {
      /* stdin 已关闭 */
    }
  }

  function startItem(itemId, kind, extra = {}) {
    if (startedItems.has(itemId)) return;
    startedItems.add(itemId);
    emit({ type: "item-start", itemId, kind, ...extra });
  }

  function finalizeActiveText() {
    if (activeAssistant !== undefined) {
      const { itemId, text } = activeAssistant;
      activeAssistant = undefined;
      openItems.delete(itemId);
      emit({ type: "item-final", itemId, patch: { text: truncate(text, MAX_TEXT) } });
    }
    if (activeThought !== undefined) {
      const { itemId, text } = activeThought;
      activeThought = undefined;
      openItems.delete(itemId);
      emit({ type: "item-final", itemId, patch: { text: truncate(text, MAX_TEXT) } });
    }
  }

  function closeTurn(status, error) {
    finalizeActiveText();
    for (const [requestKey, pending] of pendingPermissions) {
      sendLine(successResponse(pending.jsonId, { outcome: { outcome: "cancelled" } }));
      emit({ type: "item-final", itemId: pending.itemId, patch: { status: "cancelled" } });
      pendingPermissions.delete(requestKey);
    }
    for (const [itemId, entry] of openItems) {
      if (entry.kind === "tool") emit({ type: "item-final", itemId, patch: { status: "interrupted" } });
    }
    openItems.clear();
    turnActive = false;
    cancelRequested = false;
    emit({ type: "turn-end", status, ...(error === undefined ? {} : { error }) });
  }

  function failHandshake(message) {
    pendingPrompts.length = 0;
    const itemId = `acp-error-${String(nextId++)}`;
    startItem(itemId, "error", { text: truncate(message, 2000), status: "failed" });
    if (turnActive) closeTurn("error", truncate(message, 2000));
  }

  function sendPrompt(text) {
    turnActive = true;
    const id = nextId++;
    pendingRequests.set(id, { kind: "prompt" });
    sendLine(request(id, "session/prompt", { sessionId, prompt: [{ type: "text", text }] }));
  }

  function flushPrompts() {
    while (ready && sessionId !== undefined && pendingPrompts.length > 0) {
      sendPrompt(pendingPrompts.shift());
    }
  }

  function handleSessionUpdate(params) {
    const update = params?.update ?? params;
    const kind = update?.sessionUpdate;
    if (kind === "agent_message_chunk") {
      const text = extractText(update.content);
      if (text.length === 0) return;
      if (activeAssistant === undefined) {
        if (activeThought !== undefined) {
          const { itemId, text: thought } = activeThought;
          activeThought = undefined;
          openItems.delete(itemId);
          emit({ type: "item-final", itemId, patch: { text: truncate(thought, MAX_TEXT) } });
        }
        chunkCounter += 1;
        const itemId = `acp-m${String(chunkCounter)}`;
        activeAssistant = { itemId, text: "" };
        openItems.set(itemId, { kind: "assistant" });
        startItem(itemId, "assistant");
      }
      activeAssistant.text += text;
      delta(activeAssistant.itemId, "text", text);
      return;
    }
    if (kind === "agent_thought_chunk") {
      const text = extractText(update.content);
      if (text.length === 0) return;
      if (activeThought === undefined) {
        if (activeAssistant !== undefined) {
          const { itemId, text: assistantText } = activeAssistant;
          activeAssistant = undefined;
          openItems.delete(itemId);
          emit({ type: "item-final", itemId, patch: { text: truncate(assistantText, MAX_TEXT) } });
        }
        chunkCounter += 1;
        const itemId = `acp-t${String(chunkCounter)}`;
        activeThought = { itemId, text: "" };
        openItems.set(itemId, { kind: "reasoning" });
        startItem(itemId, "reasoning");
      }
      activeThought.text += text;
      delta(activeThought.itemId, "text", text);
      return;
    }
    if (kind === "tool_call") {
      finalizeActiveText();
      const start = toolCallStart(update);
      if (start === undefined) return;
      openItems.set(start.toolCallId, { kind: "tool" });
      startItem(start.toolCallId, "tool", start.meta);
      return;
    }
    if (kind === "tool_call_update") {
      const result = toolCallPatch(update);
      if (result === undefined) return;
      const { toolCallId, status, patch } = result;
      if (status === "done" || status === "failed") {
        startItem(toolCallId, "tool", { toolName: "tool", title: patch.title ?? "tool", status: "running" });
        delete patch.status;
        openItems.delete(toolCallId);
        emit({ type: "item-final", itemId: toolCallId, patch: { ...patch, status } });
      } else {
        emit({ type: "item-update", itemId: toolCallId, patch });
      }
    }
  }

  function handlePermissionRequest(message) {
    const requestKey = String(message.id);
    const optionList = normalizePermissionOptions(message.params?.options);
    if (optionList.length === 0) {
      sendLine(successResponse(message.id, { outcome: { outcome: "cancelled" } }));
      return;
    }
    const itemId = `acp-perm-${requestKey}`;
    const toolCall = message.params?.toolCall ?? {};
    const title = typeof toolCall.title === "string" && toolCall.title.length > 0 ? toolCall.title : "工具权限请求";
    pendingPermissions.set(requestKey, {
      jsonId: message.id,
      itemId,
      optionIds: new Set(optionList.map((option) => option.id)),
    });
    startedItems.add(itemId);
    emit({
      type: "item-start",
      itemId,
      kind: "approval",
      requestId: requestKey,
      title,
      options: optionList,
      status: "pending",
      ...(typeof toolCall.kind === "string" && toolCall.kind.length > 0 ? { detail: toolCall.kind } : {}),
    });
  }

  function handleResponse(message) {
    const pending = pendingRequests.get(message.id);
    pendingRequests.delete(message.id);
    const kind = pending?.kind ?? "other";
    const failed = message.error !== undefined && message.error !== null;
    if (kind === "initialize") {
      if (failed) {
        failHandshake(`initialize 失败：${rpcErrorMessage(message.error)}`);
        return;
      }
      if (typeof options.sessionRef === "string" && options.sessionRef.length > 0) {
        const id = nextId++;
        pendingRequests.set(id, { kind: "resume", method: "session/resume", params: { sessionId: options.sessionRef, cwd: options.cwd, mcpServers: [] } });
        sendLine(request(id, "session/resume", { sessionId: options.sessionRef, cwd: options.cwd, mcpServers: [] }));
      } else {
        const id = nextId++;
        pendingRequests.set(id, { kind: "new" });
        sendLine(request(id, "session/new", { cwd: options.cwd, mcpServers: [] }));
      }
      return;
    }
    if (kind === "resume") {
      if (failed) {
        const id = nextId++;
        pendingRequests.set(id, { kind: "load" });
        sendLine(request(id, "session/load", pending?.params ?? { sessionId: options.sessionRef, cwd: options.cwd, mcpServers: [] }));
        return;
      }
      return onSessionReady(message.result, options.sessionRef);
    }
    if (kind === "new" || kind === "load") {
      if (failed) {
        failHandshake(`创建会话失败：${rpcErrorMessage(message.error)}。请新建对话。`);
        return;
      }
      return onSessionReady(message.result, kind === "load" ? options.sessionRef : undefined);
    }
    if (kind === "prompt") {
      if (failed) {
        const reason = rpcErrorMessage(message.error);
        const itemId = `acp-error-${String(nextId++)}`;
        startItem(itemId, "error", { text: truncate(`执行失败：${reason}`, 2000), status: "failed" });
        closeTurn("error", truncate(`执行失败：${reason}`, 2000));
        return;
      }
      const stopReason = message.result?.stopReason;
      let status = "ok";
      let error;
      if (cancelRequested || stopReason === "cancelled") {
        status = "cancelled";
      } else if (stopReason === "refusal") {
        status = "error";
        error = "Agent 拒绝执行该请求";
      }
      closeTurn(status, error);
    }
  }

  function onSessionReady(result, fallbackSessionId) {
    const readyId = typeof result?.sessionId === "string" && result.sessionId.length > 0 ? result.sessionId : fallbackSessionId;
    if (readyId === undefined || readyId.length === 0) {
      failHandshake("会话响应缺少 sessionId");
      return;
    }
    sessionId = readyId;
    ready = true;
    meta({ sessionRef: sessionId });
    if (typeof options.permissionMode === "string" && options.permissionMode.length > 0) {
      const id = nextId++;
      pendingRequests.set(id, { kind: "other" });
      sendLine(request(id, "session/set_mode", { sessionId, modeId: options.permissionMode }));
    }
    flushPrompts();
  }

  function handleNotification(message) {
    if (message.method === "session/update") handleSessionUpdate(message.params ?? {});
  }

  function start(opts) {
    options = opts ?? {};
    nextId = 1;
    ready = false;
    sessionId = undefined;
    turnActive = false;
    cancelRequested = false;
    activeAssistant = undefined;
    activeThought = undefined;
    chunkCounter = 0;
    pendingRequests.clear();
    pendingPrompts.length = 0;
    pendingPermissions.clear();
    openItems.clear();
    startedItems.clear();
    const id = nextId++;
    pendingRequests.set(id, { kind: "initialize" });
    sendLine(
      request(id, "initialize", {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: "agent-workbench", title: "Agent Workbench", version: "0.1.0" },
      }),
    );
  }

  function prompt(text) {
    cancelRequested = false;
    turnActive = true;
    if (ready && sessionId !== undefined) sendPrompt(text);
    else pendingPrompts.push(text);
  }

  function respond(requestId, decision) {
    const pending = pendingPermissions.get(String(requestId));
    if (pending === undefined) return { ok: false, error: "未知或已处理的权限请求" };
    const optionId = typeof decision?.optionId === "string" ? decision.optionId : "";
    if (optionId === "cancel" && pending.optionIds.size > 0) {
      sendLine(successResponse(pending.jsonId, { outcome: { outcome: "cancelled" } }));
      pendingPermissions.delete(String(requestId));
      emit({ type: "item-final", itemId: pending.itemId, patch: { status: "cancelled" } });
      return { ok: true };
    }
    if (!pending.optionIds.has(optionId)) return { ok: false, error: "无效的权限选项" };
    sendLine(successResponse(pending.jsonId, { outcome: { outcome: "selected", optionId } }));
    pendingPermissions.delete(String(requestId));
    emit({ type: "item-final", itemId: pending.itemId, patch: { status: "resolved", decision: { optionId } } });
    return { ok: true };
  }

  function cancel() {
    cancelRequested = true;
    if (sessionId !== undefined) {
      sendLine(notification("session/cancel", { sessionId }));
    }
  }

  function handleLine(line) {
    const message = parseJsonLine(line);
    if (message === undefined) return;
    const classified = classifyMessage(message);
    if (classified.kind === "response") handleResponse(message);
    else if (classified.kind === "notification") handleNotification(classified);
    else if (classified.kind === "request") {
      if (classified.method === "session/request_permission") handlePermissionRequest(classified);
      else sendLine(errorResponse(classified.id, -32601, "method not supported"));
    }
  }

  return { start, prompt, respond, cancel, handleLine };
}
