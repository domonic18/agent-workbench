/**
 * Claude Code 后端适配器（宿主形态，P0）。
 *
 * 以常驻子进程跑 `claude -p --input-format stream-json --output-format stream-json`：
 * stdin 写用户消息行，stdout 读 stream-json 行（system/assistant/user/result），
 * 权限请求走 stdio 控制协议（control_request can_use_tool ↔ control_response）。
 * 协议形状经真实 CLI 实测（见 docs/plan/tasks/agent-backend-dual-surface.md）。
 */
import { spawn } from "node:child_process";
import type { SessionDecision } from "../../../src/shared/constants.js";
import type { HostedEvent } from "../../../src/shared/hosted-wire.js";
import { cliChildPath } from "../dispatch-session.js";
import type { HostedBackendProcess, HostedBackendSpawnOptions } from "./backend.js";
import { isRecord, readJsonLines, terminateChild, writeJsonLine } from "./stdio.js";

export interface ClaudeBackendSpawnOptions extends HostedBackendSpawnOptions {
  /** claude 可执行文件绝对路径 */
  claudePath: string;
}

function toolResultContent(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === "string") {
          return item;
        }
        if (isRecord(item) && item.type === "text" && typeof item.text === "string") {
          return item.text;
        }
        return JSON.stringify(item);
      })
      .join("\n");
  }
  return value === undefined || value === null ? "" : JSON.stringify(value);
}

