import { describe, expect, it } from "vitest";
import { toSessionHistory } from "./history.js";
import type { AgUiFrame } from "./protocol.js";

function runStarted(runId: string, userId: string, text: string): AgUiFrame {
  return {
    type: "RUN_STARTED",
    threadId: "s1",
    runId,
    input: {
      threadId: "s1",
      runId,
      messages: [{ id: userId, role: "user", content: text }],
      tools: [],
      context: [],
    },
  };
}

function runFinished(runId: string): AgUiFrame {
  return { type: "RUN_FINISHED", threadId: "s1", runId, outcome: { type: "success" } };
}

function textMessage(messageId: string, text: string): AgUiFrame[] {
  return [
    { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId, delta: text },
    { type: "TEXT_MESSAGE_END", messageId },
  ];
}

describe("会话历史归约", () => {
  it("完整的一轮回放，前面的轮次导入成消息", () => {
    const history = toSessionHistory([
      runStarted("r1", "u1", "第一问"),
      ...textMessage("m1", "第一答"),
      runFinished("r1"),
      runStarted("r2", "u2", "第二问"),
      ...textMessage("m2", "第二答"),
      runFinished("r2"),
    ]);

    // 最后一轮回放：待批只在最后一轮里，回放它运行时才认得
    expect(history.tail).toHaveLength(5);
    expect(history.messages).toHaveLength(3);
    expect(history.messages[0]).toMatchObject({ role: "user", content: "第一问" });
    expect(history.messages[1]).toMatchObject({ role: "assistant" });
    // 最后一轮的用户消息仍然要导入：运行时会丢掉 RUN_STARTED 的 input
    expect(history.messages[2]).toMatchObject({ role: "user", content: "第二问" });
  });

  it("半截的一轮不回放，整段导入", () => {
    const history = toSessionHistory([
      runStarted("r1", "u1", "在吗"),
      { type: "TEXT_MESSAGE_START", messageId: "m1", role: "assistant" },
      { type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: "半截" },
    ]);

    expect(history.tail).toHaveLength(0);
    expect(history.messages).toHaveLength(2);
    expect(history.messages[0]).toMatchObject({ role: "user", content: "在吗" });
    expect(history.messages[1]).toMatchObject({ role: "assistant" });
  });

  it("过程行与正文归成一条消息", () => {
    const history = toSessionHistory([
      { type: "REASONING_MESSAGE_START", messageId: "rsn_1", role: "reasoning" },
      { type: "REASONING_MESSAGE_CONTENT", messageId: "rsn_1", delta: "正在看" },
      { type: "REASONING_MESSAGE_END", messageId: "rsn_1" },
      ...textMessage("m1", "答复"),
    ]);

    expect(history.messages).toHaveLength(1);
    expect(history.messages[0]?.content).toEqual([
      { type: "reasoning", id: "rsn_1", text: "正在看" },
      { type: "text", id: "m1", text: "答复" },
    ]);
  });

  it("正文消息 id 变了就另起一条，过程行跟着新消息走", () => {
    const history = toSessionHistory([
      ...textMessage("m1", "一"),
      { type: "REASONING_MESSAGE_START", messageId: "rsn_1", role: "reasoning" },
      { type: "REASONING_MESSAGE_CONTENT", messageId: "rsn_1", delta: "想" },
      ...textMessage("m2", "二"),
    ]);

    expect(history.messages).toHaveLength(2);
    expect(history.messages[0]?.content).toEqual([{ type: "text", id: "m1", text: "一" }]);
    expect(history.messages[1]?.content).toEqual([
      { type: "reasoning", id: "rsn_1", text: "想" },
      { type: "text", id: "m2", text: "二" },
    ]);
  });

  it("输入态不落消息，其余活动落成数据段", () => {
    const history = toSessionHistory([
      { type: "ACTIVITY_SNAPSHOT", messageId: "act_1", activityType: "typing", content: { active: true } },
      {
        type: "ACTIVITY_SNAPSHOT",
        messageId: "act_2",
        activityType: "buttons",
        content: { content: "要执行删除吗" },
      },
    ]);

    expect(history.messages).toHaveLength(1);
    expect(history.messages[0]?.content).toEqual([
      { type: "data", name: "agui-activity/buttons", data: { content: "要执行删除吗" } },
    ]);
  });
});
