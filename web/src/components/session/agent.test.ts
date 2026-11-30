import { describe, expect, it } from "vitest";
import type { AgentSubscriber, BaseEvent } from "@ag-ui/client";
import { SessionAgent } from "./agent.js";
import type { AgUiFrame } from "./protocol.js";

const threadId = "cloud_web:scope:u1";

/** 一轮完整的帧：RUN_STARTED 起，RUN_FINISHED 止 */
function runFrames(runId: string, messageId: string, text: string): AgUiFrame[] {
  return [
    {
      type: "RUN_STARTED",
      threadId,
      runId,
      input: { threadId, runId, messages: [], tools: [], context: [] },
    },
    { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId, delta: text },
    { type: "TEXT_MESSAGE_END", messageId },
    { type: "RUN_FINISHED", threadId, runId, outcome: { type: "success" } },
  ];
}

function collector(): { events: BaseEvent[]; subscriber: AgentSubscriber } {
  const events: BaseEvent[] = [];
  return {
    events,
    subscriber: {
      onEvent: ({ event }) => {
        events.push(event);
      },
    },
  };
}

function deltas(events: readonly BaseEvent[]): string[] {
  return events
    .filter((event) => event.type === "TEXT_MESSAGE_CONTENT")
    .map((event) => String((event as { delta?: unknown }).delta ?? ""));
}

function makeAgent(replay: readonly AgUiFrame[]): SessionAgent {
  return new SessionAgent({
    streamKey: threadId,
    replay,
    onDecision: async () => "accepted",
    onNeedRun: () => undefined,
    onRunState: () => undefined,
    onError: () => undefined,
  });
}

describe("会话 agent 的通道", () => {
  it("首条通道回放历史里最后一轮", async () => {
    const agent = makeAgent(runFrames("r1", "m1", "答复"));
    const { events, subscriber } = collector();

    await agent.connectAgent(undefined, subscriber);

    expect(events.map((event) => event.type)).toEqual([
      "RUN_STARTED",
      "TEXT_MESSAGE_START",
      "TEXT_MESSAGE_CONTENT",
      "TEXT_MESSAGE_END",
      "RUN_FINISHED",
    ]);
  });

  it("回放期间攒下的线上帧不丢，留给下一条通道", async () => {
    const agent = makeAgent(runFrames("r1", "m1", "答复"));
    // 通道还没开，线上帧先攒着
    for (const frame of runFrames("r2", "m2", "接着答")) {
      agent.pushFrame(frame);
    }

    const replayed = collector();
    await agent.connectAgent(undefined, replayed.subscriber);
    expect(deltas(replayed.events)).toEqual(["答复"]);

    const live = collector();
    await agent.connectAgent(undefined, live.subscriber);
    expect(deltas(live.events)).toEqual(["接着答"]);
  });

  it("输入态不投进通道", async () => {
    const agent = makeAgent([]);
    const { events, subscriber } = collector();

    agent.pushFrame({
      type: "ACTIVITY_SNAPSHOT",
      messageId: "act_1",
      activityType: "typing",
      content: { active: true },
    });
    for (const frame of runFrames("r1", "m1", "答复")) {
      agent.pushFrame(frame);
    }

    await agent.connectAgent(undefined, subscriber);

    expect(events.map((event) => event.type)).toEqual([
      "RUN_STARTED",
      "TEXT_MESSAGE_START",
      "TEXT_MESSAGE_CONTENT",
      "TEXT_MESSAGE_END",
      "RUN_FINISHED",
    ]);
  });

  it("帧到了才请运行时开轮", async () => {
    let requested = 0;
    const agent = new SessionAgent({
      streamKey: threadId,
      replay: [],
      onDecision: async () => "accepted",
      onNeedRun: () => {
        requested += 1;
      },
      onRunState: () => undefined,
      onError: () => undefined,
    });

    for (const frame of runFrames("r1", "m1", "答复")) {
      agent.pushFrame(frame);
    }
    expect(requested).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(requested).toBe(1);
  });

  it("攒着两轮时一条通道只接一轮", async () => {
    const agent = makeAgent([]);
    for (const frame of runFrames("r1", "m1", "第一轮")) {
      agent.pushFrame(frame);
    }
    for (const frame of runFrames("r2", "m2", "第二轮")) {
      agent.pushFrame(frame);
    }

    const first = collector();
    await agent.connectAgent(undefined, first.subscriber);
    expect(deltas(first.events)).toEqual(["第一轮"]);

    const second = collector();
    await agent.connectAgent(undefined, second.subscriber);
    expect(deltas(second.events)).toEqual(["第二轮"]);
  });
});