export function spawnClaudeBackend(options: ClaudeBackendSpawnOptions): HostedBackendProcess {
  const { callbacks } = options;
  const resume = options.resumeSessionId !== "";
  let sessionId = resume ? options.resumeSessionId : options.sessionId;
  let turnActive = false;
  const pendingApprovals = new Map<string, { input: Record<string, unknown> }>();
  let finished = false;

  const child = spawn(
    options.claudePath,
    [
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--permission-prompt-tool",
      "stdio",
      ...(resume ? ["--resume", options.resumeSessionId] : ["--session-id", options.sessionId]),
    ],
    {
      cwd: options.cwd,
      env: { ...process.env, PATH: cliChildPath(options.claudePath) },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  child.stderr?.pipe(process.stderr);

  function write(payload: Record<string, unknown>): boolean {
    return !finished && writeJsonLine(child, payload);
  }

  function handleAssistant(message: Record<string, unknown>): void {
    const body = message.message;
    if (!isRecord(body) || !Array.isArray(body.content)) {
      return;
    }
    let first = true;
    const out = (event: HostedEvent): void => {
      callbacks.onEvent(event, first ? message : undefined);
      first = false;
    };
    for (const block of body.content) {
      if (!isRecord(block)) {
        continue;
      }
      if (block.type === "text" && typeof block.text === "string" && block.text !== "") {
        out({ kind: "text_delta", text: block.text });
      } else if (
        block.type === "thinking" &&
        typeof block.thinking === "string" &&
        block.thinking !== ""
      ) {
        out({ kind: "reasoning_delta", text: block.thinking });
      } else if (
        block.type === "tool_use" &&
        typeof block.id === "string" &&
        block.id !== "" &&
        typeof block.name === "string" &&
        block.name !== ""
      ) {
        out({ kind: "tool_call_start", call_id: block.id, name: block.name });
        out({ kind: "tool_call_args", call_id: block.id, delta: JSON.stringify(block.input ?? {}) });
      }
    }
  }

  function handleUser(message: Record<string, unknown>): void {
    const body = message.message;
    if (!isRecord(body) || !Array.isArray(body.content)) {
      return;
    }
    let first = true;
    for (const block of body.content) {
      if (!isRecord(block) || block.type !== "tool_result") {
        continue;
      }
      if (typeof block.tool_use_id !== "string" || block.tool_use_id === "") {
        continue;
      }
      callbacks.onEvent(
        {
          kind: "tool_result",
          call_id: block.tool_use_id,
          content: toolResultContent(block.content),
          ...(block.is_error === true ? { is_error: true } : {}),
        },
        first ? message : undefined,
      );
      first = false;
    }
  }

  function handleControlRequest(message: Record<string, unknown>): void {
    const request = message.request;
    const requestId = typeof message.request_id === "string" ? message.request_id : "";
    if (!isRecord(request) || requestId === "") {
      return;
    }
    if (request.subtype !== "can_use_tool") {
      // 不支持的控制请求回错误，免得 CLI 干等
      write({
        type: "control_response",
        response: {
          subtype: "error",
          request_id: requestId,
          error: `unsupported control request: ${String(request.subtype ?? "")}`,
        },
      });
      return;
    }
    const input = isRecord(request.input) ? request.input : {};
    pendingApprovals.set(requestId, { input });
    const toolName =
      typeof request.tool_name === "string" && request.tool_name !== "" ? request.tool_name : "工具";
    const description = typeof request.description === "string" ? request.description.trim() : "";
    const inputJson = JSON.stringify(input);
    const detailParts: string[] = [];
    if (description !== "") {
      detailParts.push(description);
    }
    if (inputJson !== "{}") {
      detailParts.push(inputJson.slice(0, 4000));
    }
    const detail = detailParts.join("\n");
    const callId =
      typeof request.tool_use_id === "string" && request.tool_use_id !== ""
        ? request.tool_use_id
        : undefined;
    callbacks.onEvent(
      {
        kind: "approval_request",
        request_id: requestId,
        title: `${toolName} 需要授权`,
        ...(detail === "" ? {} : { detail }),
        ...(callId === undefined ? {} : { call_id: callId }),
      },
      message,
    );
  }

  function handleResult(message: Record<string, unknown>): void {
    turnActive = false;
    const subtype = typeof message.subtype === "string" ? message.subtype : "";
    const isError = message.is_error === true;
    const terminalReason =
      typeof message.terminal_reason === "string" ? message.terminal_reason : "";
    if (subtype === "success" && !isError) {
      callbacks.onEvent({ kind: "turn_outcome", outcome: "success" }, message);
      return;
    }
    if (/cancel|interrupt/i.test(subtype) || /cancel|interrupt/i.test(terminalReason)) {
      callbacks.onEvent({ kind: "turn_outcome", outcome: "cancelled" }, message);
      return;
    }
    const reason =
      typeof message.result === "string" && message.result !== ""
        ? message.result
        : subtype !== ""
          ? `后端轮次失败：${subtype}`
          : "后端轮次失败";
    callbacks.onEvent(
      { kind: "turn_outcome", outcome: "error", error: reason.slice(0, 1000) },
      message,
    );
  }

  function handleMessage(message: Record<string, unknown>): void {
    switch (message.type) {
      case "system":
        if (
          message.subtype === "init" &&
          typeof message.session_id === "string" &&
          message.session_id !== ""
        ) {
          sessionId = message.session_id;
          callbacks.onSessionId(sessionId);
        }
        return;
      case "assistant":
        handleAssistant(message);
        return;
      case "user":
        handleUser(message);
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

  readJsonLines(child, handleMessage);

  function finish(code: number | null, signal: NodeJS.Signals | null): void {
    if (finished) {
      return;
    }
    finished = true;
    turnActive = false;
    pendingApprovals.clear();
    callbacks.onExit({ code, signal });
  }
  child.on("error", () => finish(null, null));
  child.on("close", (code, signal) => finish(code, signal));

  return {
    adoptsPresetSessionId: true,

    sendMessage(content) {
      const sent = write({
        type: "user",
        message: { role: "user", content },
        parent_tool_use_id: null,
        session_id: sessionId,
      });
      if (!sent) {
        throw new Error("后端进程未就绪");
      }
      turnActive = true;
    },

    respondApproval(requestId, decision: SessionDecision) {
      const pending = pendingApprovals.get(requestId);
      if (pending === undefined) {
        return false;
      }
      pendingApprovals.delete(requestId);
      const response =
        decision === "allow" || decision === "allow_all"
          ? { behavior: "allow", updatedInput: pending.input }
          : { behavior: "deny", message: decision === "cancel" ? "已取消" : "已拒绝" };
      return write({
        type: "control_response",
        response: { subtype: "success", request_id: requestId, response },
      });
    },

    busy() {
      return turnActive || pendingApprovals.size > 0;
    },

    kill() {
      terminateChild(child, () => finished);
    },
  };
}
