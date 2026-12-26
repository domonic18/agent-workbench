import { createHash } from "node:crypto";

const ENTRY_KEYS = new Set([
  "at",
  "sessionId",
  "seq",
  "turn",
  "step",
  "provider",
  "model",
  "inputTokens",
  "outputTokens",
  "cacheReadTokens",
  "cacheWriteTokens",
  "reasoningTokens",
  "totalTokens",
  "interrupted",
]);
const ISO_MS_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const DEFAULT_TAIL_LIMIT = 20;
const MAX_TAIL_LIMIT = 100;

export function isCount(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isName(value) {
  return typeof value === "string" && value.length > 0;
}

// 确定性键 = 幂等:同一会话事件重放只落一条。
export function entryKey(sessionId, seq) {
  return createHash("sha256").update(`aw-usage\n${sessionId}\n${seq}`).digest("hex");
}

export function clampTailLimit(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_TAIL_LIMIT;
  return Math.min(MAX_TAIL_LIMIT, Math.max(1, Math.trunc(value)));
}

export function buildEntry({
  at,
  sessionId,
  seq,
  turn,
  step,
  provider,
  model,
  inputTokens,
  outputTokens,
  cacheReadTokens = 0,
  cacheWriteTokens = 0,
  reasoningTokens,
  interrupted,
}) {
  const entry = { at, sessionId, seq, turn, step };
  if (provider !== undefined) entry.provider = provider;
  if (model !== undefined) entry.model = model;
  entry.inputTokens = inputTokens;
  entry.outputTokens = outputTokens;
  entry.cacheReadTokens = cacheReadTokens;
  entry.cacheWriteTokens = cacheWriteTokens;
  if (reasoningTokens !== undefined) entry.reasoningTokens = reasoningTokens;
  entry.totalTokens = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
  if (interrupted === true) entry.interrupted = true;
  return entry;
}

export function entryProblems(entry) {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return ["记录不是对象"];
  const problems = [];
  if (typeof entry.at !== "string" || !ISO_MS_PATTERN.test(entry.at)) problems.push("at 须为 ISO 毫秒时间");
  if (!isName(entry.sessionId)) problems.push("sessionId 须为非空字符串");
  if (!isCount(entry.seq)) problems.push("seq 须为非负整数");
  if (!isCount(entry.turn)) problems.push("turn 须为非负整数");
  if (!isCount(entry.step)) problems.push("step 须为非负整数");
  if ((entry.provider === undefined) !== (entry.model === undefined)) {
    problems.push("provider 与 model 须成对出现");
  }
  if (entry.provider !== undefined && !isName(entry.provider)) problems.push("provider 须为非空字符串");
  if (entry.model !== undefined && !isName(entry.model)) problems.push("model 须为非空字符串");
  if (!isCount(entry.inputTokens)) problems.push("inputTokens 须为非负整数");
  if (!isCount(entry.outputTokens)) problems.push("outputTokens 须为非负整数");
  if (!isCount(entry.cacheReadTokens)) problems.push("cacheReadTokens 须为非负整数");
  if (!isCount(entry.cacheWriteTokens)) problems.push("cacheWriteTokens 须为非负整数");
  if (entry.reasoningTokens !== undefined && !isCount(entry.reasoningTokens)) {
    problems.push("reasoningTokens 须为非负整数");
  }
  if (!isCount(entry.totalTokens)) {
    problems.push("totalTokens 须为非负整数");
  } else if (
    isCount(entry.inputTokens) &&
    isCount(entry.outputTokens) &&
    isCount(entry.cacheReadTokens) &&
    isCount(entry.cacheWriteTokens) &&
    entry.totalTokens !== entry.inputTokens + entry.outputTokens + entry.cacheReadTokens + entry.cacheWriteTokens
  ) {
    problems.push("totalTokens 须等于四维之和");
  }
  if (entry.interrupted !== undefined && entry.interrupted !== true) {
    problems.push("interrupted 只允许为 true");
  }
  for (const key of Object.keys(entry)) {
    if (!ENTRY_KEYS.has(key)) problems.push(`未知字段 ${key}`);
  }
  return problems;
}

export function assertEntry(entry) {
  const problems = entryProblems(entry);
  if (problems.length > 0) throw new Error(`用量记录不合法:${problems.join("; ")}`);
  return entry;
}
