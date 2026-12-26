import { describe, expect, it } from "vitest";
import { createAcpProtocol } from "./acp.js";

function setup(opts = {}) {
  const written = [];
  const events = [];
  const deltas = [];
  const metas = [];
  const protocol = createAcpProtocol({
    write: (line) => written.push(JSON.parse(line)),
    emit: (event) => events.push(event),
    delta: (itemId, field, delta) => deltas.push({ itemId, field, delta }),
    meta: (patch) => metas.push(patch),
  });
  protocol.start(opts);
  const ctx = {
    protocol,
    written,
    events,
    deltas,
    metas,
    line: (message) => protocol.handleLine(JSON.stringify(message)),
    update: (update) => ctx.line({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess-1", update } }),
    types: (type) => events.filter((event) => event.type === type),
    lastWritten: () => written[written.length - 1],
  };
  ctx.handshake = () => {
    ctx.line({ jsonrpc: "2.0", id: 1, result: {} });
    ctx.line({ jsonrpc: "2.0", id: 2, result: { sessionId: "sess-1" } });
  };
  ctx.ready = (opts2) => {
    const other = setup(opts2);
    other.handshake();
    return other;
  };
  return ctx;
}

describe("acp handshake", () => {
  it("initializes, creates a session and flushes queued prompts", () => {
    const ctx = setup({ cwd: "/w" });
    expect(ctx.written[0]).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: "agent-workbench", title: "Agent Workbench", version: "0.1.0" },
      },
    });
    ctx.protocol.prompt("hi");
    expect(ctx.written).toHaveLength(1);
    ctx.line({ jsonrpc: "2.0", id: 1, result: {} });
    expect(ctx.lastWritten()).toEqual({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: "/w", mcpServers: [] } });
    ctx.line({ jsonrpc: "2.0", id: 2, result: { sessionId: "sess-1" } });
    expect(ctx.metas).toEqual([{ sessionRef: "sess-1" }]);
    expect(ctx.lastWritten()).toEqual({
      jsonrpc: "2.0",
      id: 3,
      method: "session/prompt",
      params: { sessionId: "sess-1", prompt: [{ type: "text", text: "hi" }] },
    });
  });

  it("resumes an existing session and falls back to session/load", () => {
    const ctx = setup({ cwd: "/w", sessionRef: "old" });
    ctx.line({ jsonrpc: "2.0", id: 1, result: {} });
    expect(ctx.lastWritten()).toEqual({
      jsonrpc: "2.0",
      id: 2,
      method: "session/resume",
      params: { sessionId: "old", cwd: "/w", mcpServers: [] },
    });
    ctx.line({ jsonrpc: "2.0", id: 2, error: { code: 1, message: "missing" } });
    expect(ctx.lastWritten()).toEqual({
      jsonrpc: "2.0",
      id: 3,
      method: "session/load",
      params: { sessionId: "old", cwd: "/w", mcpServers: [] },
    });
    ctx.line({ jsonrpc: "2.0", id: 3, result: {} });
    expect(ctx.metas).toEqual([{ sessionRef: "old" }]);
  });

  it("applies permission mode via session/set_mode once ready", () => {
    const ctx = setup({ cwd: "/w", permissionMode: "ask" });
    ctx.line({ jsonrpc: "2.0", id: 1, result: {} });
    ctx.line({ jsonrpc: "2.0", id: 2, result: { sessionId: "sess-1" } });
    expect(ctx.written[2]).toEqual({
      jsonrpc: "2.0",
      id: 3,
      method: "session/set_mode",
      params: { sessionId: "sess-1", modeId: "ask" },
    });
    ctx.protocol.prompt("hi");
    expect(ctx.lastWritten()).toMatchObject({ method: "session/prompt", params: { sessionId: "sess-1" } });
  });

  it("reports handshake failures as error items", () => {
    const initFail = setup();
    initFail.line({ jsonrpc: "2.0", id: 1, error: { code: -1, message: "boom" } });
    expect(initFail.types("item-start")[0]).toMatchObject({ itemId: "acp-error-2", kind: "error", status: "failed" });
    expect(initFail.types("item-start")[0].text).toContain("initialize 失败：boom");

    const newFail = setup({ cwd: "/w" });
    newFail.protocol.prompt("hi");
    newFail.line({ jsonrpc: "2.0", id: 1, result: {} });
    newFail.line({ jsonrpc: "2.0", id: 2, error: { code: 1, message: "nope" } });
    expect(newFail.types("item-start")[0].text).toContain("创建会话失败：nope");
    expect(newFail.types("turn-end")[0]).toMatchObject({ status: "error" });

    const missing = setup({ cwd: "/w" });
    missing.line({ jsonrpc: "2.0", id: 1, result: {} });
    missing.line({ jsonrpc: "2.0", id: 2, result: {} });
    expect(missing.types("item-start")[0].text).toBe("会话响应缺少 sessionId");
  });
});

