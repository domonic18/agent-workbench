import { describe, expect, it } from "vitest";
import { costOf, matchPrice, priceOf } from "./pricing.js";

const PRICE = { provider: "probe", model: "probe-model", input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.5 };
const ENTRY = { provider: "probe", model: "probe-model", inputTokens: 100, outputTokens: 20, cacheReadTokens: 30, cacheWriteTokens: 10 };

describe("matchPrice", () => {
  it("按序首个命中生效", () => {
    const specific = { ...PRICE, input: 9 };
    const generic = { model: "*", input: 1, output: 1, cacheRead: 0, cacheWrite: 0 };
    expect(matchPrice([specific, generic], "probe", "probe-model")).toBe(specific);
    expect(matchPrice([generic, specific], "probe", "probe-model")).toBe(generic);
  });

  it("provider 省略匹配任意,指定则不匹配其他 provider", () => {
    expect(matchPrice([PRICE], "probe", "probe-model")).toBe(PRICE);
    expect(matchPrice([PRICE], "other", "probe-model")).toBeUndefined();
    const anyProvider = { model: "probe-model", input: 1, output: 1, cacheRead: 0, cacheWrite: 0 };
    expect(matchPrice([anyProvider], "other", "probe-model")).toBe(anyProvider);
  });

  it('model "*" 通配,精确名字只匹配自己', () => {
    const wildcard = { model: "*", input: 1, output: 1, cacheRead: 0, cacheWrite: 0 };
    expect(matchPrice([wildcard], "probe", "anything")).toBe(wildcard);
    expect(matchPrice([PRICE], "probe", "other-model")).toBeUndefined();
  });

  it("无 route、空价表、非数组都得不到价格", () => {
    expect(matchPrice([PRICE], undefined, undefined)).toBeUndefined();
    expect(matchPrice([], "probe", "probe-model")).toBeUndefined();
    expect(matchPrice(undefined, "probe", "probe-model")).toBeUndefined();
  });
});

describe("priceOf", () => {
  it("用记录的 provider/model 取价;无 route 的记录无价", () => {
    expect(priceOf([PRICE], ENTRY)).toBe(PRICE);
    expect(priceOf([PRICE], { ...ENTRY, provider: undefined, model: undefined })).toBeUndefined();
  });
});

describe("costOf", () => {
  it("四维单价 USD / 1M tokens 求和;reasoningTokens 不另计", () => {
    expect(costOf(PRICE, ENTRY)).toBeCloseTo((100 * 1 + 20 * 2 + 30 * 0.1 + 10 * 0.5) / 1_000_000, 15);
    expect(costOf(PRICE, { ...ENTRY, reasoningTokens: 5 })).toBeCloseTo(costOf(PRICE, ENTRY), 15);
  });

  it("全零 token 成本为零,全零单价成本为零", () => {
    expect(costOf(PRICE, { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })).toBe(0);
    const free = { ...PRICE, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    expect(costOf(free, ENTRY)).toBe(0);
  });
});
