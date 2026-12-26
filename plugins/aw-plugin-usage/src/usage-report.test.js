import { describe, expect, it } from "vitest";
import { buildEntry } from "./usage-record.js";
import { buildReport, normalizeFilter } from "./usage-report.js";

const PRICING = [{ provider: "probe", model: "probe-model", input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.5 }];
const STATS = { stored: 4, duplicates: 1, invalid: 2, errors: 3 };

const ENTRIES = [
  buildEntry({
    at: "2026-12-26T01:00:00.000Z",
    sessionId: "s1",
    seq: 1,
    turn: 1,
    step: 1,
    provider: "probe",
    model: "probe-model",
    inputTokens: 100,
    outputTokens: 20,
    cacheReadTokens: 30,
    cacheWriteTokens: 10,
  }),
  buildEntry({
    at: "2026-12-26T02:00:00.000Z",
    sessionId: "s1",
    seq: 2,
    turn: 1,
    step: 2,
    provider: "probe",
    model: "probe-model",
    inputTokens: 40,
    outputTokens: 5,
    cacheReadTokens: 2,
    cacheWriteTokens: 0,
  }),
  buildEntry({
    at: "2026-12-26T03:00:00.000Z",
    sessionId: "s2",
    seq: 1,
    turn: 1,
    step: 1,
    inputTokens: 5,
    outputTokens: 1,
  }),
  buildEntry({
    at: "2026-12-27T00:00:00.000Z",
    sessionId: "s2",
    seq: 2,
    turn: 1,
    step: 2,
    provider: "other",
    model: "other-model",
    inputTokens: 10,
    outputTokens: 10,
  }),
];

describe("normalizeFilter", () => {
  it("只保留合法字段,非法类型与空串忽略", () => {
    expect(normalizeFilter({ sinceMs: 1, untilMs: 2, sessionId: "s", provider: "p", model: "m" })).toEqual({
      sinceMs: 1,
      untilMs: 2,
      sessionId: "s",
      provider: "p",
      model: "m",
    });
    expect(normalizeFilter({ sinceMs: "x", untilMs: Number.NaN, sessionId: "", provider: 5, model: null })).toEqual({});
    expect(normalizeFilter(null)).toEqual({});
    expect(normalizeFilter(undefined)).toEqual({});
  });
});

