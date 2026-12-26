import { assertEntry, clampTailLimit, entryKey } from "./usage-record.js";

export function createUsageStats() {
  return { stored: 0, duplicates: 0, invalid: 0, errors: 0 };
}

function compareRecent(a, b) {
  if (a.at !== b.at) return a.at < b.at ? 1 : -1;
  if (a.sessionId !== b.sessionId) return a.sessionId < b.sessionId ? 1 : -1;
  return b.seq - a.seq;
}

// 台账:写者串行(同一进程内),put 落盘才 resolve;重复键幂等跳过;任何失败只计数不抛(fail-open)。
export function createUsageLedger(table, stats = createUsageStats()) {
  let tail = Promise.resolve();

  function append(entry) {
    const task = tail.then(async () => {
      let key;
      try {
        assertEntry(entry);
        key = entryKey(entry.sessionId, entry.seq);
      } catch {
        stats.invalid += 1;
        return false;
      }
      try {
        if (table.get(key) !== undefined) {
          stats.duplicates += 1;
          return false;
        }
        await table.put(key, entry);
        stats.stored += 1;
        return true;
      } catch {
        stats.errors += 1;
        return false;
      }
    });
    tail = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  function list() {
    const entries = [];
    for (const key of table.keys()) {
      const entry = table.get(key);
      if (entry !== undefined) entries.push(entry);
    }
    return entries;
  }

  function recent(limit) {
    return list().sort(compareRecent).slice(0, clampTailLimit(limit));
  }

  function statsSnapshot() {
    return { ...stats };
  }

  return { append, list, recent, stats: statsSnapshot };
}
