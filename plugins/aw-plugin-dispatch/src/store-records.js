export const ITEM_STATES = ["pending", "running", "done", "failed", "cancelled"];
export const HOLD_REASONS = ["cwd_session_active", "dirty_worktree"];
export const MAX_TITLE = 200;
export const MAX_PROMPT = 20000;

const STATE_SET = new Set(ITEM_STATES);
const HOLD_SET = new Set(HOLD_REASONS);
const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const ITEM_KEYS = new Set([
  "id",
  "title",
  "prompt",
  "agentId",
  "workspaceId",
  "state",
  "holdReason",
  "heldAt",
  "conversationId",
  "error",
  "createdAt",
  "updatedAt",
]);

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isName(value) {
  return typeof value === "string" && value.length > 0;
}

function isIsoMs(value) {
  return typeof value === "string" && ISO_MS.test(value);
}

export function itemProblems(record) {
  if (!isRecord(record)) return ["工作项记录不是对象"];
  const problems = [];
  if (!isName(record.id)) problems.push("id 须为非空字符串");
  if (typeof record.title !== "string" || record.title.trim().length === 0 || record.title.length > MAX_TITLE) {
    problems.push(`title 须为 1-${MAX_TITLE} 字符`);
  }
  if (typeof record.prompt !== "string" || record.prompt.length === 0 || record.prompt.length > MAX_PROMPT) {
    problems.push(`prompt 须为 1-${MAX_PROMPT} 字符`);
  }
  if (!isName(record.agentId)) problems.push("agentId 须为非空字符串");
  if (!isName(record.workspaceId)) problems.push("workspaceId 须为非空字符串");
  if (!STATE_SET.has(record.state)) problems.push("state 不合法");
  if (record.holdReason !== undefined && !HOLD_SET.has(record.holdReason)) problems.push("holdReason 不合法");
  if (record.heldAt !== undefined && !isIsoMs(record.heldAt)) problems.push("heldAt 须为 ISO 毫秒时间");
  if (record.conversationId !== undefined && !isName(record.conversationId)) {
    problems.push("conversationId 须为非空字符串");
  }
  if (record.error !== undefined && !isName(record.error)) problems.push("error 须为非空字符串");
  if (!isIsoMs(record.createdAt)) problems.push("createdAt 须为 ISO 毫秒时间");
  if (!isIsoMs(record.updatedAt)) problems.push("updatedAt 须为 ISO 毫秒时间");
  for (const key of Object.keys(record)) {
    if (!ITEM_KEYS.has(key)) problems.push(`未知字段 ${key}`);
  }
  return problems;
}
