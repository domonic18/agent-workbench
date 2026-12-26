import { buildEntry, entryProblems, isCount } from "./usage-record.js";

// 旧中心化裁决:宿主合成消息不带真实计费,不入账。
const SYNTHETIC_MODEL = "<synthetic>";

function lastUsageChunk(stream) {
  if (!Array.isArray(stream)) return undefined;
  for (let index = stream.length - 1; index >= 0; index -= 1) {
    const record = stream[index];
    if (record?.type === "chunk" && record.chunk?.type === "usage") return record.chunk.usage;
  }
  return undefined;
}

function usageProblems(usage) {
  if (usage === null || typeof usage !== "object" || Array.isArray(usage)) return ["usage 不是对象"];
  const problems = [];
  if (!isCount(usage.inputTokens)) problems.push("inputTokens 须为非负安全整数");
  if (!isCount(usage.outputTokens)) problems.push("outputTokens 须为非负安全整数");
  if (usage.cacheReadTokens !== undefined && !isCount(usage.cacheReadTokens)) {
    problems.push("cacheReadTokens 须为非负安全整数");
  }
  if (usage.cacheWriteTokens !== undefined && !isCount(usage.cacheWriteTokens)) {
    problems.push("cacheWriteTokens 须为非负安全整数");
  }
  if (usage.reasoningTokens !== undefined) {
    if (!isCount(usage.reasoningTokens)) problems.push("reasoningTokens 须为非负安全整数");
    else if (isCount(usage.outputTokens) && usage.reasoningTokens > usage.outputTokens) {
      problems.push("reasoningTokens 不能大于 outputTokens");
    }
  }
  return problems;
}

function usageOf(event) {
  if (event.type === "assistant/message") {
    return event.data?.usage ?? lastUsageChunk(event.data?.stream);
  }
  if (event.type === "assistant/attempt") return lastUsageChunk(event.data?.stream);
  return undefined;
}

function routeOf(event) {
  if (event.type !== "assistant/message") return {};
  const source = event.data?.message?.source;
  if (typeof source?.provider !== "string" || source.provider === "") return {};
  if (typeof source.model !== "string" || source.model === "") return {};
  return { provider: source.provider, model: source.model };
}

export function classifyEvent(sessionId, event) {
  if (event === null || typeof event !== "object") return { status: "ignore" };
  if (event.type !== "assistant/message" && event.type !== "assistant/attempt") {
    return { status: "ignore" };
  }
  const usage = usageOf(event);
  if (usage === undefined) return { status: "ignore" };
  const route = routeOf(event);
  if (route.model === SYNTHETIC_MODEL) return { status: "ignore" };
  const problems = usageProblems(usage);
  if (problems.length > 0) return { status: "invalid", reason: problems.join("; ") };
  const at = typeof event.time === "number" && Number.isFinite(event.time) ? new Date(event.time) : undefined;
  if (at === undefined || Number.isNaN(at.getTime())) {
    return { status: "invalid", reason: "event.time 须为毫秒时间戳" };
  }
  const entry = buildEntry({
    at: at.toISOString(),
    sessionId,
    seq: event.seq,
    turn: event.data.turn,
    step: event.data.step,
    ...route,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: usage.cacheReadTokens ?? 0,
    cacheWriteTokens: usage.cacheWriteTokens ?? 0,
    ...(usage.reasoningTokens === undefined ? {} : { reasoningTokens: usage.reasoningTokens }),
    ...(event.type === "assistant/message" && event.data.interrupted === true ? { interrupted: true } : {}),
  });
  const entryProblemsList = entryProblems(entry);
  if (entryProblemsList.length > 0) return { status: "invalid", reason: entryProblemsList.join("; ") };
  return { status: "record", entry };
}
