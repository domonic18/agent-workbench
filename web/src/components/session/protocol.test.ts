import { describe, expect, it } from "vitest";
import {
  emptySessionView,
  optimisticUserItem,
  reduceFrame,
  reduceFrames,
  type AgUiFrame,
} from "./protocol.js";

function view(...frames: AgUiFrame[]) {
  return reduceFrames(emptySessionView(), frames);
}

describe("会话视图归约", () => {
  it("RUN_STARTED 带回本轮的用户消息", () => {
    const result = view({
      type: "RUN_STARTED",
      runId: "r1",
      input: { messages: [{ id: "msg_1", role: "user", content: "在吗" }] },
    });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.kind).toBe("user");
    expect(result.items[0]?.text).toBe("在吗");
    expect(result.running).toBe(true);
  });

  it("原帧是 reply 才是正文，其余是过程行", () => {
    const result = view(
      {
        type: "TEXT_MESSAGE_START",
        messageId: "m1",
        role: "assistant",
        rawEvent: { type: "preview_start" },
      },
      { type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: "正在看" },
      {
        type: "TEXT_MESSAGE_START",
        messageId: "m2",
        role: "assistant",
        rawEvent: { type: "reply" },
      },
      { type: "TEXT_MESSAGE_CONTENT", messageId: "m2", delta: "正文" },
    );
    expect(result.items.map((item) => item.kind)).toEqual(["process", "reply"]);
    expect(result.items.map((item) => item.text)).toEqual(["正在看", "正文"]);
  });

  it("快照撤掉预览，正文不会显示两遍", () => {
    const result = view(
      {
        type: "TEXT_MESSAGE_START",
        messageId: "m1",
        role: "assistant",
        rawEvent: { type: "preview_start" },
      },
      { type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: "草稿" },
      {
        type: "MESSAGES_SNAPSHOT",
        messages: [{ id: "m1", role: "assistant", content: "草稿" }],
      },
      {
        type: "TEXT_MESSAGE_START",
        messageId: "m2",
        role: "assistant",
        rawEvent: { type: "reply" },
      },
      { type: "TEXT_MESSAGE_CONTENT", messageId: "m2", delta: "最终全文" },
    );
    expect(result.items.map((item) => item.id)).toEqual(["m1", "m2"]);
    expect(result.items[0]?.kind).toBe("process");
    expect(result.items[1]?.kind).toBe("reply");
  });

  it("快照里没有的消息被撤掉", () => {
    const result = view(
      {
        type: "TEXT_MESSAGE_START",
        messageId: "m1",
        role: "assistant",
        rawEvent: { type: "preview_start" },
      },
      { type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: "草稿" },
      { type: "MESSAGES_SNAPSHOT", messages: [] },
    );
    expect(result.items).toHaveLength(0);
  });

  it("服务端消息到达后接管乐观消息", () => {
    const optimistic = { ...emptySessionView(), items: [optimisticUserItem("r1", "在吗")] };
    const result = reduceFrame(optimistic, {
      type: "RUN_STARTED",
      runId: "r1",
      input: { messages: [{ id: "msg_1", role: "user", content: "在吗" }] },
    });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.id).toBe("msg_1");
    expect(result.items[0]?.pending).toBeUndefined();
  });

  it("上游提问落一条过程行", () => {
    const result = view({
      type: "ACTIVITY_SNAPSHOT",
      messageId: "act_run-1",
      activityType: "buttons",
      content: { content: "选哪个?" },
    });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.kind).toBe("process");
    expect(result.items[0]?.text).toBe("选哪个?");
  });

  it("待批收尾的轮次不再算运行中", () => {
    const result = view(
      { type: "RUN_STARTED", runId: "r1", input: { messages: [] } },
      {
        type: "RUN_FINISHED",
        runId: "r1",
        outcome: { type: "interrupt", interrupts: [{ id: "i1", reason: "permission_request" }] },
      },
    );
    expect(result.running).toBe(false);
    expect(result.awaiting).toBe(true);
  });
});
