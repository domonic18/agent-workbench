import { describe, expect, it } from "vitest";
import {
  assertRecord,
  buildRecord,
  hashArguments,
  maxSeq,
  recordKey,
  recordProblems,
} from "./audit-record.js";

const BASE = {
  seq: 1,
  at: "2026-12-26T00:00:00.000Z",
  callId: "call-1",
  tool: "aw_hello",
  verdict: "allow",
  source: "policy",
  argsHash: "a".repeat(64),
};

describe("hashArguments", () => {
  it("键序无关且输出 64 位 hex", () => {
    const a = hashArguments({ name: "x", nested: { b: 2, a: 1 } });
    const b = hashArguments({ nested: { a: 1, b: 2 }, name: "x" });
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it("参数不同哈希不同,无参数按 null 处理", () => {
    expect(hashArguments({ name: "x" })).not.toBe(hashArguments({ name: "y" }));
    expect(hashArguments(undefined)).toBe(hashArguments(null));
  });
});

describe("recordKey / maxSeq", () => {
  it("键为 12 位零填充十进制", () => {
    expect(recordKey(7)).toBe("000000000007");
    expect(recordKey(123456789012)).toBe("123456789012");
  });

  it("maxSeq 忽略非数字键,空集合为 0", () => {
    expect(maxSeq([])).toBe(0);
    expect(maxSeq(["000000000002", "000000000010", "other"])).toBe(10);
  });
});

describe("buildRecord", () => {
  it("缺省的可选字段不写入记录对象", () => {
    const record = buildRecord(BASE);
    expect("rule" in record).toBe(false);
    expect("reason" in record).toBe(false);
    expect("sessionId" in record).toBe(false);
  });

  it("给齐可选字段时写入", () => {
    const record = buildRecord({ ...BASE, rule: "*", reason: "r", sessionId: "s" });
    expect(record).toMatchObject({ rule: "*", reason: "r", sessionId: "s" });
  });
});

describe("recordProblems / assertRecord", () => {
  it("合法记录通过", () => {
    expect(recordProblems(BASE)).toEqual([]);
    expect(assertRecord({ ...BASE })).toMatchObject(BASE);
  });

  it("坏字段被拒", () => {
    expect(recordProblems({ ...BASE, seq: 0 }).length).toBeGreaterThan(0);
    expect(recordProblems({ ...BASE, at: "2026-12-26T00:00:00Z" }).length).toBeGreaterThan(0);
    expect(recordProblems({ ...BASE, verdict: "maybe" }).length).toBeGreaterThan(0);
    expect(recordProblems({ ...BASE, source: "other" }).length).toBeGreaterThan(0);
    expect(recordProblems({ ...BASE, argsHash: "xyz" }).length).toBeGreaterThan(0);
    expect(recordProblems({ ...BASE, callId: "" }).length).toBeGreaterThan(0);
  });

  it("未知字段被拒", () => {
    expect(recordProblems({ ...BASE, extra: 1 }).length).toBeGreaterThan(0);
  });

  it("assertRecord 抛出可读错误", () => {
    expect(() => assertRecord({ ...BASE, verdict: "maybe" })).toThrow("审计记录不合法");
  });
});
