/**
 * Codex app-server 协议归一化的纯函数部分（宿主形态，Batch 3）。
 *
 * 只把 `codex app-server` 的条目 / 权限请求 / 旧版事件翻译成 HostedEvent 的零件，
 * 不碰进程与状态机（留在 codex-backend.ts）。
 */
import type { SessionDecision } from "../../../src/shared/constants.js";
import type { HostedEvent } from "../../../src/shared/hosted-wire.js";
import { isRecord } from "./stdio.js";
import { asString, capped, compactJson } from "./text.js";

export type ApprovalEvent = Extract<HostedEvent, { kind: "approval_request" }>;

function commandText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => String(item)).join(" ");
  }
  return "";
}

function textBlocks(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (!Array.isArray(value)) {
    return "";
  }
  return value
    .map((entry) => (isRecord(entry) ? asString(entry.text) : asString(entry)))
    .join("");
}

export function itemCallId(item: Record<string, unknown>): string {
  return asString(item.id) || asString(item.itemId);
}

export interface ToolIntro {
  callId: string;
  name: string;
  args: string;
}

export function itemToolIntro(item: Record<string, unknown>): ToolIntro | null {
  const callId = itemCallId(item);
  if (callId === "") {
    return null;
  }
  switch (asString(item.type)) {
    case "commandExecution": {
      const command = commandText(item.command);
      const cwd = asString(item.cwd);
      return {
        callId,
        name: "shell",
        args: compactJson({ command, ...(cwd === "" ? {} : { cwd }) }),
      };
    }
    case "fileChange":
      return { callId, name: "apply_patch", args: compactJson({ changes: item.changes ?? [] }) };
    case "mcpToolCall": {
      const server = asString(item.server);
      const tool = asString(item.tool);
      return {
        callId,
        name: server !== "" ? `${server}.${tool}` : tool || "mcp_tool",
        args: compactJson(item.arguments ?? {}),
      };
    }
    case "webSearch":
      return { callId, name: "web_search", args: compactJson({ query: item.query ?? "" }) };
    default:
      return null;
  }
}

export interface ItemResult {
  content: string;
  isError: boolean;
}

export function itemResultContent(item: Record<string, unknown>): ItemResult {
  const status = asString(item.status);
  switch (asString(item.type)) {
    case "commandExecution": {
      const exitCode = typeof item.exitCode === "number" ? item.exitCode : null;
      const output =
        asString(item.aggregatedOutput) || asString(item.output) || asString(item.stdout);
      const content =
        output !== "" ? output : exitCode === null ? "命令已结束" : `exit ${exitCode}`;
      const failed =
        status === "failed" ||
        status === "declined" ||
        status === "interrupted" ||
        (exitCode !== null && exitCode !== 0) ||
        item.isError === true;
      return { content: capped(content), isError: failed };
    }
    case "fileChange": {
      const failed = status === "failed" || status === "declined" || item.isError === true;
      const changes = Array.isArray(item.changes) ? item.changes : [];
      const paths = changes
        .map((change) => asString(isRecord(change) ? change.path : change))
        .filter((path) => path !== "");
      const content =
        paths.length > 0 ? capped(paths.join("\n")) : failed ? "文件修改失败" : "文件已修改";
      return { content, isError: failed };
    }
    case "mcpToolCall": {
      const error = isRecord(item.error) ? asString(item.error.message) : "";
      const failed = error !== "" || item.isError === true;
      const content =
        error !== ""
          ? error
          : item.result === undefined
            ? failed
              ? "工具调用失败"
              : "工具调用完成"
            : compactJson(item.result, 2000);
      return { content: capped(content), isError: failed };
    }
    default: {
      return { content: capped(compactJson(item, 2000)), isError: item.isError === true };
    }
  }
}

/** 条目完成时的兜底文本（流式增量没到过才用） */
export function itemMessageText(item: Record<string, unknown>): string {
  if (asString(item.type) === "reasoning") {
    return `${textBlocks(item.summary)}${textBlocks(item.content)}`;
  }
  return textBlocks(item.content) || asString(item.text);
}

export interface ApprovalSpec {
  legacy: boolean;
  event: Omit<ApprovalEvent, "request_id">;
}

