import { createHash } from "node:crypto";
import { isAbsolute, normalize } from "node:path";
import { AGENT_KINDS } from "./config.js";

const HEX64 = /^[0-9a-f]{64}$/;
const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const CONVERSATION_STATUSES = new Set(["idle", "running", "error"]);
export const EVENT_TYPES = ["user-message", "turn-start", "turn-end", "item-start", "item-update", "item-final"];
const EVENT_TYPE_SET = new Set(EVENT_TYPES);
const WORKSPACE_KEYS = new Set(["id", "path", "name", "addedAt"]);
const CONVERSATION_KEYS = new Set([
  "id",
  "workspaceId",
  "agentId",
  "kind",
  "title",
  "createdAt",
  "updatedAt",
  "status",
  "agentSessionRef",
  "model",
  "permissionMode",
  "resolvedModel",
]);
const TRANSCRIPT_KEYS = new Set(["conversationId", "seq", "at", "event"]);

export function isCount(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isName(value) {
  return typeof value === "string" && value.length > 0;
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isIsoMs(value) {
  return typeof value === "string" && ISO_MS.test(value);
}

export function normalizeWorkspacePath(input) {
  if (typeof input !== "string" || input.length === 0 || input.includes("\0")) return undefined;
  if (!isAbsolute(input)) return undefined;
  const normalized = normalize(input);
  if (normalized.length > 1 && normalized.endsWith("/")) return normalized.slice(0, -1);
  return normalized;
}

export function workspaceId(path) {
  return createHash("sha256").update(`aw-agents\nworkspace\n${path}`).digest("hex");
}

export function transcriptKey(conversationId, seq) {
  return createHash("sha256").update(`aw-agents\n${conversationId}\n${seq}`).digest("hex");
}

export function workspaceName(path) {
  const trimmed = path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
  const index = trimmed.lastIndexOf("/");
  if (index < 0 || index === trimmed.length - 1) return trimmed || "/";
  return trimmed.slice(index + 1) || "/";
}

export function workspaceProblems(record) {
  if (!isRecord(record)) return ["工作区记录不是对象"];
  const problems = [];
  if (typeof record.id !== "string" || !HEX64.test(record.id)) problems.push("id 须为 64 位 hex");
  if (typeof record.path !== "string" || normalizeWorkspacePath(record.path) !== record.path) {
    problems.push("path 须为规范化绝对路径");
  }
  if (!isName(record.name)) problems.push("name 须为非空字符串");
  if (!isIsoMs(record.addedAt)) problems.push("addedAt 须为 ISO 毫秒时间");
  for (const key of Object.keys(record)) {
    if (!WORKSPACE_KEYS.has(key)) problems.push(`未知字段 ${key}`);
  }
  return problems;
}

export function conversationProblems(record) {
  if (!isRecord(record)) return ["对话记录不是对象"];
  const problems = [];
  if (!isName(record.id)) problems.push("id 须为非空字符串");
  if (typeof record.workspaceId !== "string" || !HEX64.test(record.workspaceId)) problems.push("workspaceId 须为 64 位 hex");
  if (!isName(record.agentId)) problems.push("agentId 须为非空字符串");
  if (!AGENT_KINDS.includes(record.kind)) problems.push("kind 不合法");
  if (typeof record.title !== "string") problems.push("title 须为字符串");
  if (!isIsoMs(record.createdAt)) problems.push("createdAt 须为 ISO 毫秒时间");
  if (!isIsoMs(record.updatedAt)) problems.push("updatedAt 须为 ISO 毫秒时间");
  if (!CONVERSATION_STATUSES.has(record.status)) problems.push("status 不合法");
  for (const key of ["agentSessionRef", "model", "permissionMode", "resolvedModel"]) {
    if (record[key] !== undefined && !isName(record[key])) problems.push(`${key} 须为非空字符串`);
  }
  for (const key of Object.keys(record)) {
    if (!CONVERSATION_KEYS.has(key)) problems.push(`未知字段 ${key}`);
  }
  return problems;
}

export function transcriptProblems(record) {
  if (!isRecord(record)) return ["事件记录不是对象"];
  const problems = [];
  if (!isName(record.conversationId)) problems.push("conversationId 须为非空字符串");
  if (!isCount(record.seq)) problems.push("seq 须为非负整数");
  if (!isIsoMs(record.at)) problems.push("at 须为 ISO 毫秒时间");
  if (!isRecord(record.event)) problems.push("event 须为对象");
  else if (!EVENT_TYPE_SET.has(record.event.type)) problems.push("event.type 不合法");
  for (const key of Object.keys(record)) {
    if (!TRANSCRIPT_KEYS.has(key)) problems.push(`未知字段 ${key}`);
  }
  return problems;
}