describe("acp session updates", () => {
  it("streams message and thought chunks and finalizes on transition", () => {
    const ctx = setup().ready({ cwd: "/w" });
    ctx.protocol.prompt("go");
    ctx.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hel" } });
    ctx.update({ sessionUpdate: "agent_message_chunk", content: "lo" });
    expect(ctx.types("item-start")).toEqual([{ type: "item-start", itemId: "acp-m1", kind: "assistant" }]);
    expect(ctx.deltas).toEqual([
      { itemId: "acp-m1", field: "text", delta: "Hel" },
      { itemId: "acp-m1", field: "text", delta: "lo" },
    ]);
    ctx.update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "why" } });
    expect(ctx.types("item-final")).toEqual([{ type: "item-final", itemId: "acp-m1", patch: { text: "Hello" } }]);
    expect(ctx.types("item-start")[1]).toEqual({ type: "item-start", itemId: "acp-t2", kind: "reasoning" });
    ctx.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "next" } });
    expect(ctx.types("item-final")[1]).toEqual({ type: "item-final", itemId: "acp-t2", patch: { text: "why" } });
    ctx.update({ sessionUpdate: "agent_message_chunk", content: "" });
    ctx.update({ sessionUpdate: "unknown_update" });
    expect(ctx.deltas).toHaveLength(4);
  });

  it("tracks tool calls and updates to terminal states", () => {
    const ctx = setup().ready({ cwd: "/w" });
    ctx.protocol.prompt("go");
    ctx.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "running" } });
    ctx.update({
      sessionUpdate: "tool_call",
      toolCallId: "tc-1",
      title: "运行 ls",
      kind: "bash",
      status: "in_progress",
      rawInput: { command: "ls" },
    });
    expect(ctx.types("item-final")[0]).toEqual({ type: "item-final", itemId: "acp-m1", patch: { text: "running" } });
    expect(ctx.types("item-start")[1]).toEqual({
      type: "item-start",
      itemId: "tc-1",
      kind: "tool",
      toolName: "bash",
      title: "运行 ls",
      status: "running",
      input: '{"command":"ls"}',
    });
    ctx.update({ sessionUpdate: "tool_call_update", toolCallId: "tc-1", status: "in_progress", title: "运行 ls -la" });
    expect(ctx.types("item-update")).toEqual([{ type: "item-update", itemId: "tc-1", patch: { status: "running", title: "运行 ls -la" } }]);
    ctx.update({
      sessionUpdate: "tool_call_update",
      toolCallId: "tc-1",
      status: "completed",
      content: [{ type: "text", text: "file1" }, { type: "diff", path: "/a" }],
    });
    expect(ctx.types("item-final")[1]).toEqual({
      type: "item-final",
      itemId: "tc-1",
      patch: { output: "file1\ndiff /a", status: "done" },
    });
    ctx.update({ sessionUpdate: "tool_call_update", toolCallId: "tc-2", status: "failed", rawOutput: "err" });
    expect(ctx.types("item-start")[2]).toEqual({ type: "item-start", itemId: "tc-2", kind: "tool", toolName: "tool", title: "tool", status: "running" });
    expect(ctx.types("item-final")[2]).toEqual({ type: "item-final", itemId: "tc-2", patch: { output: "err", status: "failed" } });
    ctx.update({ sessionUpdate: "tool_call_update", toolCallId: "tc-1", status: "weird" });
    ctx.update({ sessionUpdate: "tool_call", title: "no id" });
    expect(ctx.events).toHaveLength(7);
  });
});

