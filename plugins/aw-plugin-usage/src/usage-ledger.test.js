import { describe, expect, it } from "vitest";
import { createUsageLedger, createUsageStats } from "./usage-ledger.js";
import { buildEntry, entryKey } from "./usage-record.js";

function memoryTable({ delay = false, failKeys = new Set() } = {}) {
  const map = new Map();
  let active = 0;
  let maxActive = 0;
  return {
    map,
    maxActive: () => maxActive,
    keys: () => map.keys(),
    get: (key) => map.get(key),
    put: async (key, value) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      if (delay) await Promise.resolve();
      active -= 1;
      if (failKeys.has(key)) throw new Error("put failed");
      map.set(key, value);
    },
  };
}

function entry(seq, overrides = {}) {
  return buildEntry({
    at: "2026-12-26T00:00:00.000Z",
    sessionId: "session-1",
    seq,
    turn: 1,
    step: 1,
    provider: "probe",
    model: "probe-model",
    inputTokens: 10,
    outputTokens: 2,
    ...overrides,
  });
}

describe("createUsageLedger.append", () => {
  it("按确定性键落库并计 stored;重复键跳过计 duplicates", async () => {
    const table = memoryTable();
    const ledger = createUsageLedger(table);
    expect(await ledger.append(entry(1))).toBe(true);
    expect(table.map.get(entryKey("session-1", 1))).toEqual(entry(1));
    expect(await ledger.append(entry(1))).toBe(false);
    expect(table.map.size).toBe(1);
    expect(ledger.stats()).toMatchObject({ stored: 1, duplicates: 1, invalid: 0, errors: 0 });
  });

  it("并发 append 串行执行,全部落库", async () => {
    const table = memoryTable({ delay: true });
    const ledger = createUsageLedger(table);
    const results = await Promise.all([1, 2, 3, 4, 5].map((seq) => ledger.append(entry(seq))));
    expect(results).toEqual([true, true, true, true, true]);
    expect(table.map.size).toBe(5);
    expect(table.maxActive()).toBe(1);
    expect(ledger.stats().stored).toBe(5);
  });

  it("非法记录计 invalid 且不写", async () => {
    const table = memoryTable();
    const ledger = createUsageLedger(table);
    expect(await ledger.append({ ...entry(1), inputTokens: -1 })).toBe(false);
    expect(table.map.size).toBe(0);
    expect(ledger.stats().invalid).toBe(1);
  });

  it("put 失败计 errors,后续写入不受阻", async () => {
    const table = memoryTable({ failKeys: new Set([entryKey("session-1", 1)]) });
    const ledger = createUsageLedger(table);
    expect(await ledger.append(entry(1))).toBe(false);
    expect(await ledger.append(entry(2))).toBe(true);
    expect(table.map.size).toBe(1);
    expect(ledger.stats()).toMatchObject({ stored: 1, errors: 1 });
  });

  it("get 抛错也计 errors 不抛出,后续写入不受阻", async () => {
    const base = memoryTable();
    let failGet = true;
    const table = {
      ...base,
      get: (key) => {
        if (failGet) throw new Error("get failed");
        return base.get(key);
      },
      put: base.put,
      keys: base.keys,
    };
    const ledger = createUsageLedger(table);
    expect(await ledger.append(entry(1))).toBe(false);
    failGet = false;
    expect(await ledger.append(entry(2))).toBe(true);
    expect(ledger.stats()).toMatchObject({ stored: 1, errors: 1 });
  });

  it("共享 stats 对象可接收外部计数(如监听器分类失败)", async () => {
    const stats = createUsageStats();
    stats.invalid += 2;
    const ledger = createUsageLedger(memoryTable(), stats);
    await ledger.append(entry(1));
    expect(ledger.stats()).toEqual({ stored: 1, duplicates: 0, invalid: 2, errors: 0 });
  });
});

describe("createUsageLedger 读面", () => {
  it("recent 按 at 降序、同 at 再按 sessionId/seq 降序,并夹 limit", async () => {
    const ledger = createUsageLedger(memoryTable());
    await ledger.append(entry(1, { at: "2026-12-26T00:00:00.000Z" }));
    await ledger.append(entry(2, { at: "2026-12-26T00:00:01.000Z" }));
    await ledger.append(entry(3, { at: "2026-12-26T00:00:01.000Z" }));
    await ledger.append(entry(4, { sessionId: "session-2", at: "2026-12-26T00:00:01.000Z" }));
    expect(ledger.recent(2).map((item) => [item.sessionId, item.seq])).toEqual([
      ["session-2", 4],
      ["session-1", 3],
    ]);
    expect(ledger.recent(0)).toHaveLength(1);
    expect(ledger.recent()).toHaveLength(4);
  });

  it("list 返回全部已存记录", async () => {
    const ledger = createUsageLedger(memoryTable());
    await ledger.append(entry(1));
    await ledger.append(entry(2));
    expect(ledger.list()).toHaveLength(2);
  });

  it("stats 返回快照,改动快照不影响内部计数", async () => {
    const ledger = createUsageLedger(memoryTable());
    const snapshot = ledger.stats();
    snapshot.stored = 99;
    expect(ledger.stats().stored).toBe(0);
  });
});