describe("buildReport", () => {
  it("空台账返回全零 totals、空分组与零 stats", () => {
    const report = buildReport();
    expect(report.filter).toEqual({});
    expect(report.totals).toEqual({
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 0,
      costUsd: 0,
      unpricedRequests: 0,
      unpricedTokens: 0,
    });
    expect(report.byModel).toEqual([]);
    expect(report.bySession).toEqual([]);
    expect(report.byDay).toEqual([]);
    expect(report.stats).toEqual({ stored: 0, duplicates: 0, invalid: 0, errors: 0 });
  });

  it("汇总 totals:四维、已计价成本与未计价计数分列", () => {
    const { totals } = buildReport({ entries: ENTRIES, pricing: PRICING, stats: STATS });
    expect(totals).toEqual({
      requests: 4,
      inputTokens: 155,
      outputTokens: 36,
      cacheReadTokens: 32,
      cacheWriteTokens: 10,
      totalTokens: 233,
      costUsd: expect.closeTo((148 + 50.2) / 1_000_000, 15),
      unpricedRequests: 2,
      unpricedTokens: 26,
    });
  });

  it("byModel 按总 token 降序,无 route 归 null/null,未计价单列", () => {
    const { byModel } = buildReport({ entries: ENTRIES, pricing: PRICING });
    expect(byModel.map((group) => [group.provider, group.model, group.requests, group.totalTokens])).toEqual([
      ["probe", "probe-model", 2, 207],
      ["other", "other-model", 1, 20],
      [null, null, 1, 6],
    ]);
    expect(byModel[0].costUsd).toBeCloseTo((148 + 50.2) / 1_000_000, 15);
    expect(byModel[0].unpricedRequests).toBe(0);
    expect(byModel[1]).toMatchObject({ costUsd: 0, unpricedRequests: 1, unpricedTokens: 20 });
    expect(byModel[2]).toMatchObject({ costUsd: 0, unpricedRequests: 1, unpricedTokens: 6 });
  });

  it("同总 token 的 byModel 按 provider/model 升序", () => {
    const tie = [
      buildEntry({ at: "2026-12-26T00:00:00.000Z", sessionId: "s", seq: 1, turn: 1, step: 1, provider: "b", model: "m", inputTokens: 5, outputTokens: 1 }),
      buildEntry({ at: "2026-12-26T00:00:01.000Z", sessionId: "s", seq: 2, turn: 1, step: 2, provider: "a", model: "m", inputTokens: 5, outputTokens: 1 }),
    ];
    const { byModel } = buildReport({ entries: tie });
    expect(byModel.map((group) => group.provider)).toEqual(["a", "b"]);
  });

  it("bySession 按总 token 降序、同值按 sessionId 升序", () => {
    const { bySession } = buildReport({ entries: ENTRIES, pricing: PRICING });
    expect(bySession.map((group) => [group.sessionId, group.requests, group.totalTokens])).toEqual([
      ["s1", 2, 207],
      ["s2", 2, 26],
    ]);
    expect(bySession[0].costUsd).toBeCloseTo((148 + 50.2) / 1_000_000, 15);
    expect(bySession[1]).toMatchObject({ costUsd: 0, unpricedRequests: 2, unpricedTokens: 26 });
  });

  it("byDay 按 UTC 日分组并升序", () => {
    const { byDay } = buildReport({ entries: ENTRIES, pricing: PRICING });
    expect(byDay.map((group) => [group.day, group.requests, group.totalTokens])).toEqual([
      ["2026-12-26", 3, 213],
      ["2026-12-27", 1, 20],
    ]);
    expect(byDay[0].costUsd).toBeCloseTo((148 + 50.2) / 1_000_000, 15);
  });

  it("时间与字段筛选生效,filter 回显规范化后的值", () => {
    const since = buildReport({ entries: ENTRIES, pricing: PRICING, filter: { sinceMs: Date.parse("2026-12-26T02:00:00.000Z") } });
    expect(since.filter).toEqual({ sinceMs: Date.parse("2026-12-26T02:00:00.000Z") });
    expect(since.totals.requests).toBe(3);
    expect(since.byDay.map((group) => group.day)).toEqual(["2026-12-26", "2026-12-27"]);

    const until = buildReport({ entries: ENTRIES, filter: { untilMs: Date.parse("2026-12-26T01:00:00.000Z") } });
    expect(until.totals.requests).toBe(1);
    expect(until.totals.inputTokens).toBe(100);

    expect(buildReport({ entries: ENTRIES, filter: { sessionId: "s2" } }).totals.requests).toBe(2);
    expect(buildReport({ entries: ENTRIES, filter: { provider: "probe" } }).totals.requests).toBe(2);
    const otherModel = buildReport({ entries: ENTRIES, filter: { model: "other-model" } });
    expect(otherModel.totals.requests).toBe(1);
    expect(otherModel.bySession.map((group) => group.sessionId)).toEqual(["s2"]);

    const combined = buildReport({
      entries: ENTRIES,
      filter: { sessionId: "s2", sinceMs: Date.parse("2026-12-26T02:30:00.000Z") },
    });
    expect(combined.totals.requests).toBe(2);
  });

  it("无命中筛选返回全零与空分组,筛选不改变 stats", () => {
    const report = buildReport({
      entries: ENTRIES,
      pricing: PRICING,
      filter: { sessionId: "nope" },
      stats: STATS,
    });
    expect(report.totals.requests).toBe(0);
    expect(report.byModel).toEqual([]);
    expect(report.stats).toEqual(STATS);
  });

  it("空价表全部未计价,成本为零", () => {
    const { totals } = buildReport({ entries: ENTRIES, pricing: [] });
    expect(totals.costUsd).toBe(0);
    expect(totals.unpricedRequests).toBe(4);
    expect(totals.unpricedTokens).toBe(233);
  });
});