describe("acp permission requests", () => {
  it("raises approval cards, allows/denies and supports cancel", () => {
    const ctx = setup().ready({ cwd: "/w" });
    ctx.protocol.prompt("go");
    ctx.line({
      jsonrpc: "2.0",
      id: 10,
      method: "session/request_permission",
      params: {
        toolCall: { title: "执行命令", kind: "bash" },
        options: [
          { optionId: "allow", name: "允许", kind: "allow_once" },
          { optionId: "deny", name: "拒绝", kind: "reject" },
        ],
      },
    });
    expect(ctx.types("item-start")[0]).toEqual({
      type: "item-start",
      itemId: "acp-perm-10",
      kind: "approval",
      requestId: "10",
      title: "执行命令",
      options: [
        { id: "allow", label: "允许", kind: "allow_once" },
        { id: "deny", label: "拒绝", kind: "reject" },
      ],
      status: "pending",
      detail: "bash",
    });
    expect(ctx.protocol.respond("10", { optionId: "allow" })).toEqual({ ok: true });
    expect(ctx.lastWritten()).toEqual({ jsonrpc: "2.0", id: 10, result: { outcome: { outcome: "selected", optionId: "allow" } } });
    expect(ctx.types("item-final")[0]).toEqual({
      type: "item-final",
      itemId: "acp-perm-10",
      patch: { status: "resolved", decision: { optionId: "allow" } },
    });
    expect(ctx.protocol.respond("10", { optionId: "allow" })).toEqual({ ok: false, error: "未知或已处理的权限请求" });

    ctx.line({
      jsonrpc: "2.0",
      id: 11,
      method: "session/request_permission",
      params: { options: [{ optionId: "x" }, { optionId: "y", name: "取消", kind: "allow_always" }] },
    });
    expect(ctx.types("item-start")[1]).toEqual({
      type: "item-start",
      itemId: "acp-perm-11",
      kind: "approval",
      requestId: "11",
      title: "工具权限请求",
      options: [
        { id: "x", label: "x", kind: "allow_once" },
        { id: "y", label: "取消", kind: "allow_always" },
      ],
      status: "pending",
    });
    expect(ctx.protocol.respond("11", { optionId: "bogus" })).toEqual({ ok: false, error: "无效的权限选项" });
    expect(ctx.protocol.respond("11", { optionId: "cancel" })).toEqual({ ok: true });
    expect(ctx.lastWritten()).toEqual({ jsonrpc: "2.0", id: 11, result: { outcome: { outcome: "cancelled" } } });
    expect(ctx.types("item-final")[1]).toEqual({ type: "item-final", itemId: "acp-perm-11", patch: { status: "cancelled" } });
  });

  it("auto-cancels permission requests without options", () => {
    const ctx = setup().ready({ cwd: "/w" });
    ctx.line({ jsonrpc: "2.0", id: 12, method: "session/request_permission", params: { options: [] } });
    expect(ctx.lastWritten()).toEqual({ jsonrpc: "2.0", id: 12, result: { outcome: { outcome: "cancelled" } } });
    expect(ctx.events).toEqual([]);
  });

  it("rejects unknown server requests", () => {
    const ctx = setup().ready({ cwd: "/w" });
    ctx.line({ jsonrpc: "2.0", id: 99, method: "x/y" });
    expect(ctx.lastWritten()).toEqual({ jsonrpc: "2.0", id: 99, error: { code: -32601, message: "method not supported" } });
  });
});

describe("acp prompt lifecycle", () => {
  it("closes turns for ok, refusal, cancelled and error responses", () => {
    const ctx = setup().ready({ cwd: "/w" });
    ctx.protocol.prompt("one");
    ctx.line({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } });
    expect(ctx.types("turn-end")).toEqual([{ type: "turn-end", status: "ok" }]);

    ctx.protocol.prompt("two");
    ctx.line({ jsonrpc: "2.0", id: 4, result: { stopReason: "refusal" } });
    expect(ctx.types("turn-end")[1]).toEqual({ type: "turn-end", status: "error", error: "Agent 拒绝执行该请求" });

    ctx.protocol.prompt("three");
    ctx.protocol.cancel();
    expect(ctx.lastWritten()).toEqual({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: "sess-1" } });
    ctx.line({ jsonrpc: "2.0", id: 5, result: { stopReason: "cancelled" } });
    expect(ctx.types("turn-end")[2]).toEqual({ type: "turn-end", status: "cancelled" });

    ctx.protocol.prompt("four");
    ctx.line({ jsonrpc: "2.0", id: 6, error: { code: 1, message: "bad" } });
    expect(ctx.types("item-start")[0]).toEqual({
      type: "item-start",
      itemId: "acp-error-7",
      kind: "error",
      text: "执行失败：bad (code=1)",
      status: "failed",
    });
    expect(ctx.types("turn-end")[3]).toEqual({ type: "turn-end", status: "error", error: "执行失败：bad (code=1)" });
  });

  it("finalizes open items and cancels pending permissions when the prompt closes", () => {
    const ctx = setup().ready({ cwd: "/w" });
    ctx.protocol.prompt("one");
    ctx.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "partial" } });
    ctx.line({
      jsonrpc: "2.0",
      id: 10,
      method: "session/request_permission",
      params: { toolCall: { title: "t" }, options: [{ optionId: "a", name: "A", kind: "allow_once" }] },
    });
    ctx.line({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } });
    expect(ctx.lastWritten()).toEqual({ jsonrpc: "2.0", id: 10, result: { outcome: { outcome: "cancelled" } } });
    expect(ctx.types("item-final")).toEqual([
      { type: "item-final", itemId: "acp-m1", patch: { text: "partial" } },
      { type: "item-final", itemId: "acp-perm-10", patch: { status: "cancelled" } },
    ]);
    expect(ctx.types("turn-end")).toEqual([{ type: "turn-end", status: "ok" }]);
  });

  it("tolerates invalid lines", () => {
    const ctx = setup().ready({ cwd: "/w" });
    ctx.protocol.handleLine("not json");
    ctx.protocol.handleLine(JSON.stringify({ jsonrpc: "2.0", method: "session/update" }));
    ctx.protocol.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 50 }));
    expect(ctx.events).toEqual([]);
    expect(ctx.protocol.respond("50", { optionId: "x" })).toEqual({ ok: false, error: "未知或已处理的权限请求" });
  });
});
