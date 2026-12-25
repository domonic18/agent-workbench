/**
 * Codex 后端适配器（宿主形态，Batch 3）。
 *
 * 以常驻子进程跑 `codex app-server`（JSON-RPC 2.0 over stdio JSONL）：
 * initialize → thread/start|thread/resume → turn/start；服务端通知归一化成
 * HostedEvent（见 codex-events.ts），权限请求（v2 `item/<操作>/requestApproval` 与旧版
 * `execCommandApproval` / `applyPatchApproval`）挂起为 approval_request，
 * 待批处置回 JSON-RPC 决策。
 */
import { spawn } from "node:child_process";
import type { SessionDecision } from "../../../src/shared/constants.js";
import type { HostedEvent } from "../../../src/shared/hosted-wire.js";
import { cliChildPath } from "../dispatch-session.js";
import type { HostedBackendProcess, HostedBackendSpawnOptions } from "./backend.js";
import {
  createCodexTurnState,
  handleCodexNotification,
  resetCodexTurnState,
  type CodexTurnState,
} from "./codex-events.js";
import { approvalResult, approvalSpec } from "./codex-protocol.js";
import { isRecord, readJsonLines, terminateChild, writeJsonLine } from "./stdio.js";
import { asString, capped } from "./text.js";

export interface CodexBackendSpawnOptions extends HostedBackendSpawnOptions {
  /** codex 可执行文件绝对路径 */
  codexPath: string;
}

type Emit = (event: HostedEvent) => void;

interface PendingApproval {
  id: unknown;
  legacy: boolean;
}

export function spawnCodexBackend(options: CodexBackendSpawnOptions): HostedBackendProcess {
  const { callbacks } = options;
  let finished = false;
  let threadId: string | null = null;
  let initializeId: number | null = null;
  let threadRequestId: number | null = null;
  let turnRequestId: number | null = null;
  let queuedMessage: string | null = null;
  let turnActive = false;
  let lastErrorMessage = "";
  let nextId = 1;
  const pendingApprovals = new Map<string, PendingApproval>();
  const turnState: CodexTurnState = createCodexTurnState();

  const child = spawn(options.codexPath, ["app-server"], {
    cwd: options.cwd,
    env: { ...process.env, PATH: cliChildPath(options.codexPath) },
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
    turnRequestId = null;
    queuedMessage = null;
    lastErrorMessage = "";
    pendingApprovals.clear();
    resetCodexTurnState(turnState);
  }

  function settleTurn(emit: Emit, status: string, errorMessage: string): void {
    const message = errorMessage || lastErrorMessage;
    resetTurn();
    if (status === "interrupted" || status === "cancelled" || status === "canceled") {
      emit({ kind: "turn_outcome", outcome: "cancelled" });
      return;
    }
    if (status === "failed" || (status === "" && message !== "")) {
      emit({
        kind: "turn_outcome",
        outcome: "error",
        error: capped(message || "后端轮次失败", 1000),
      });
      return;
    }
    emit({ kind: "turn_outcome", outcome: "success" });
  }

  function handleServerRequest(
    id: unknown,
    method: string,
    params: Record<string, unknown>,
    emit: Emit,
  ): void {
    const spec = approvalSpec(method, params);
    if (spec === null) {
      write({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `unsupported server request: ${method}` },
      });
      return;
    }
    const requestId = String(id);
    pendingApprovals.set(requestId, { id, legacy: spec.legacy });
    emit({ ...spec.event, request_id: requestId });
  }

  function sendThreadRequest(): void {
    const id =
      options.resumeSessionId !== ""
        ? request("thread/resume", { threadId: options.resumeSessionId })
        : request("thread/start", {
            cwd: options.cwd,
            approvalPolicy: "on-request",
            sandbox: "workspace-write",
          });
    if (id === null) {
      finish(null, null);
      return;
    }
    threadRequestId = id;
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
        const pending = turnActive;
        resetTurn();
        if (pending) {
          emit({ kind: "turn_outcome", outcome: "error", error: capped(error, 1000) });
        }
        return;
      }
      write({ jsonrpc: "2.0", method: "initialized" });
      sendThreadRequest();
      return;
    }
    if (id === threadRequestId) {
      threadRequestId = null;
      const nextThreadId = isRecord(result.thread)
        ? asString(result.thread.id)
        : asString(result.threadId);
      if (error !== "" || nextThreadId === "") {
        const reason = error !== "" ? error : "后端未返回线程 id";
        const pending = turnActive || queuedMessage !== null;
        resetTurn();
        if (pending) {
          emit({ kind: "turn_outcome", outcome: "error", error: capped(reason, 1000) });
        }
        return;
      }
      threadId = nextThreadId;
      callbacks.onSessionId(nextThreadId);
      if (queuedMessage !== null) {
        const content = queuedMessage;
        const turnId = request("turn/start", {
          threadId,
          input: [{ type: "text", text: content }],
        });
        if (turnId === null) {
          resetTurn();
          emit({ kind: "turn_outcome", outcome: "error", error: "后端进程未就绪" });
          return;
        }
        queuedMessage = null;
        turnRequestId = turnId;
      }
      return;
    }
    if (id === turnRequestId) {
      turnRequestId = null;
      if (error !== "") {
        resetTurn();
        emit({ kind: "turn_outcome", outcome: "error", error: capped(error, 1000) });
      }
    }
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
      handleCodexNotification(method, params, turnState, {
        emit,
        settleTurn: (status, errorMessage) => settleTurn(emit, status, errorMessage),
        markTurnActive: () => {
          turnActive = true;
        },
        recordError: (error) => {
          lastErrorMessage = error;
        },
      });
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

  const initId = request("initialize", {
    clientInfo: { name: "agent-workbench", version: "1.0.0" },
  });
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
      if (turnActive || pendingApprovals.size > 0) {
        throw new Error("后端正在处理上一轮");
      }
      turnActive = true;
      queuedMessage = content;
      if (threadId !== null) {
        const id = request("turn/start", { threadId, input: [{ type: "text", text: content }] });
        if (id === null) {
          resetTurn();
          throw new Error("后端进程未就绪");
        }
        queuedMessage = null;
        turnRequestId = id;
      }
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
        result: { decision: approvalResult(pending.legacy, decision) },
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
