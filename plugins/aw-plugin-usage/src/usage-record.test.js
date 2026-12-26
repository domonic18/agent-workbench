import { describe, expect, it } from "vitest";
import { assertEntry, buildEntry, clampTailLimit, entryKey, entryProblems } from "./usage-record.js";

const FIELDS = {
  at: "2026-12-26T00:00:00.000Z",
  sessionId: "session-1",
  seq: 3,
  turn: 1,
  step: 2,
  provider: "probe",
  model: "probe-model",
  inputTokens: 100,
  outputTokens: 20,
  cacheReadTokens: 30,
  cacheWriteTokens: 10,
};

describe("buildEntry", () => {
  it("计算四维之和为 totalTokens", () => {
    const entry = buildEntry(FIELDS);
    expect(entry.totalTokens).toBe(160);
    expect(entryProblems(entry)).toEqual([]);
  });

  it("缓存维度缺省补 0,可选字段缺省不写 undefined 键", () => {
    const entry = buildEntry({
      at: FIELDS.at,
      sessionId: FIELDS.sessionId,
      seq: 0,
      turn: 0,
      step: 0,
      inputTokens: 5,
      outputTokens: 1,
    });
    expect(entry.cacheReadTokens).toBe(0);
    expect(entry.cacheWriteTokens).toBe(0);
    expect(entry.totalTokens).toBe(6);
    expect("provider" in entry).toBe(false);
    expect("model" in entry).toBe(false);
    expect("reasoningTokens" in entry).toBe(false);
    expect("interrupted" in entry).toBe(false);
    expect(entryProblems(entry)).toEqual([]);
  });

  it("保留 reasoningTokens 与 interrupted,interrupted 只在 true 时写入", () => {
    const withOptional = buildEntry({ ...FIELDS, reasoningTokens: 7, interrupted: true });
    expect(withOptional.reasoningTokens).toBe(7);
    expect(withOptional.interrupted).toBe(true);
    expect(withOptional.totalTokens).toBe(160);
    const withoutInterrupted = buildEntry({ ...FIELDS, interrupted: false });
    expect("interrupted" in withoutInterrupted).toBe(false);
  });
});

describe("entryKey", () => {
  it("确定性且为 64 位 hex", () => {
    const key = entryKey("session-1", 3);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(entryKey("session-1", 3)).toBe(key);
  });

  it("不同 sessionId 或 seq 得到不同键", () => {
    expect(entryKey("session-1", 3)).not.toBe(entryKey("session-2", 3));
    expect(entryKey("session-1", 3)).not.toBe(entryKey("session-1", 4));
  });
});

describe("clampTailLimit", () => {
  it("非数字回缺省 20,其余截断并夹在 1..100", () => {
    expect(clampTailLimit(undefined)).toBe(20);
    expect(clampTailLimit("5")).toBe(20);
    expect(clampTailLimit(Number.NaN)).toBe(20);
    expect(clampTailLimit(0)).toBe(1);
    expect(clampTailLimit(-3)).toBe(1);
    expect(clampTailLimit(2.9)).toBe(2);
    expect(clampTailLimit(500)).toBe(100);
  });
});

describe("entryProblems", () => {
  it("拒绝非对象、缺字段、负值、非整数与未知字段", () => {
    expect(entryProblems(null)[0]).toBe("记录不是对象");
    expect(entryProblems([])[0]).toBe("记录不是对象");
    const missing = buildEntry(FIELDS);
    delete missing.sessionId;
    expect(entryProblems(missing).join(";")).toContain("sessionId");
    expect(entryProblems(buildEntry({ ...FIELDS, inputTokens: -1 })).join(";")).toContain("inputTokens");
    expect(entryProblems(buildEntry({ ...FIELDS, outputTokens: 1.5 })).join(";")).toContain("outputTokens");
    expect(entryProblems({ ...buildEntry(FIELDS), extra: 1 }).join(";")).toContain("未知字段 extra");
  });

  it("provider/model 须成对,interrupted 只允许 true,totalTokens 须等于四维之和", () => {
    const noModel = buildEntry(FIELDS);
    delete noModel.model;
    expect(entryProblems(noModel).join(";")).toContain("成对");
    expect(entryProblems({ ...buildEntry(FIELDS), interrupted: false }).join(";")).toContain("interrupted");
    expect(entryProblems({ ...buildEntry(FIELDS), totalTokens: 999 }).join(";")).toContain("totalTokens");
  });

  it("拒绝坏 at 与坏 reasoningTokens", () => {
    expect(entryProblems({ ...buildEntry(FIELDS), at: "2026-12-26" }).join(";")).toContain("at");
    expect(entryProblems({ ...buildEntry(FIELDS), reasoningTokens: 1.5 }).join(";")).toContain("reasoningTokens");
  });
});

describe("assertEntry", () => {
  it("合法记录原样返回,非法记录抛出带原因的 Error", () => {
    const entry = buildEntry(FIELDS);
    expect(assertEntry(entry)).toBe(entry);
    expect(() => assertEntry({ ...entry, seq: -1 })).toThrow(/用量记录不合法/);
  });
});
