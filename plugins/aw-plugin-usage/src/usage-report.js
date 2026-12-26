import { costOf, priceOf } from "./pricing.js";
import { createUsageStats } from "./usage-ledger.js";

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function isText(value) {
  return typeof value === "string" && value.length > 0;
}

export function normalizeFilter(filter) {
  const normalized = {};
  if (filter === null || typeof filter !== "object") return normalized;
  if (isFiniteNumber(filter.sinceMs)) normalized.sinceMs = filter.sinceMs;
  if (isFiniteNumber(filter.untilMs)) normalized.untilMs = filter.untilMs;
  if (isText(filter.sessionId)) normalized.sessionId = filter.sessionId;
  if (isText(filter.provider)) normalized.provider = filter.provider;
  if (isText(filter.model)) normalized.model = filter.model;
  return normalized;
}

function matches(entry, filter) {
  if (filter.sinceMs !== undefined || filter.untilMs !== undefined) {
    const atMs = Date.parse(entry.at);
    if (filter.sinceMs !== undefined && atMs < filter.sinceMs) return false;
    if (filter.untilMs !== undefined && atMs > filter.untilMs) return false;
  }
  if (filter.sessionId !== undefined && entry.sessionId !== filter.sessionId) return false;
  if (filter.provider !== undefined && entry.provider !== filter.provider) return false;
  if (filter.model !== undefined && entry.model !== filter.model) return false;
  return true;
}

function createBucket() {
  return {
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
    costUsd: 0,
    unpricedRequests: 0,
    unpricedTokens: 0,
  };
}

function accumulate(bucket, entry, price) {
  bucket.requests += 1;
  bucket.inputTokens += entry.inputTokens;
  bucket.outputTokens += entry.outputTokens;
  bucket.cacheReadTokens += entry.cacheReadTokens;
  bucket.cacheWriteTokens += entry.cacheWriteTokens;
  bucket.totalTokens += entry.totalTokens;
  if (price === undefined) {
    bucket.unpricedRequests += 1;
    bucket.unpricedTokens += entry.totalTokens;
  } else {
    bucket.costUsd += costOf(price, entry);
  }
}

function addToGroup(groups, groupKey, seed, entry, price) {
  let group = groups.get(groupKey);
  if (group === undefined) {
    group = { ...seed, ...createBucket() };
    groups.set(groupKey, group);
  }
  accumulate(group, entry, price);
}

function compareText(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function compareTokensDesc(a, b) {
  return b.totalTokens - a.totalTokens;
}

function sortedValues(groups, compare) {
  return [...groups.values()].sort(compare);
}

export function buildReport({ entries = [], pricing = [], filter, stats } = {}) {
  const normalized = normalizeFilter(filter);
  const totals = createBucket();
  const byModel = new Map();
  const bySession = new Map();
  const byDay = new Map();

  for (const entry of entries) {
    if (!matches(entry, normalized)) continue;
    const price = priceOf(pricing, entry);
    accumulate(totals, entry, price);
    addToGroup(
      byModel,
      JSON.stringify([entry.provider ?? null, entry.model ?? null]),
      { provider: entry.provider ?? null, model: entry.model ?? null },
      entry,
      price,
    );
    addToGroup(bySession, entry.sessionId, { sessionId: entry.sessionId }, entry, price);
    addToGroup(byDay, entry.at.slice(0, 10), { day: entry.at.slice(0, 10) }, entry, price);
  }

  return {
    filter: normalized,
    totals,
    byModel: sortedValues(byModel, (a, b) => {
      if (a.totalTokens !== b.totalTokens) return compareTokensDesc(a, b);
      return (
        compareText(a.provider ?? "", b.provider ?? "") ||
        compareText(a.model ?? "", b.model ?? "")
      );
    }),
    bySession: sortedValues(bySession, (a, b) => {
      if (a.totalTokens !== b.totalTokens) return compareTokensDesc(a, b);
      return compareText(a.sessionId, b.sessionId);
    }),
    byDay: sortedValues(byDay, (a, b) => compareText(a.day, b.day)),
    stats: { ...createUsageStats(), ...(stats ?? {}) },
  };
}