export function approvalSpec(method: string, params: Record<string, unknown>): ApprovalSpec | null {
  const callId = asString(params.callId) || asString(params.itemId);
  const reason = asString(params.reason).trim();
  const build = (legacy: boolean, title: string, detailParts: string[]): ApprovalSpec => {
    const detail = capped(detailParts.filter((part) => part !== "").join("\n"));
    return {
      legacy,
      event: {
        kind: "approval_request",
        title,
        ...(detail === "" ? {} : { detail }),
        ...(callId === "" ? {} : { call_id: callId }),
      },
    };
  };
  if (method === "item/commandExecution/requestApproval" || method === "execCommandApproval") {
    const command = commandText(params.command);
    const cwd = asString(params.cwd);
    return build(method === "execCommandApproval", "执行命令需要授权", [
      command === "" ? "" : `命令：${command}`,
      cwd === "" ? "" : `目录：${cwd}`,
      reason,
    ]);
  }
  if (method === "item/fileChange/requestApproval" || method === "applyPatchApproval") {
    const changes = params.fileChanges;
    const paths = isRecord(changes) ? Object.keys(changes) : [];
    return build(method === "applyPatchApproval", "修改文件需要授权", [
      paths.length === 0 ? "" : `文件：${paths.join(", ")}`,
      reason,
    ]);
  }
  if (method === "item/permissions/requestApproval") {
    return build(false, "申请额外权限", [
      params.permissions === undefined ? "" : compactJson(params.permissions, 2000),
      reason,
    ]);
  }
  return null;
}

export function approvalResult(legacy: boolean, decision: SessionDecision): string {
  if (legacy) {
    const table: Record<SessionDecision, string> = {
      allow: "approved",
      allow_all: "approved_for_session",
      deny: "denied",
      cancel: "abort",
    };
    return table[decision];
  }
  const table: Record<SessionDecision, string> = {
    allow: "accept",
    allow_all: "acceptForSession",
    deny: "decline",
    cancel: "cancel",
  };
  return table[decision];
}

export type LegacyEvent =
  | { kind: "text"; text: string; fallback?: true }
  | { kind: "reasoning"; text: string }
  | { kind: "tool_start"; callId: string; name: string; args: string }
  | { kind: "tool_result"; callId: string; content: string; isError: boolean }
  | { kind: "outcome"; status: "completed" | "interrupted" };

/** 旧版 `codex/event` 通知（params.msg）→ 与 v2 条目同口径的归一化片 */
export function normalizeLegacyEvent(msg: Record<string, unknown>): LegacyEvent[] {
  const type = asString(msg.type);
  const callId = asString(msg.call_id) || asString(msg.callId);
  if (type === "agent_message_delta") {
    const text = asString(msg.delta);
    return text === "" ? [] : [{ kind: "text", text }];
  }
  if (type === "agent_message") {
    const text = asString(msg.message);
    return text === "" ? [] : [{ kind: "text", text, fallback: true }];
  }
  if (type === "agent_reasoning_delta" || type === "agent_reasoning") {
    const text = asString(msg.delta) || asString(msg.text);
    return text === "" ? [] : [{ kind: "reasoning", text }];
  }
  if (type === "exec_command_begin" && callId !== "") {
    return [
      {
        kind: "tool_start",
        callId,
        name: "shell",
        args: compactJson({ command: commandText(msg.command) }),
      },
    ];
  }
  if (type === "exec_command_end" && callId !== "") {
    const exitCode =
      typeof msg.exit_code === "number"
        ? msg.exit_code
        : typeof msg.exitCode === "number"
          ? msg.exitCode
          : null;
    const output =
      asString(msg.aggregated_output) || asString(msg.aggregatedOutput) || asString(msg.stdout);
    const content = output !== "" ? output : exitCode === null ? "命令已结束" : `exit ${exitCode}`;
    return [
      {
        kind: "tool_result",
        callId,
        content: capped(content),
        isError: exitCode !== null && exitCode !== 0,
      },
    ];
  }
  if (type === "task_complete") {
    return [{ kind: "outcome", status: "completed" }];
  }
  if (type === "turn_aborted") {
    return [{ kind: "outcome", status: "interrupted" }];
  }
  return [];
}
