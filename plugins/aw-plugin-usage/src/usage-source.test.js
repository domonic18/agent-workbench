import { describe, expect, it } from "vitest";
import { classifyEvent } from "./usage-source.js";

const AT = Date.parse("2026-12-26T01:02:03.456Z");

function usageChunk(usage) {
  return { type: "chunk", time: AT, chunk: { type: "usage", usage } };
}

function messageEvent({
  seq = 1,
  time = AT,
  turn = 1,
  step = 1,
  provider = "probe",
  model = "probe-model",
  usage,
  stream = [],
  interrupted,
} = {}) {
  const data = {
    turn,
    step,
    message: { id: `m-${seq}`, role: "assistant", source: { kind: "model", provider, model }, content: [] },
    stream,
  };
  if (usage !== undefined) data.usage = usage;
  if (interrupted !== undefined) data.interrupted = interrupted;
  return { type: "assistant/message", seq, time, data };
}

function attemptEvent({ seq = 2, time = AT, turn = 1, step = 1, stream = [] } = {}) {
  return { type: "assistant/attempt", seq, time, data: { turn, step, stream } };
}

describe("classifyEvent", () => {
  it("assistant/message 用 data.usage 并带出 route 与四维", () => {
    const event = messageEvent({
      seq: 7,
      usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 30, cacheWriteTokens: 10, totalTokens: 999 },
    });
    const result = classifyEvent("session-1", event);
    expect(result).toEqual({
      status: "record",
      entry: {
        at: "2026-12-26T01:02:03.456Z",
        sessionId: "session-1",
        seq: 7,
        turn: 1,
        step: 1,
        provider: "probe",
        model: "probe-model",
        inputTokens: 100,
        outputTokens: 20,
        cacheReadTokens: 30,
        cacheWriteTokens: 10,
        totalTokens: 160,
      },
    });
  });

  it("缺 data.usage 时回落流里最后一个 usage chunk", () => {
    const event = messageEvent({
      stream: [
        usageChunk({ inputTokens: 1, outputTokens: 1 }),
        { type: "text-chunks", time0: AT, index: 0, dt: [1], texts: ["hi"] },
        usageChunk({ inputTokens: 40, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 0 }),
      ],
    });
    const result = classifyEvent("session-1", event);
    expect(result.status).toBe("record");
    expect(result.entry.inputTokens).toBe(40);
    expect(result.entry.outputTokens).toBe(5);
    expect(result.entry.cacheReadTokens).toBe(2);
    expect(result.entry.totalTokens).toBe(47);
  });

  it("data.usage 优先于流里的 usage chunk", () => {
    const event = messageEvent({
      usage: { inputTokens: 10, outputTokens: 2 },
      stream: [usageChunk({ inputTokens: 99, outputTokens: 99 })],
    });
    const result = classifyEvent("session-1", event);
    expect(result.entry.inputTokens).toBe(10);
    expect(result.entry.cacheReadTokens).toBe(0);
    expect(result.entry.cacheWriteTokens).toBe(0);
  });

  it("assistant/attempt 只取流 usage 且不带 route", () => {
    const event = attemptEvent({ stream: [usageChunk({ inputTokens: 5, outputTokens: 1 })] });
    const result = classifyEvent("session-1", event);
    expect(result.status).toBe("record");
    expect(result.entry.inputTokens).toBe(5);
    expect(result.entry.outputTokens).toBe(1);
    expect(result.entry.totalTokens).toBe(6);
    expect("provider" in result.entry).toBe(false);
    expect("model" in result.entry).toBe(false);
  });

  it("attempt 流里没有 usage 则忽略", () => {
    expect(classifyEvent("session-1", attemptEvent()).status).toBe("ignore");
  });

  it("message 无 usage 且流里无 usage 则忽略", () => {
    expect(classifyEvent("session-1", messageEvent()).status).toBe("ignore");
  });

  it("<synthetic> 模型不入账", () => {
    const event = messageEvent({ model: "<synthetic>", usage: { inputTokens: 1, outputTokens: 1 } });
    expect(classifyEvent("session-1", event).status).toBe("ignore");
  });

  it("被中断消息记 interrupted", () => {
    const event = messageEvent({ usage: { inputTokens: 3, outputTokens: 2 }, interrupted: true });
    expect(classifyEvent("session-1", event).entry.interrupted).toBe(true);
  });

  it("reasoningTokens 记录但不计入 totalTokens", () => {
    const event = messageEvent({ usage: { inputTokens: 3, outputTokens: 20, reasoningTokens: 8 } });
    const result = classifyEvent("session-1", event);
    expect(result.entry.reasoningTokens).toBe(8);
    expect(result.entry.totalTokens).toBe(23);
  });

  it("无关事件类型与非对象忽略", () => {
    expect(classifyEvent("s", { type: "tool/result", seq: 1, time: AT, data: {} }).status).toBe("ignore");
    expect(classifyEvent("s", { type: "step/end", seq: 1, time: AT, data: { turn: 1, step: 1 } }).status).toBe("ignore");
    expect(classifyEvent("s", null).status).toBe("ignore");
  });

  it("非法 usage 记为 invalid 不产出记录", () => {
    expect(classifyEvent("s", messageEvent({ usage: { inputTokens: -1, outputTokens: 1 } })).status).toBe("invalid");
    expect(classifyEvent("s", messageEvent({ usage: { inputTokens: 1, outputTokens: 1.5 } })).status).toBe("invalid");
    expect(
      classifyEvent("s", messageEvent({ usage: { inputTokens: 1, outputTokens: 2, reasoningTokens: 3 } })).status,
    ).toBe("invalid");
    expect(
      classifyEvent("s", messageEvent({ usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: "2" } })).status,
    ).toBe("invalid");
    expect(classifyEvent("s", messageEvent({ usage: "bad" })).status).toBe("invalid");
  });

  it("坏 event.time 或空 sessionId 记为 invalid", () => {
    const event = messageEvent({ usage: { inputTokens: 1, outputTokens: 1 } });
    expect(classifyEvent("s", { ...event, time: Number.NaN }).status).toBe("invalid");
    expect(classifyEvent("s", { ...event, time: 1e20 }).status).toBe("invalid");
    expect(classifyEvent("", event).status).toBe("invalid");
  });
});
