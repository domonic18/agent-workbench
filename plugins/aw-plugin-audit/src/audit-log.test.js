import { describe, expect, it } from "vitest";
import { clampTailLimit, createAuditLog } from "./audit-log.js";
import { recordKey } from "./audit-record.js";

const FIELDS = {
  callId: "call-1",
  tool: "aw_hello",
  verdict: "allow",
  source: "policy",
  argsHash: "a".repeat(64),
};

function memoryTable() {
  const map = new Map();
  return {
    map,
    keys: () => map.keys(),
    get: (key) => map.get(key),
    put: async (key, value) => {
      map.set(key, value);
    },
  };
}

describe("createAuditLog", () => {
  it("append 从 1 起编号并写到零填充键", async () => {
    const table = memoryTable();
    const log = createAuditLog(table, () => Date.parse("2026-12-26T00:00:00.000Z"));
    const record = await log.append(FIELDS);
    expect(record.seq).toBe(1);
    expect(record.at).toBe("2026-12-26T00:00:00.000Z");
    expect(table.map.get(recordKey(1))).toEqual(record);
  });

  it("并发 append 串行分配唯一递增的 seq", async () => {
    const log = createAuditLog(memoryTable());
    const records = await Promise.all(Array.from({ length: 5 }, () => log.append(FIELDS)));
    expect(records.map((record) => record.seq)).toEqual([1, 2, 3, 4, 5]);
  });

  it("从既有记录的最大键续号", async () => {
    const table = memoryTable();
    const existing = {
      seq: 5,
      at: "2026-12-25T00:00:00.000Z",
      callId: "old",
      tool: "aw_hello",
      verdict: "allow",
      source: "policy",
      argsHash: "b".repeat(64),
    };
    table.map.set(recordKey(5), existing);
    const log = createAuditLog(table);
    const record = await log.append(FIELDS);
    expect(record.seq).toBe(6);
    expect(table.map.get(recordKey(6)).seq).toBe(6);
  });

  it("put 失败时 append 拒绝,下一条继续递增(留洞)", async () => {
    const table = memoryTable();
    let failNext = true;
    const flaky = {
      keys: () => table.map.keys(),
      get: (key) => table.map.get(key),
      put: async (key, value) => {
        if (failNext) {
          failNext = false;
          throw new Error("put failed");
        }
        table.map.set(key, value);
      },
    };
    const log = createAuditLog(flaky);
    await expect(log.append(FIELDS)).rejects.toThrow("put failed");
    const record = await log.append(FIELDS);
    expect(record.seq).toBe(2);
    expect(table.map.has(recordKey(1))).toBe(false);
    expect(table.map.get(recordKey(2)).seq).toBe(2);
  });

  it("坏字段在 put 前被拒", async () => {
    const table = memoryTable();
    const log = createAuditLog(table);
    await expect(log.append({ ...FIELDS, verdict: "maybe" })).rejects.toThrow("审计记录不合法");
    expect(table.map.size).toBe(0);
  });

  it("recent 按数值倒序取最新 N 条", async () => {
    const log = createAuditLog(memoryTable());
    await log.append(FIELDS);
    await log.append(FIELDS);
    await log.append(FIELDS);
    expect(log.recent(2).map((record) => record.seq)).toEqual([3, 2]);
    expect(log.recent(10).map((record) => record.seq)).toEqual([3, 2, 1]);
  });
});

describe("clampTailLimit", () => {
  it("缺省或非法回退 20,并夹在 1..100", () => {
    expect(clampTailLimit(undefined)).toBe(20);
    expect(clampTailLimit(Number.NaN)).toBe(20);
    expect(clampTailLimit("5")).toBe(20);
    expect(clampTailLimit(0)).toBe(1);
    expect(clampTailLimit(2.9)).toBe(2);
    expect(clampTailLimit(500)).toBe(100);
  });
});
