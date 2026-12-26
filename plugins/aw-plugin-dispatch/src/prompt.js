import { MAX_PROMPT, MAX_TITLE } from "./store-records.js";

const MAX_ERROR = 500;
const AUTO_TITLE_LENGTH = 60;

function truncate(text, limit) {
  const value = String(text ?? "");
  return value.length > limit ? `${value.slice(0, limit)}…` : value;
}

function firstLine(text, limit) {
  const value = String(text ?? "").trim();
  const line = value.split(/\r?\n/).find((part) => part.trim().length > 0) ?? "";
  return truncate(line.trim(), limit);
}

function nonEmpty(value) {
  return typeof value === "string" && value.trim().length > 0;
}

export function normalizeItemInput(input) {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return { error: "请求体须为对象" };
  const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
  if (prompt.length === 0) return { error: "缺少 prompt" };
  if (prompt.length > MAX_PROMPT) return { error: "prompt 过长" };
  const rawTitle = typeof input.title === "string" ? input.title.trim() : "";
  const title = rawTitle.length > 0 ? rawTitle : firstLine(prompt, AUTO_TITLE_LENGTH) || "未命名工作项";
  if (title.length > MAX_TITLE) return { error: `标题须为 1-${MAX_TITLE} 字符` };
  if (!nonEmpty(input.agentId)) return { error: "缺少 agentId" };
  if (!nonEmpty(input.workspaceId)) return { error: "缺少 workspaceId" };
  return {
    value: {
      title,
      prompt,
      agentId: input.agentId,
      workspaceId: input.workspaceId,
    },
  };
}

export function normalizeError(error) {
  const text = typeof error === "string" && error.length > 0 ? error : "未知错误";
  return truncate(text, MAX_ERROR);
}
