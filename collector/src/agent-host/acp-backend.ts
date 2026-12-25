/**
 * ACP 后端适配器（宿主形态，Batch 4）。
 *
 * 以短时 CLI 进程跑 ACP（Agent Client Protocol，JSON-RPC 2.0 over stdio JSONL）：
 * initialize → session/new|session/resume|session/load → session/prompt；服务端
 * `session/update` 通知归一化成 HostedEvent（见 acp-protocol.ts），
 * `session/request_permission` 挂起为 approval_request，待批处置回 JSON-RPC 结果。
 */
import { spawn } from "node:child_process";
import type { SessionDecision } from "../../../src/shared/constants.js";
import type { HostedEvent } from "../../../src/shared/hosted-wire.js";
import { cliChildPath } from "../dispatch-session.js";
import type { HostedBackendProcess, HostedBackendSpawnOptions } from "./backend.js";
import {
  acpInitializeParams,
  acpPermissionResult,
  acpPermissionSpec,
  acpStopOutcome,
  acpUpdateEvents,
  createAcpTurnState,
  resetAcpTurnState,
  type AcpPermissionOption,
  type AcpTurnState,
} from "./acp-protocol.js";
import { isRecord, readJsonLines, terminateChild, writeJsonLine } from "./stdio.js";
import { asString, capped } from "./text.js";

export interface AcpBackendSpawnOptions extends HostedBackendSpawnOptions {
  /** ACP 后端可执行文件绝对路径 */
  command: string;
  /** ACP 模式启动参数 */
  args: readonly string[];
}

type Emit = (event: HostedEvent) => void;

interface PendingApproval {
  id: unknown;
  options: readonly AcpPermissionOption[];
}

interface AcpCapabilities {
  resume: boolean;
  load: boolean;
}

