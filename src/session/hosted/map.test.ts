import { describe, expect, it } from "vitest";
import { EventType } from "@ag-ui/core";
import { createMapState, type MapContext } from "../bus/map-state.js";
import { createHostedRunState, mapHostedEvent } from "./map.js";

const ctx: MapContext = { streamKey: "console:web-ag_1:admin", runId: "run_1" };

describe("宿主事件 → AG-UI 映射", () => {
  it("text_delta 开一条文本消息并追加增量;空增量不产生事件", () => {
    const first = mapHostedEvent(
      createHostedRunState(),
      createMapState(),
      { kind: "text_delta", text: "你" },
      ctx,
    );
    expect(first.events.map((event) => event.type)).toEqual([
      EventType.TEXT_MESSAGE_START,
      EventType.TEXT_MESSAGE_CONTENT,
    ]);
    expect(first.events[0]).toMatchObject({ messageId: "msg_1", role: "assistant" });
    expect(first.events[1]).toMatchObject({ messageId: "msg_1", delta: "你" });

    const second = mapHostedEvent(first.state, first.map, { kind: "text_delta", text: "好" }, ctx);
    expect(second.events.map((event) => event.type)).toEqual([EventType.TEXT_MESSAGE_CONTENT]);
    expect(second.events[0]).toMatchObject({ messageId: "msg_1", delta: "好" });

    const empty = mapHostedEvent(second.state, second.map, { kind: "text_delta", text: "" }, ctx);
    expect(empty.events).toEqual([]);
  });

  it("reasoning_delta 开推理段;切回正文先收推理段", () => {
    const reasoning = mapHostedEvent(
      createHostedRunState(),
      createMapState(),
      { kind: "reasoning_delta", text: "想" },
      ctx,
    );
    expect(reasoning.events.map((event) => event.type)).toEqual([
      EventType.REASONING_START,
      EventType.REASONING_MESSAGE_START,
      EventType.REASONING_MESSAGE_CONTENT,
    ]);
    expect(reasoning.events[1]).toMatchObject({ messageId: "rsn_1", role: "reasoning" });

    const text = mapHostedEvent(reasoning.state, reasoning.map, { kind: "text_delta", text: "答" }, ctx);
    expect(text.events.map((event) => event.type)).toEqual([
      EventType.REASONING_MESSAGE_END,
      EventType.REASONING_END,
      EventType.TEXT_MESSAGE_START,
      EventType.TEXT_MESSAGE_CONTENT,
    ]);
    expect(text.events[2]).toMatchObject({ messageId: "msg_2" });
  });

  it("工具调用:start 先收开着的过程段;args 只挂开着调用;end 幂等", () => {
    const text = mapHostedEvent(
      createHostedRunState(),
      createMapState(),
      { kind: "text_delta", text: "前文" },
      ctx,
    );
    const start = mapHostedEvent(
      text.state,
      text.map,
      { kind: "tool_call_start", call_id: "call_1", name: "Bash" },
      ctx,
    );
    expect(start.events.map((event) => event.type)).toEqual([
      EventType.TEXT_MESSAGE_END,
      EventType.TOOL_CALL_START,
    ]);
    expect(start.events[1]).toMatchObject({ toolCallId: "call_1", toolCallName: "Bash" });

    const args = mapHostedEvent(
      start.state,
      start.map,
      { kind: "tool_call_args", call_id: "call_1", delta: '{"command":"ls"}' },
      ctx,
    );
    expect(args.events.map((event) => event.type)).toEqual([EventType.TOOL_CALL_ARGS]);
    expect(args.events[0]).toMatchObject({ toolCallId: "call_1", delta: '{"command":"ls"}' });

    const unknown = mapHostedEvent(
      args.state,
      args.map,
      { kind: "tool_call_args", call_id: "call_x", delta: "{}" },
      ctx,
    );
    expect(unknown.events).toEqual([]);

    const end = mapHostedEvent(args.state, args.map, { kind: "tool_call_end", call_id: "call_1" }, ctx);
    expect(end.events.map((event) => event.type)).toEqual([EventType.TOOL_CALL_END]);
    expect(end.state.openToolCalls).toEqual([]);

    const repeat = mapHostedEvent(end.state, end.map, { kind: "tool_call_end", call_id: "call_1" }, ctx);
    expect(repeat.events).toEqual([]);
  });

  it("tool_result 收掉对应工具调用并追加结果消息", () => {
    const start = mapHostedEvent(
      createHostedRunState(),
      createMapState(),
      { kind: "tool_call_start", call_id: "call_1", name: "Bash" },
      ctx,
    );
    const result = mapHostedEvent(
      start.state,
      start.map,
      { kind: "tool_result", call_id: "call_1", content: "输出", is_error: true },
      ctx,
    );
    expect(result.events.map((event) => event.type)).toEqual([
      EventType.TOOL_CALL_END,
      EventType.TOOL_CALL_RESULT,
    ]);
    expect(result.events[1]).toMatchObject({
      toolCallId: "call_1",
      content: "输出",
      role: "tool",
    });
    expect(result.state.openToolCalls).toEqual([]);
  });

  it("approval_request 先收干净开着的段,再以 interrupt 结局收尾", () => {
    const text = mapHostedEvent(
      createHostedRunState(),
      createMapState(),
      { kind: "text_delta", text: "前文" },
      ctx,
    );
    const tool = mapHostedEvent(
      text.state,
      text.map,
      { kind: "tool_call_start", call_id: "call_1", name: "Bash" },
      ctx,
    );
    const approval = mapHostedEvent(
      tool.state,
      tool.map,
      {
        kind: "approval_request",
        request_id: "req_1",
        title: "Bash 需要授权",
        detail: "执行命令",
        call_id: "call_1",
      },
      ctx,
    );
    expect(approval.events.map((event) => event.type)).toEqual([EventType.TOOL_CALL_END]);
    expect(approval.terminal).toEqual({
      outcome: "interrupt",
      interrupts: [
        {
          id: "run_1:req_1",
          reason: "permission_request",
          message: "Bash 需要授权\n执行命令",
          toolCallId: "call_1",
        },
      ],
    });
    expect(approval.state.openToolCalls).toEqual([]);
    expect(approval.state.openText).toBeNull();

    const plain = mapHostedEvent(
      createHostedRunState(),
      createMapState(),
      { kind: "approval_request", request_id: "req_2", title: "Bash 需要授权" },
      ctx,
    );
    expect(plain.terminal).toEqual({
      outcome: "interrupt",
      interrupts: [
        { id: "run_1:req_2", reason: "permission_request", message: "Bash 需要授权" },
      ],
    });
  });

  it("turn_outcome:success/cancelled/error 的结局与 error 透传", () => {
    const open = mapHostedEvent(
      createHostedRunState(),
      createMapState(),
      { kind: "tool_call_start", call_id: "c1", name: "Read" },
      ctx,
    );
    const success = mapHostedEvent(open.state, open.map, { kind: "turn_outcome", outcome: "success" }, ctx);
    expect(success.events.map((event) => event.type)).toEqual([EventType.TOOL_CALL_END]);
    expect(success.terminal).toEqual({ outcome: "success" });
    expect(success.error).toBeUndefined();

    const cancelled = mapHostedEvent(
      createHostedRunState(),
      createMapState(),
      { kind: "turn_outcome", outcome: "cancelled" },
      ctx,
    );
    expect(cancelled.terminal).toEqual({ outcome: "cancelled" });

    const failed = mapHostedEvent(
      createHostedRunState(),
      createMapState(),
      { kind: "turn_outcome", outcome: "error", error: "网关超时" },
      ctx,
    );
    expect(failed.terminal).toEqual({ outcome: "success" });
    expect(failed.error).toBe("网关超时");
  });

  it("映射是纯函数:不改传入的段状态", () => {
    const state = createHostedRunState();
    const result = mapHostedEvent(state, createMapState(), { kind: "text_delta", text: "你" }, ctx);
    expect(state.openText).toBeNull();
    expect(result.state.openText).toBe("msg_1");
  });
});
