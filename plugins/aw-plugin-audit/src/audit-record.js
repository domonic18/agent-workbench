import { createHash } from "node:crypto";

const VERDICTS = new Set(["allow", "deny", "ask", "cancel"]);
const SOURCES = new Set(["policy", "downstream"]);
const RECORD_KEYS = new Set([
  "seq",
  "at",
  "callId",
  "tool",
  "verdict",
  "source",
  "rule",
  "reason",
  "sessionId",
  "argsHash",
]);
const RECORD_KEY_PATTERN = /^\d+$/;
const ARGS_HASH_PATTERN = /^[0-9a-f]{64}$/;
const ISO_MS_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const RECORD_KEY_WIDTH = 12;

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    const sorted = {};
    for (const key of Object.keys(value).sort()) sorted[key] = canonicalize(value[key]);
    return sorted;
  }
  return value;
}

// 键序无关:同参数不同键序得到同一哈希;审计只存这个哈希,不落原文参数。
export function hashArguments(args) {
  const text = JSON.stringify(canonicalize(args ?? null));
  return createHash("sha256").update(text).digest("hex");
}

export function recordKey(seq) {
  return String(seq).padStart(RECORD_KEY_WIDTH, "0");
}

export function isRecordKey(key) {
  return RECORD_KEY_PATTERN.test(key);
}

export function maxSeq(keys) {
  let max = 0;
  for (const key of keys) {
    if (!isRecordKey(key)) continue;
    const seq = Number(key);
    if (seq > max) max = seq;
  }
  return max;
}

export function buildRecord({
  seq,
  at,
  callId,
  tool,
  verdict,
  source,
  rule,
  reason,
  sessionId,
  argsHash,
}) {
  const record = { seq, at, callId, tool, verdict, source };
  if (rule !== undefined) record.rule = rule;
  if (reason !== undefined) record.reason = reason;
  if (sessionId !== undefined) record.sessionId = sessionId;
  record.argsHash = argsHash;
  return record;
}

export function recordProblems(record) {
  if (record === null || typeof record !== "object" || Array.isArray(record)) return ["记录不是对象"];
  const problems = [];
  if (!Number.isInteger(record.seq) || record.seq < 1) problems.push("seq 须为正整数");
  if (typeof record.at !== "string" || !ISO_MS_PATTERN.test(record.at)) problems.push("at 须为 ISO 毫秒时间");
  if (typeof record.callId !== "string" || record.callId === "") problems.push("callId 须为非空字符串");
  if (typeof record.tool !== "string" || record.tool === "") problems.push("tool 须为非空字符串");
  if (!VERDICTS.has(record.verdict)) problems.push("verdict 不合法");
  if (!SOURCES.has(record.source)) problems.push("source 不合法");
  if (record.rule !== undefined && typeof record.rule !== "string") problems.push("rule 须为字符串");
  if (record.reason !== undefined && typeof record.reason !== "string") problems.push("reason 须为字符串");
  if (record.sessionId !== undefined && typeof record.sessionId !== "string") {
    problems.push("sessionId 须为字符串");
  }
  if (typeof record.argsHash !== "string" || !ARGS_HASH_PATTERN.test(record.argsHash)) {
    problems.push("argsHash 须为 sha256 hex");
  }
  for (const key of Object.keys(record)) {
    if (!RECORD_KEYS.has(key)) problems.push(`未知字段 ${key}`);
  }
  return problems;
}

export function assertRecord(record) {
  const problems = recordProblems(record);
  if (problems.length > 0) throw new Error(`审计记录不合法:${problems.join("; ")}`);
  return record;
}