export function spawnAcpBackend(options: AcpBackendSpawnOptions): HostedBackendProcess {
  const { callbacks } = options;
  let finished = false;
  let sessionId: string | null = null;
  let initializeId: number | null = null;
  let sessionRequestId: number | null = null;
  let promptRequestId: number | null = null;
  let queuedMessage: string | null = null;
  let turnActive = false;
  let suppressUpdates = false;
  let setupError: string | null = null;
  let nextId = 1;
  let capabilities: AcpCapabilities = { resume: false, load: false };
  const pendingApprovals = new Map<string, PendingApproval>();
  const turnState: AcpTurnState = createAcpTurnState();

  const child = spawn(options.command, [...options.args], {
    cwd: options.cwd,
    env: { ...process.env, PATH: cliChildPath(options.command) },
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stderr?.pipe(process.stderr);

  function write(payload: Record<string, unknown>): boolean {
    return !finished && writeJsonLine(child, payload);
  }

  function request(method: string, params: Record<string, unknown>): number | null {
    const id = nextId;
    nextId += 1;
    return write({ jsonrpc: "2.0", id, method, params }) ? id : null;
  }

  function resetTurn(): void {
    turnActive = false;
    promptRequestId = null;
    queuedMessage = null;
    pendingApprovals.clear();
    resetAcpTurnState(turnState);
  }

  function failSetup(emit: Emit, message: string): void {
    setupError = message;
    const pending = turnActive || queuedMessage !== null;
    resetTurn();
    if (pending) {
      emit({ kind: "turn_outcome", outcome: "error", error: capped(message, 1000) });
    }
  }

  function writePrompt(content: string): number | null {
    if (sessionId === null) {
      return null;
    }
    return request("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: content }],
    });
  }

  function sendSessionRequest(emit: Emit): void {
    const resumeId = options.resumeSessionId;
    let id: number | null;
    if (resumeId === "") {
      id = request("session/new", { cwd: options.cwd, mcpServers: [] });
    } else if (capabilities.resume) {
      id = request("session/resume", { sessionId: resumeId, cwd: options.cwd, mcpServers: [] });
    } else if (capabilities.load) {
      // session/load 的应答前会用 session/update 回放历史，不把这些重放帧算进新轮
      suppressUpdates = true;
      id = request("session/load", { sessionId: resumeId, cwd: options.cwd, mcpServers: [] });
    } else {
      failSetup(emit, "后端不支持恢复既有会话");
      return;
    }
    if (id === null) {
      finish(null, null);
      return;
    }
    sessionRequestId = id;
  }

  function handleServerRequest(
    id: unknown,
    method: string,
    params: Record<string, unknown>,
    emit: Emit,
  ): void {
    if (method !== "session/request_permission") {
      write({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `unsupported server request: ${method}` },
      });
      return;
    }
    const spec = acpPermissionSpec(params);
    if (spec === null) {
      write({
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: "invalid permission request" },
      });
      return;
    }
    const requestId = String(id);
    pendingApprovals.set(requestId, { id, options: spec.options });
    emit({ ...spec.event, request_id: requestId });
  }

  function handleSessionResponse(result: Record<string, unknown>, error: string, emit: Emit): void {
    sessionRequestId = null;
    suppressUpdates = false;
    const returned = isRecord(result.session)
      ? asString(result.session.sessionId)
      : asString(result.sessionId);
    const nextSessionId = returned !== "" ? returned : options.resumeSessionId;
    if (error !== "" || nextSessionId === "") {
      failSetup(emit, error !== "" ? error : "后端未返回会话 id");
      return;
    }
    sessionId = nextSessionId;
    callbacks.onSessionId(nextSessionId);
    if (queuedMessage !== null) {
      const content = queuedMessage;
      const id = writePrompt(content);
      if (id === null) {
        failSetup(emit, "后端进程未就绪");
        return;
      }
      queuedMessage = null;
      promptRequestId = id;
    }
  }

  function handlePromptResponse(
    id: number | null,
    result: Record<string, unknown>,
    error: string,
    emit: Emit,
  ): void {
    if (id !== promptRequestId) {
      return;
    }
    promptRequestId = null;
    if (error !== "") {
      resetTurn();
      emit({ kind: "turn_outcome", outcome: "error", error: capped(error, 1000) });
      return;
    }
    const outcome = acpStopOutcome(asString(result.stopReason));
    resetTurn();
    emit({
      kind: "turn_outcome",
      outcome: outcome.outcome,
      ...(outcome.error === undefined ? {} : { error: outcome.error }),
    });
  }

  function handleResponse(message: Record<string, unknown>, emit: Emit): void {
    const id = typeof message.id === "number" ? message.id : null;
    if (id === null) {
      return;
    }
    const error = isRecord(message.error)
      ? asString(message.error.message) || "后端请求失败"
      : "";
    const result = isRecord(message.result) ? message.result : {};
    if (id === initializeId) {
      initializeId = null;
      if (error !== "") {
        failSetup(emit, error);
        return;
      }
      const agent = isRecord(result.agentCapabilities) ? result.agentCapabilities : {};
      const sessionCaps = isRecord(agent.sessionCapabilities) ? agent.sessionCapabilities : {};
      capabilities = {
        resume: isRecord(sessionCaps.resume),
        load: agent.loadSession === true,
      };
      sendSessionRequest(emit);
      return;
    }
    if (id === sessionRequestId) {
      handleSessionResponse(result, error, emit);
      return;
    }
    handlePromptResponse(id, result, error, emit);
  }

  function handleFrame(message: Record<string, unknown>): void {
    let rawPending: unknown = message;
    const emit: Emit = (event) => {
      callbacks.onEvent(event, rawPending);
      rawPending = undefined;
    };
    const method = asString(message.method);
    const params = isRecord(message.params) ? message.params : {};
    if (method !== "" && message.id !== undefined && message.id !== null) {
      handleServerRequest(message.id, method, params, emit);
      return;
    }
    if (method !== "") {
      if (method === "session/update" && !suppressUpdates && !finished) {
        const update = isRecord(params.update) ? params.update : {};
        for (const event of acpUpdateEvents(update, turnState)) {
          emit(event);
        }
      }
      return;
    }
    if (message.id !== undefined && message.id !== null) {
      handleResponse(message, emit);
    }
  }

  readJsonLines(child, handleFrame);

  function finish(code: number | null, signal: NodeJS.Signals | null): void {
    if (finished) {
      return;
    }
    finished = true;
    resetTurn();
    callbacks.onExit({ code, signal });
  }
  child.on("error", () => finish(null, null));
  child.on("close", (code, signal) => finish(code, signal));

  const initId = request("initialize", acpInitializeParams());
  if (initId === null) {
    finish(null, null);
  } else {
    initializeId = initId;
  }

  return {
    adoptsPresetSessionId: false,

    sendMessage(content) {
      if (finished) {
        throw new Error("后端进程未就绪");
      }
      if (setupError !== null) {
        throw new Error(setupError);
      }
      if (turnActive || pendingApprovals.size > 0) {
        throw new Error("后端正在处理上一轮");
      }
      turnActive = true;
      if (sessionId !== null) {
        const id = writePrompt(content);
        if (id === null) {
          resetTurn();
          throw new Error("后端进程未就绪");
        }
        promptRequestId = id;
        return;
      }
      queuedMessage = content;
    },

    respondApproval(requestId, decision: SessionDecision) {
      const pending = pendingApprovals.get(requestId);
      if (pending === undefined) {
        return false;
      }
      pendingApprovals.delete(requestId);
      return write({
        jsonrpc: "2.0",
        id: pending.id,
        result: acpPermissionResult(decision, pending.options),
      });
    },

    busy() {
      return turnActive || queuedMessage !== null || pendingApprovals.size > 0;
    },

    kill() {
      terminateChild(child, () => finished);
    },
  };
}
