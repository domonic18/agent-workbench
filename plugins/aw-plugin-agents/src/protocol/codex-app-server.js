import {
  classifyMessage,
  errorResponse,
  notification,
  parseJsonLine,
  request,
  rpcErrorMessage,
  successResponse,
} from "./jsonrpc.js";
import { summarize, truncate } from "../text.js";
import {
  APPROVAL_METHODS,
  APPROVAL_OPTIONS,
  buildAnswers,
  codexThreadParams,
  extractThreadId,
  normalizeQuestions,
} from "./codex-helpers.js";
import { createCodexItems } from "./codex-items.js";

export { codexThreadParams } from "./codex-helpers.js";

// Codex app-server：stdio JSON-RPC，线程(thread)持久，turn 内发 item 通知、服务端反向请求审批/提问。
export function createCodexProtocol(hooks) {
  const { write, emit, delta, meta } = hooks;
  let nextId = 1;
  let options = {};
  let ready = false;
  let threadId;
  let turnActive = false;
  let cancelRequested = false;
  let interruptSent = false;
  const pendingRequests = new Map();
  const pendingPrompts = [];
  const pendingUserRequests = new Map();
  const items = createCodexItems({ emit, delta });

  function sendLine(message) {
    try {
      write(typeof message === "string" ? message : JSON.stringify(message));
    } catch {
      /* stdin 已关闭 */
    }
  }

  function startErrorItem(itemId, text) {
    items.markStarted(itemId);
    emit({ type: "item-start", itemId, kind: "error", text, status: "failed" });
  }

  function failHandshake(message) {
    pendingPrompts.length = 0;
    const itemId = `codex-error-${String(nextId++)}`;
    startErrorItem(itemId, truncate(message, 2000));
    if (turnActive) closeTurn("error", truncate(message, 2000));
  }

  function closeTurn(status, error) {
    items.closeTurn();
    for (const pending of pendingUserRequests.values()) {
      emit({ type: "item-final", itemId: pending.itemId, patch: { status: "cancelled" } });
    }
    pendingUserRequests.clear();
    turnActive = false;
    cancelRequested = false;
    interruptSent = false;
    emit({ type: "turn-end", status, ...(error === undefined ? {} : { error }) });
  }

  function sendTurnStart(text) {
    turnActive = true;
    interruptSent = false;
    const id = nextId++;
    pendingRequests.set(id, { kind: "turn" });
    sendLine(request(id, "turn/start", { threadId, input: [{ type: "text", text }] }));
  }

  function flushPrompts() {
    while (ready && threadId !== undefined && pendingPrompts.length > 0) {
      sendTurnStart(pendingPrompts.shift());
    }
  }

  function sendInterrupt() {
    if (threadId === undefined || interruptSent) return;
    interruptSent = true;
    const id = nextId++;
    pendingRequests.set(id, { kind: "interrupt" });
    sendLine(request(id, "turn/interrupt", { threadId }));
  }

  function sendThreadRequest(method, params) {
    const id = nextId++;
    pendingRequests.set(id, { kind: "thread" });
    sendLine(request(id, method, params));
  }

  function handleResponse(message) {
    const pending = pendingRequests.get(message.id);
    pendingRequests.delete(message.id);
    const kind = pending?.kind ?? "other";
    if (kind === "initialize") {
      if (message.error !== undefined && message.error !== null) {
        failHandshake(`initialize 失败：${rpcErrorMessage(message.error)}`);
        return;
      }
      sendLine(notification("initialized", {}));
      if (typeof options.sessionRef === "string" && options.sessionRef.length > 0) {
        sendThreadRequest("thread/resume", { threadId: options.sessionRef });
      } else {
        sendThreadRequest("thread/start", codexThreadParams(options));
      }
      return;
    }
    if (kind === "thread") {
      if (message.error !== undefined && message.error !== null) {
        failHandshake(`会话不可用：${rpcErrorMessage(message.error)}。请新建对话。`);
        return;
      }
      const threadIdValue = extractThreadId(message.result);
      if (threadIdValue === undefined) {
        failHandshake("会话响应缺少 threadId");
        return;
      }
      threadId = threadIdValue;
      ready = true;
      meta({ sessionRef: threadIdValue });
      const model = message.result?.model ?? message.result?.thread?.model;
      if (typeof model === "string" && model.length > 0) meta({ model });
      flushPrompts();
      return;
    }
    if (kind === "turn") {
      if (message.error !== undefined && message.error !== null) {
        closeTurn("error", `发送消息失败：${rpcErrorMessage(message.error)}`);
        return;
      }
      if (cancelRequested) sendInterrupt();
    }
  }

  function handleServerRequest(message) {
    const requestKey = String(message.id);
    if (APPROVAL_METHODS.has(message.method)) {
      const itemId = `codex-approval-${requestKey}`;
      const title =
        message.method === "item/commandExecution/requestApproval"
          ? "命令执行审批"
          : message.method === "item/fileChange/requestApproval"
            ? "文件修改审批"
            : "权限审批";
      const detail = summarize(message.params?.reason ?? message.params?.command ?? message.params ?? "");
      pendingUserRequests.set(requestKey, { kind: "approval", jsonId: message.id, itemId, options: APPROVAL_OPTIONS });
      items.markStarted(itemId);
      emit({
        type: "item-start",
        itemId,
        kind: "approval",
        requestId: requestKey,
        title,
        options: APPROVAL_OPTIONS,
        status: "pending",
        ...(detail.length > 0 ? { detail: truncate(detail, 1000) } : {}),
      });
      return;
    }
    if (message.method === "item/tool/requestUserInput") {
      const itemId = `codex-question-${requestKey}`;
      const questions = normalizeQuestions(message.params?.questions);
      pendingUserRequests.set(requestKey, { kind: "question", jsonId: message.id, itemId, questions });
      items.markStarted(itemId);
      emit({ type: "item-start", itemId, kind: "question", requestId: requestKey, questions, status: "pending" });
      return;
    }
    sendLine(errorResponse(message.id, -32601, "method not supported"));
  }

  function isDeltaMethod(method) {
    return method === "item/agentMessage/delta" || method.startsWith("item/reasoning/") || method.endsWith("outputDelta");
  }

  function handleNotification(message) {
    const params = message.params ?? {};
    if (message.method === "turn/started") {
      if (cancelRequested) sendInterrupt();
      return;
    }
    if (message.method === "turn/completed") {
      const turn = params.turn ?? params;
      const status = typeof turn.status === "string" ? turn.status : undefined;
      const errorMessage =
        typeof turn.error?.message === "string" ? turn.error.message : typeof turn.error === "string" ? turn.error : undefined;
      let endStatus = "ok";
      let error;
      if (cancelRequested || status === "interrupted") endStatus = "cancelled";
      else if (status === "failed" || errorMessage !== undefined) {
        endStatus = "error";
        error = truncate(errorMessage ?? "回合失败", 2000);
      }
      if (turnActive) closeTurn(endStatus, error);
      return;
    }
    if (message.method === "item/started") {
      items.handleItemStarted(params);
      return;
    }
    if (message.method === "item/completed") {
      items.handleItemCompleted(params);
      return;
    }
    if (isDeltaMethod(message.method)) items.handleDelta(message.method, params);
  }

  function start(opts) {
    options = opts ?? {};
    nextId = 1;
    ready = false;
    threadId = undefined;
    turnActive = false;
    cancelRequested = false;
    interruptSent = false;
    pendingRequests.clear();
    pendingPrompts.length = 0;
    pendingUserRequests.clear();
    items.reset();
    const id = nextId++;
    pendingRequests.set(id, { kind: "initialize" });
    sendLine(
      request(id, "initialize", {
        clientInfo: { name: "agent-workbench", title: "Agent Workbench", version: "0.1.0" },
        capabilities: { experimentalApi: true },
      }),
    );
  }

  function prompt(text) {
    cancelRequested = false;
    turnActive = true;
    if (ready && threadId !== undefined) sendTurnStart(text);
    else pendingPrompts.push(text);
  }

  function respond(requestId, decision) {
    const pending = pendingUserRequests.get(String(requestId));
    if (pending === undefined) return { ok: false, error: "未知或已处理的请求" };
    if (pending.kind === "approval") {
      const optionId = typeof decision?.optionId === "string" ? decision.optionId : "";
      const option = pending.options.find((candidate) => candidate.id === optionId);
      if (option === undefined) return { ok: false, error: "无效的审批选项" };
      sendLine(successResponse(pending.jsonId, { decision: option.id }));
      pendingUserRequests.delete(String(requestId));
      emit({ type: "item-final", itemId: pending.itemId, patch: { status: "resolved", decision: { optionId: option.id, label: option.label } } });
      return { ok: true };
    }
    const answers = buildAnswers(pending.questions, decision?.answers);
    if (answers === undefined) return { ok: false, error: "回答须覆盖全部问题，值为文本或文本数组" };
    sendLine(successResponse(pending.jsonId, { answers }));
    pendingUserRequests.delete(String(requestId));
    emit({ type: "item-final", itemId: pending.itemId, patch: { status: "answered", answers } });
    return { ok: true };
  }

  function cancel() {
    cancelRequested = true;
    if (turnActive && threadId !== undefined) sendInterrupt();
  }

  function handleLine(line) {
    const message = parseJsonLine(line);
    if (message === undefined) return;
    const classified = classifyMessage(message);
    if (classified.kind === "response") handleResponse(message);
    else if (classified.kind === "request") handleServerRequest(classified);
    else if (classified.kind === "notification") handleNotification(classified);
  }

  return { start, prompt, respond, cancel, handleLine };
}
