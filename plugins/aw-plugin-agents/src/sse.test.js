import { describe, expect, it } from "vitest";
import { createEventStream, formatSse } from "./sse.js";

function createReader(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  return {
    async next(timeoutMs = 2000) {
      let timer;
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs);
      });
      const result = await Promise.race([reader.read(), timeout]);
      clearTimeout(timer);
      if (result.timedOut || result.done) return result.done ? { done: true } : { timedOut: true };
      buffer += decoder.decode(result.value, { stream: true });
      const frames = buffer.split("\n\n").filter((frame) => frame.length > 0);
      buffer = buffer.slice(buffer.lastIndexOf("\n\n") + 2);
      return { text: frames.join("\n\n") };
    },
    async close() {
      await reader.cancel();
    },
  };
}

describe("formatSse", () => {
  it("formats a single data frame", () => {
    expect(formatSse({ kind: "delta", delta: "x" })).toBe('data: {"kind":"delta","delta":"x"}\n\n');
  });
});

describe("createEventStream", () => {
  it("sends snapshot first, then buffered live events, deduping by seq", async () => {
    const listeners = new Set();
    let releaseSubscribe;
    const subscribeGate = new Promise((resolve) => {
      releaseSubscribe = resolve;
    });
    const response = createEventStream({
      snapshot: () => {
        // 订阅之后、快照发出之前到达的事件进缓冲
        for (const listener of listeners) {
          listener({ kind: "event", seq: 2, at: "t", event: { type: "turn-start" } });
          listener({ kind: "event", seq: 5, at: "t", event: { type: "turn-start" } });
        }
        return { conversation: { id: "c1" }, events: [], timeline: { entries: [], turn: "idle" }, lastSeq: 2 };
      },
      subscribe: (listener) => {
        listeners.add(listener);
        releaseSubscribe();
        return () => listeners.delete(listener);
      },
      heartbeatMs: 60000,
    });
    await subscribeGate;
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = createReader(response);
    const first = await reader.next();
    expect(JSON.parse(first.text.replace(/^data: /, ""))).toMatchObject({ kind: "snapshot", lastSeq: 2, conversation: { id: "c1" } });
    const second = await reader.next();
    expect(JSON.parse(second.text.replace(/^data: /, ""))).toMatchObject({ kind: "event", seq: 5 });
    await reader.close();
    expect(listeners.size).toBe(0);
  });

  it("streams live events and deltas after the snapshot", async () => {
    const listeners = new Set();
    const response = createEventStream({
      snapshot: () => ({ conversation: { id: "c1" }, events: [], lastSeq: 0 }),
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      heartbeatMs: 60000,
    });
    const reader = createReader(response);
    const snapshot = await reader.next();
    expect(snapshot.text).toContain('"kind":"snapshot"');
    for (const listener of listeners) listener({ kind: "delta", itemId: "a1", field: "text", delta: "hi" });
    const live = await reader.next();
    expect(JSON.parse(live.text.replace(/^data: /, ""))).toEqual({ kind: "delta", itemId: "a1", field: "text", delta: "hi" });
    await reader.close();
  });

  it("sends heartbeats and closes on abort", async () => {
    const controller = new AbortController();
    let unsubscribed = false;
    const response = createEventStream({
      snapshot: () => ({ conversation: { id: "c1" }, events: [], lastSeq: 0 }),
      subscribe: () => () => {
        unsubscribed = true;
      },
      heartbeatMs: 5,
      signal: controller.signal,
    });
    const reader = createReader(response);
    const snapshot = await reader.next();
    expect(snapshot.text).toContain('"kind":"snapshot"');
    const heartbeat = await reader.next(500);
    expect(heartbeat.text).toContain(": ping");
    controller.abort();
    const end = await reader.next(500);
    expect(end.done).toBe(true);
    expect(unsubscribed).toBe(true);
  });

  it("closes immediately when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const response = createEventStream({
      snapshot: () => ({ lastSeq: 0 }),
      subscribe: () => () => {},
      signal: controller.signal,
    });
    const reader = createReader(response);
    const end = await reader.next(500);
    expect(end.done).toBe(true);
  });

  it("still emits a snapshot when the snapshot function throws", async () => {
    const response = createEventStream({
      snapshot: () => {
        throw new Error("boom");
      },
      subscribe: () => () => {},
      heartbeatMs: 60000,
    });
    const reader = createReader(response);
    const first = await reader.next();
    expect(first.text).toContain('"error":"快照读取失败"');
    await reader.close();
  });
});
