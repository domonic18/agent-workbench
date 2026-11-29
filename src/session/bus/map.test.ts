import { describe, expect, it } from "vitest";
import { EventType } from "@ag-ui/core";
import type { CwipEvent } from "../cwip/events.js";
import { createMapState, type MapContext } from "./map-state.js";
import { mapCwipEvent } from "./map.js";

const ctx: MapContext = { streamKey: "console:s:u1", runId: "run-1" };

const reply = (content: string, replyCtx = "rc-1"): CwipEvent => ({
  kind: "reply",
  agentId: "ag-1",
  sessionKey: "console:s:u1",
  replyCtx,
  content,
  raw: { type: "reply", session_key: "console:s:u1", reply_ctx: replyCtx, content, format: "text" },
});

const previewStarted = (content: string, handle = "ph-1"): CwipEvent => ({
  kind: "preview_started",
  agentId: "ag-1",
  sessionKey: "console:s:u1",
  replyCtx: "rc-1",
  refId: "prev-1",
  content,
  previewHandle: handle,
  raw: { type: "preview_start", session_key: "console:s:u1", ref_id: "prev-1", content },
});

const previewUpdated = (content: string, handle = "ph-1"): CwipEvent => ({
  kind: "preview_updated",
  agentId: "ag-1",
  sessionKey: "console:s:u1",
  previewHandle: handle,
  content,
  raw: { type: "update_message", session_key: "console:s:u1", preview_handle: handle, content },
});

