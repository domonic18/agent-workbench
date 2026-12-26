import { firstLine, summarize, truncate } from "../text.js";

const MAX_OUTPUT = 8000;

export const APPROVAL_METHODS = new Set([
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "item/permissions/requestApproval",
]);

export const APPROVAL_OPTIONS = [
  { id: "accept", label: "允许", kind: "allow_once" },
  { id: "acceptForSession", label: "本会话内允许", kind: "allow_always" },
  { id: "decline", label: "拒绝", kind: "deny" },
  { id: "cancel", label: "取消", kind: "deny" },
];

export function extractThreadId(result) {
  if (result === null || typeof result !== "object") return undefined;
  if (typeof result.threadId === "string" && result.threadId.length > 0) return result.threadId;
  if (typeof result.thread?.id === "string" && result.thread.id.length > 0) return result.thread.id;
  if (typeof result.id === "string" && result.id.length > 0) return result.id;
  return undefined;
}

export function codexThreadParams({ cwd, model, permissionMode } = {}) {
  const params = { cwd };
  if (typeof model === "string" && model.length > 0) params.model = model;
  const mode = typeof permissionMode === "string" && permissionMode.length > 0 ? permissionMode : "auto";
  if (mode === "read-only") {
    params.approvalPolicy = "never";
    params.sandbox = "read-only";
  } else if (mode === "full-access") {
    params.approvalPolicy = "never";
    params.sandbox = "danger-full-access";
  } else {
    params.approvalPolicy = "on-request";
    params.sandbox = "workspace-write";
  }
  return params;
}

export function normalizeQuestions(list) {
  if (!Array.isArray(list)) return [];
  const questions = [];
  list.forEach((raw, index) => {
    if (raw === null || typeof raw !== "object") return;
    const id = typeof raw.id === "string" && raw.id.length > 0 ? raw.id : `q${String(index)}`;
    const question = typeof raw.question === "string" ? raw.question : "";
    const options = Array.isArray(raw.options)
      ? raw.options
          .filter((option) => option !== null && typeof option === "object")
          .map((option) => ({
            label: String(option.label ?? option.id ?? ""),
            ...(typeof option.description === "string" && option.description.length > 0 ? { description: option.description } : {}),
          }))
      : [];
    questions.push({
      id,
      question,
      ...(typeof raw.header === "string" && raw.header.length > 0 ? { header: raw.header } : {}),
      ...(options.length > 0 ? { options } : {}),
    });
  });
  return questions;
}

export function buildAnswers(questions, input) {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return undefined;
  const answers = {};
  for (const question of questions) {
    const value = input[question.id];
    if (value === undefined) return undefined;
    const list = Array.isArray(value) ? value.filter((item) => typeof item === "string") : typeof value === "string" ? [value] : undefined;
    if (list === undefined) return undefined;
    answers[question.id] = { answers: list };
  }
  return answers;
}

export function reasoningText(item) {
  if (typeof item.text === "string") return item.text;
  if (typeof item.summary === "string") return item.summary;
  if (Array.isArray(item.summary)) {
    return item.summary
      .map((part) => (typeof part === "string" ? part : typeof part?.text === "string" ? part.text : ""))
      .filter((text) => text.length > 0)
      .join("\n");
  }
  return undefined;
}

export function toolStartMeta(item) {
  const type = typeof item.type === "string" ? item.type : "unknown";
  if (type === "commandExecution") {
    const command = typeof item.command === "string" ? item.command : summarize(item.command);
    return {
      toolName: type,
      title: firstLine(command, 80) || "command",
      status: "running",
      ...(command.length > 0 ? { input: truncate(command, 2000) } : {}),
    };
  }
  if (type === "mcpToolCall") {
    const title = [item.server, item.tool].filter((value) => typeof value === "string" && value.length > 0).join(".") || type;
    return { toolName: type, title, status: "running", input: summarize(item.arguments) };
  }
  if (type === "webSearch") {
    return { toolName: type, title: type, status: "running", input: summarize(item.query) };
  }
  if (type === "fileChange") {
    return { toolName: type, title: type, status: "running", input: summarize(item.changes ?? item) };
  }
  return { toolName: type, title: type, status: "running", input: summarize(item) };
}

export function toolPatch(item) {
  const type = typeof item.type === "string" ? item.type : "unknown";
  if (type === "commandExecution") {
    const failed = item.status === "failed" || (typeof item.exitCode === "number" && item.exitCode !== 0);
    const output = typeof item.aggregatedOutput === "string" ? item.aggregatedOutput : "";
    return {
      status: failed ? "failed" : "done",
      output: truncate(output, MAX_OUTPUT),
      ...(typeof item.exitCode === "number" ? { exitCode: item.exitCode } : {}),
    };
  }
  if (type === "mcpToolCall") {
    const failed = item.status === "failed" || item.error !== undefined;
    return { status: failed ? "failed" : "done", output: truncate(summarize(item.result ?? item.error ?? ""), MAX_OUTPUT) };
  }
  if (type === "fileChange") {
    return { status: item.status === "failed" ? "failed" : "done", output: truncate(summarize(item.changes ?? item), MAX_OUTPUT) };
  }
  const failed = item.status === "failed" || item.status === "declined" || item.error !== undefined;
  return { status: failed ? "failed" : "done", output: truncate(summarize(item.result ?? item.error ?? ""), MAX_OUTPUT) };
}
