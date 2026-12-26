import { describe, expect, it } from "vitest";
import { createClaudeStreamProtocol } from "./claude-stream.js";

function setup(opts = {}) {
  const written = [];
  const events = [];
  const deltas = [];
  const metas = [];
  const protocol = createClaudeStreamProtocol({
    write: (line) => written.push(JSON.parse(line)),
    emit: (event) => events.push(event),
    delta: (itemId, field, delta) => deltas.push({ itemId, field, delta }),
    meta: (patch) => metas.push(patch),
  });
  protocol.start(opts);
  return {
    protocol,
    written,
    events,
    deltas,
    metas,
    line: (message) => protocol.handleLine(JSON.stringify(message)),
    types: (type) => events.filter((event) => event.type === type),
  };
}

describe("claude-stream protocol", () => {
  it("writes user messages and reports session/model metadata", () => {
    const ctx = setup();
    ctx.protocol.prompt("hello");
    expect(ctx.written[0]).toEqual({ type: "user", message: { role: "user", content: [{ type: "text", text: "hello" }] } });
    ctx.line({ type: "system", subtype: "init", session_id: "sess-1", model: "claude-x" });
    expect(ctx.metas).toEqual([{ sessionRef: "sess-1" }, { model: "claude-x" }]);
  });

  it("streams text and thinking deltas, then finalizes from the assistant message", () => {
    const ctx = setup();
    ctx.line({ type: "stream_event", event: { type: "message_start", message: { id: "msg_1" } } });
    ctx.line({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "text" } } });
    ctx.line({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hel" } } });
    ctx.line({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "lo" } } });
    ctx.line({ type: "stream_event", event: { type: "content_block_start", index: 1, content_block: { type: "thinking" } } });
    ctx.line({ type: "stream_event", event: { type: "content_block_delta", index: 1, delta: { type: "thinking_delta", thinking: "hmm" } } });
    expect(ctx.deltas).toEqual([
      { itemId: "m1b0", field: "text", delta: "Hel" },
      { itemId: "m1b0", field: "text", delta: "lo" },
      { itemId: "m1b1", field: "text", delta: "hmm" },
    ]);
    expect(ctx.types("item-start")).toEqual([
      { type: "item-start", itemId: "m1b0", kind: "assistant" },
      { type: "item-start", itemId: "m1b1", kind: "reasoning" },
    ]);
    ctx.line({
      type: "assistant",
      message: { id: "msg_1", model: "claude-x", content: [{ type: "text", text: "Hello" }, { type: "thinking", thinking: "hmm!" }] },
    });
    expect(ctx.types("item-final")).toEqual([
      { type: "item-final", itemId: "m1b0", patch: { text: "Hello" } },
      { type: "item-final", itemId: "m1b1", patch: { text: "hmm!" } },
    ]);
    expect(ctx.metas).toContainEqual({ model: "claude-x" });
  });

  it("finalizes per-block assistant messages whose content index restarts at zero", () => {
    const ctx = setup();
    ctx.line({ type: "stream_event", event: { type: "message_start", message: { id: "msg_1" } } });
    ctx.line({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "thinking" } } });
    ctx.line({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "plan" } } });
    ctx.line({ type: "assistant", message: { id: "msg_1", content: [{ type: "thinking", thinking: "plan!" }] } });
    ctx.line({ type: "stream_event", event: { type: "content_block_start", index: 1, content_block: { type: "text" } } });
    ctx.line({ type: "stream_event", event: { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "done" } } });
    ctx.line({ type: "assistant", message: { id: "msg_1", content: [{ type: "text", text: "done!" }] } });
    expect(ctx.types("item-final")).toEqual([
      { type: "item-final", itemId: "m1b0", patch: { text: "plan!" } },
      { type: "item-final", itemId: "m1b1", patch: { text: "done!" } },
    ]);
  });

  it("handles assistant messages without prior stream events", () => {
    const ctx = setup();
    ctx.line({ type: "assistant", message: { id: "msg_1", content: [{ type: "text", text: "direct" }] } });
    expect(ctx.events).toEqual([
      { type: "item-start", itemId: "m1b0", kind: "assistant" },
      { type: "item-final", itemId: "m1b0", patch: { text: "direct" } },
    ]);
    ctx.line({ type: "assistant", message: { id: "msg_2", content: [{ type: "text", text: "next" }] } });
    expect(ctx.events.slice(2)).toEqual([
      { type: "item-start", itemId: "m2b0", kind: "assistant" },
      { type: "item-final", itemId: "m2b0", patch: { text: "next" } },
    ]);
  });

  it("streams tool_use input and finalizes tool_result", () => {
    const ctx = setup();
    ctx.line({ type: "stream_event", event: { type: "message_start", message: { id: "msg_1" } } });
    ctx.line({
      type: "stream_event",
      event: { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "tool_1", name: "Bash" } },
    });
    ctx.line({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"cmd":' } } });
    ctx.line({
      type: "assistant",
      message: { id: "msg_1", content: [{ type: "tool_use", id: "tool_1", name: "Bash", input: { cmd: "ls" } }] },
    });
    expect(ctx.types("item-start")[0]).toEqual({
      type: "item-start",
      itemId: "tool_1",
      kind: "tool",
      toolName: "Bash",
      title: "Bash",
      status: "running",
    });
    expect(ctx.deltas).toEqual([{ itemId: "tool_1", field: "input", delta: '{"cmd":' }]);
    expect(ctx.types("item-update")).toEqual([{ type: "item-update", itemId: "tool_1", patch: { input: '{"cmd":"ls"}' } }]);
    ctx.line({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: "tool_1", content: [{ type: "text", text: "file.txt" }] }] },
    });
    expect(ctx.types("item-final")).toEqual([{ type: "item-final", itemId: "tool_1", patch: { status: "done", output: "file.txt" } }]);
    ctx.line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "tool_1", is_error: true, content: "boom" }] } });
    expect(ctx.types("item-final")[1]).toEqual({ type: "item-final", itemId: "tool_1", patch: { status: "failed", output: "boom" } });
  });

  it("raises approval cards for can_use_tool and answers allow/deny", () => {
    const ctx = setup();
    ctx.protocol.prompt("run it");
    ctx.line({
      type: "control_request",
      request_id: "req-1",
      request: { subtype: "can_use_tool", tool_name: "Bash", display_name: "运行命令", input: { command: "ls" }, description: "需要执行" },
    });
    expect(ctx.types("item-start")[0]).toEqual({
      type: "item-start",
      itemId: "approval-req-1",
      kind: "approval",
      requestId: "req-1",
      title: "运行命令",
      options: [
        { id: "allow", label: "允许", kind: "allow_once" },
        { id: "deny", label: "拒绝", kind: "deny" },
      ],
      status: "pending",
      detail: "需要执行",
      input: '{"command":"ls"}',
    });
    expect(ctx.protocol.respond("req-1", { optionId: "allow" })).toEqual({ ok: true });
    expect(ctx.written.at(-1)).toEqual({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: "req-1",
        response: { behavior: "allow", updatedInput: { command: "ls" } },
      },
    });
    expect(ctx.types("item-final")).toEqual([
      { type: "item-final", itemId: "approval-req-1", patch: { status: "resolved", decision: { optionId: "allow", label: "允许" } } },
    ]);
    ctx.line({ type: "control_request", request_id: "req-2", request: { subtype: "can_use_tool", tool_name: "Bash" } });
    expect(ctx.protocol.respond("req-2", { optionId: "deny" })).toEqual({ ok: true });
    expect(ctx.written.at(-1).response.response).toEqual({ behavior: "deny", message: "用户拒绝" });
    expect(ctx.types("item-start")[1]).toMatchObject({ title: "Bash", itemId: "approval-req-2" });
    expect(ctx.protocol.respond("req-2", { optionId: "deny" })).toEqual({ ok: false, error: "未知或已处理的审批请求" });
    expect(ctx.protocol.respond("req-3", { optionId: "allow" })).toEqual({ ok: false, error: "未知或已处理的审批请求" });
    expect(ctx.protocol.respond("missing", { optionId: "other" })).toEqual({ ok: false, error: "未知或已处理的审批请求" });
  });

  it("rejects invalid approval options", () => {
    const ctx = setup();
    ctx.line({ type: "control_request", request_id: "req-1", request: { subtype: "can_use_tool", tool_name: "Bash" } });
    expect(ctx.protocol.respond("req-1", { optionId: "maybe" })).toEqual({ ok: false, error: "审批选项须为 allow 或 deny" });
    expect(ctx.written).toEqual([]);
  });

  it("closes turns with ok, error and cancelled statuses", () => {
    const ctx = setup();
    ctx.protocol.prompt("one");
    ctx.line({ type: "stream_event", event: { type: "message_start", message: { id: "m1" } } });
    ctx.line({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "text" } } });
    ctx.line({ type: "control_request", request_id: "req-1", request: { subtype: "can_use_tool", tool_name: "Bash" } });
    ctx.line({ type: "result", session_id: "s1", subtype: "success", is_error: false, result: "done" });
    expect(ctx.types("turn-end")).toEqual([{ type: "turn-end", status: "ok" }]);
    expect(ctx.types("item-final").map((event) => event.itemId)).toEqual(["m1b0", "approval-req-1"]);
    ctx.protocol.prompt("two");
    ctx.line({ type: "result", session_id: "s1", subtype: "error_during_execution", is_error: true, errors: ["bad thing", "second"] });
    expect(ctx.types("turn-end")[1]).toEqual({ type: "turn-end", status: "error", error: "bad thing; second" });
    ctx.protocol.prompt("three");
    ctx.protocol.cancel();
    expect(ctx.written.at(-1)).toEqual({ type: "control_request", request_id: "aw-interrupt-1", request: { subtype: "interrupt" } });
    ctx.line({ type: "result", session_id: "s1", subtype: "success", is_error: false });
    expect(ctx.types("turn-end")[2]).toEqual({ type: "turn-end", status: "cancelled" });
  });

  it("picks error text from result or subtype", () => {
    const ctx = setup();
    ctx.protocol.prompt("one");
    ctx.line({ type: "result", subtype: "error_max_turns", is_error: true, result: "too many" });
    expect(ctx.types("turn-end")[0]).toEqual({ type: "turn-end", status: "error", error: "too many" });
    ctx.protocol.prompt("two");
    ctx.line({ type: "result", subtype: "error_unknown", is_error: true });
    expect(ctx.types("turn-end")[1]).toEqual({ type: "turn-end", status: "error", error: "error_unknown" });
  });

  it("ignores cancel when idle and tolerates bad lines", () => {
    const ctx = setup();
    ctx.protocol.cancel();
    expect(ctx.written).toEqual([]);
    ctx.protocol.handleLine("not json");
    ctx.protocol.handleLine("123");
    ctx.protocol.handleLine(JSON.stringify({ type: "mystery" }));
    ctx.protocol.handleLine(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "" }] } }));
    expect(ctx.events).toEqual([]);
  });

  it("resets state on start with a session ref", () => {
    const ctx = setup({ sessionRef: "old-sess" });
    ctx.line({ type: "system", subtype: "init", session_id: "old-sess" });
    expect(ctx.metas).toEqual([]);
    expect(ctx.protocol.respond("unknown", { optionId: "allow" })).toEqual({ ok: false, error: "未知或已处理的审批请求" });
  });
});