describe("CWIP → AG-UI 映射", () => {
  it("reply 落一条完整文本消息", () => {
    const result = mapCwipEvent(createMapState(), reply("答复正文"), ctx);

    expect(result.events.map((event) => event.type)).toEqual([
      EventType.TEXT_MESSAGE_START,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_END,
    ]);
    const content = result.events[1];
    expect(content).toMatchObject({ delta: "答复正文" });
    expect(result.state.messages).toEqual([
      { id: "msg_1", role: "assistant", content: "答复正文" },
    ]);
  });

  it("原帧逐字留在该帧的第一个事件上,不逐事件复制", () => {
    const result = mapCwipEvent(createMapState(), reply("答复正文"), ctx);

    expect(result.events[0]?.rawEvent).toMatchObject({ type: "reply" });
    expect(result.events[1]?.rawEvent).toBeUndefined();
    expect(result.events[2]?.rawEvent).toBeUndefined();
  });

  it("映射不改传入的状态(纯函数)", () => {
    const state = createMapState();
    const result = mapCwipEvent(state, reply("答复正文"), ctx);

    expect(state.messages).toHaveLength(0);
    expect(state.nextMessageId).toBe(1);
    expect(result.state.messages).toHaveLength(1);
  });

  it("预览起始开一条消息并登记句柄", () => {
    const result = mapCwipEvent(createMapState(), previewStarted("第一段"), ctx);

    expect(result.events.map((event) => event.type)).toEqual([
      EventType.TEXT_MESSAGE_START,
      EventType.TEXT_MESSAGE_CONTENT,
    ]);
    expect(result.state.previews["ph-1"]).toMatchObject({ messageId: "msg_1" });
  });

  it("预览刷新是前缀延伸时只发增量", () => {
    const started = mapCwipEvent(createMapState(), previewStarted("第一段"), ctx);
    const updated = mapCwipEvent(started.state, previewUpdated("第一段第二"), ctx);

    expect(updated.events).toHaveLength(1);
    expect(updated.events[0]).toMatchObject({ delta: "第二" });
    expect(updated.events[0]?.type).toBe(EventType.TEXT_MESSAGE_CONTENT);
  });

  it("预览刷新不是前缀延伸时收尾旧消息另起一条", () => {
    const started = mapCwipEvent(createMapState(), previewStarted("第一段"), ctx);
    const updated = mapCwipEvent(started.state, previewUpdated("换了个写法"), ctx);

    expect(updated.events.map((event) => event.type)).toEqual([
      EventType.TEXT_MESSAGE_END,
      EventType.TEXT_MESSAGE_START,
      EventType.TEXT_MESSAGE_CONTENT,
    ]);
    expect(updated.state.messages).toHaveLength(1);
    expect(updated.state.messages[0]?.content).toBe("换了个写法");
  });

  it("预览刷新内容没变时不产生事件", () => {
    const started = mapCwipEvent(createMapState(), previewStarted("第一段"), ctx);
    const updated = mapCwipEvent(started.state, previewUpdated("第一段"), ctx);

    expect(updated.events).toEqual([]);
  });

  it("撤消息整表回写快照", () => {
    const started = mapCwipEvent(createMapState(), previewStarted("预览正文"), ctx);
    const deleted = mapCwipEvent(started.state, {
      kind: "message_deleted",
      agentId: "ag-1",
      sessionKey: "console:s:u1",
      previewHandle: "ph-1",
      raw: { type: "delete_message", session_key: "console:s:u1", preview_handle: "ph-1" },
    }, ctx);

    expect(deleted.events[0]?.type).toBe(EventType.TEXT_MESSAGE_END);
    expect(deleted.events[1]?.type).toBe(EventType.MESSAGES_SNAPSHOT);
    const snapshot = deleted.events[1] as { messages: { id: string }[] };
    expect(snapshot.messages).toEqual([]);
  });

  it("撤掉没开过的消息不补收尾事件", () => {
    const deleted = mapCwipEvent(createMapState(), {
      kind: "message_deleted",
      agentId: "ag-1",
      sessionKey: "console:s:u1",
      previewHandle: "ph-1",
      raw: { type: "delete_message", session_key: "console:s:u1", preview_handle: "ph-1" },
    }, ctx);

    expect(deleted.events.map((event) => event.type)).toEqual([
      EventType.MESSAGES_SNAPSHOT,
    ]);
  });

  it("权限待批映射为本轮 interrupt 结局", () => {
    const result = mapCwipEvent(
      createMapState(),
      {
        kind: "buttons",
        agentId: "ag-1",
        sessionKey: "console:s:u1",
        replyCtx: "rc-1",
        content: "是否允许执行工具",
        rows: [[{ Text: "允许", Data: "perm:allow" }]],
        request: { id: "perm_1", message: "是否允许执行工具", actions: { allow: "perm:allow" } },
        raw: {
          type: "buttons",
          session_key: "console:s:u1",
          content: "是否允许执行工具",
          buttons: [[{ Text: "允许", Data: "perm:allow" }]],
        },
      },
      ctx,
    );

    expect(result.events).toEqual([]);
    expect(result.terminal?.outcome).toBe("interrupt");
    const interrupts = result.terminal?.outcome === "interrupt" ? result.terminal.interrupts : [];
    expect(interrupts[0]).toMatchObject({
      id: "run-1:perm_1",
      reason: "permission_request",
      message: "是否允许执行工具",
    });
  });

  it("收尾前把还开着的文本消息收掉(AG-UI 不允许消息开着就 RUN_FINISHED)", () => {
    const started = mapCwipEvent(createMapState(), previewStarted("过程正文"), ctx);
    const stopped = mapCwipEvent(
      started.state,
      {
        kind: "typing",
        agentId: "ag-1",
        sessionKey: "console:s:u1",
        replyCtx: "rc-1",
        active: false,
        raw: { type: "typing_stop", session_key: "console:s:u1" },
      },
      ctx,
    );

    expect(stopped.events.map((event) => event.type)).toEqual([
      EventType.TEXT_MESSAGE_END,
      EventType.ACTIVITY_SNAPSHOT,
    ]);
    expect(stopped.terminal).toEqual({ outcome: "success" });
  });

  it("待批收尾时也先收掉开着的文本消息", () => {
    const started = mapCwipEvent(createMapState(), previewStarted("过程正文"), ctx);
    const pending = mapCwipEvent(
      started.state,
      {
        kind: "buttons",
        agentId: "ag-1",
        sessionKey: "console:s:u1",
        replyCtx: "rc-1",
        content: "是否允许执行工具",
        rows: [[{ Text: "允许", Data: "perm:allow" }]],
        request: { id: "perm_1", message: "是否允许执行工具", actions: { allow: "perm:allow" } },
        raw: {
          type: "buttons",
          session_key: "console:s:u1",
          content: "是否允许执行工具",
          buttons: [[{ Text: "允许", Data: "perm:allow" }]],
        },
      },
      ctx,
    );

    expect(pending.events.map((event) => event.type)).toEqual([
      EventType.TEXT_MESSAGE_END,
    ]);
    expect(pending.terminal?.outcome).toBe("interrupt");
  });

  it("非权限按钮落一条活动快照", () => {
    const result = mapCwipEvent(
      createMapState(),
      {
        kind: "buttons",
        agentId: "ag-1",
        sessionKey: "console:s:u1",
        replyCtx: "rc-1",
        content: "选哪个?",
        rows: [[{ Text: "甲", Data: "1" }]],
        raw: {
          type: "buttons",
          session_key: "console:s:u1",
          content: "选哪个?",
          buttons: [[{ Text: "甲", Data: "1" }]],
        },
      },
      ctx,
    );

    expect(result.events.map((event) => event.type)).toEqual([
      EventType.ACTIVITY_SNAPSHOT,
    ]);
    expect(result.terminal).toBeUndefined();
  });

  it("输入态落活动快照;typing_stop 是收尾信号", () => {
    const started = mapCwipEvent(
      createMapState(),
      {
        kind: "typing",
        agentId: "ag-1",
        sessionKey: "console:s:u1",
        replyCtx: "rc-1",
        active: true,
        raw: { type: "typing_start", session_key: "console:s:u1" },
      },
      ctx,
    );
    expect(started.events[0]).toMatchObject({
      type: EventType.ACTIVITY_SNAPSHOT,
      activityType: "typing",
      content: { active: true },
    });
    expect(started.terminal).toBeUndefined();

    const stopped = mapCwipEvent(
      started.state,
      {
        kind: "typing",
        agentId: "ag-1",
        sessionKey: "console:s:u1",
        replyCtx: "rc-1",
        active: false,
        raw: { type: "typing_stop", session_key: "console:s:u1" },
      },
      ctx,
    );
    expect(stopped.terminal).toEqual({ outcome: "success" });
  });

  it("附件落活动快照并带原始字节", () => {
    const result = mapCwipEvent(
      createMapState(),
      {
        kind: "attachment",
        agentId: "ag-1",
        sessionKey: "console:s:u1",
        replyCtx: "rc-1",
        attachmentKind: "image",
        data: "aGk=",
        mimeType: "image/png",
        raw: { type: "image", session_key: "console:s:u1", data: "aGk=" },
      },
      ctx,
    );

    expect(result.events[0]).toMatchObject({
      type: EventType.ACTIVITY_SNAPSHOT,
      activityType: "attachment",
      content: { kind: "image", mimeType: "image/png", data: "aGk=" },
    });
  });

  it("控制帧不进事件流", () => {
    const result = mapCwipEvent(
      createMapState(),
      {
        kind: "capabilities_changed",
        agentId: "ag-1",
        capabilities: ["text"],
        raw: { type: "capabilities_changed", capabilities: ["text"] },
      },
      ctx,
    );

    expect(result.events).toEqual([]);
  });
});
