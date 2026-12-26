import { assertRecord, buildRecord, isRecordKey, maxSeq, recordKey } from "./audit-record.js";

const DEFAULT_TAIL_LIMIT = 20;
const MAX_TAIL_LIMIT = 100;

export function clampTailLimit(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_TAIL_LIMIT;
  return Math.min(MAX_TAIL_LIMIT, Math.max(1, Math.trunc(value)));
}

// 审计日志:seq 从持久化已有键的最大值续号,写者串行(同一进程内),每条的 put 落盘后才 resolve。
export function createAuditLog(table, clock = () => Date.now()) {
  let nextSeq;
  let tail = Promise.resolve();

  function append(fields) {
    const task = tail.then(async () => {
      if (nextSeq === undefined) nextSeq = maxSeq([...table.keys()]) + 1;
      const seq = nextSeq;
      nextSeq += 1;
      const record = assertRecord(buildRecord({ seq, at: new Date(clock()).toISOString(), ...fields }));
      await table.put(recordKey(seq), record);
      return record;
    });
    tail = task.then(() => undefined, () => undefined);
    return task;
  }

  function recent(limit) {
    const keys = [...table.keys()].filter(isRecordKey);
    keys.sort((a, b) => Number(b) - Number(a));
    const records = [];
    for (const key of keys) {
      if (records.length >= limit) break;
      const record = table.get(key);
      if (record !== undefined) records.push(record);
    }
    return records;
  }

  return { append, recent };
}
