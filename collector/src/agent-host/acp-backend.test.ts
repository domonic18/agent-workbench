import { realpathSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createAcpBackendHarness,
  waitFor,
  type AcpBackendHarness,
} from "./acp-backend.harness.js";

function update(sessionUpdate: string, rest: Record<string, unknown> = {}) {
  return {
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "sess_acp_1", update: { sessionUpdate, ...rest } },
  };
}

function chunk(kind: "agent_message_chunk" | "agent_thought_chunk", text: string) {
  return update(kind, { content: { type: "text", text } });
}

describe("ACP 后端适配器", () => {
  let h: AcpBackendHarness;

  beforeEach(() => {
    h = createAcpBackendHarness();
  });

  afterEach(() => {
    h.cleanup();
  });

  it("新会话:initialize → session/new → 排队消息发 prompt,流式与工具事件归一化", async () => {
    const first = chunk("agent_message_chunk", "你好");
    const onPrompt = [
      first,
      chunk("agent_thought_chunk", "想"),
      update("tool_call", {
        toolCallId: "t1",
        title: "Bash",
        kind: "execute",
        rawInput: { command: "ls" },
      }),
      update("tool_call_update", {
        toolCallId: "t1",
        status: "completed",
        content: [{ type: "content", content: { type: "text", text: "ok" } }],
      }),
      chunk("agent_message_chunk", "世界"),
    ];
    const proc = h.spawn({ onPrompt });
    proc.sendMessage("执行");
    await waitFor(() => h.capture.events.length >= 7, "轮次事件");

    expect(h.logEntries()[0]).toMatchObject({
      argv: ["--acp"],
      cwd: realpathSync(h.dir),
    });
    expect(h.capture.sessionIds).toEqual(["sess_acp_1"]);
    expect(h.capture.events).toEqual([
      { kind: "text_delta", text: "你好" },
      { kind: "reasoning_delta", text: "想" },
      { kind: "tool_call_start", call_id: "t1", name: "Bash" },
      { kind: "tool_call_args", call_id: "t1", delta: '{"command":"ls"}' },
      { kind: "tool_result", call_id: "t1", content: "ok" },
      { kind: "text_delta", text: "世界" },
      { kind: "turn_outcome", outcome: "success" },
    ]);
    expect(h.capture.raws[0]).toEqual(first);
    expect(h.capture.raws[3]).toBeUndefined();
    const lines = h.stdinLines();
    expect(lines.map((line) => line.method)).toEqual([
      "initialize",
      "session/new",
      "session/prompt",
    ]);
    expect(lines[0]).toMatchObject({
      params: {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: { name: "agent-workbench", version: "1.0.0" },
      },
    });
    expect(lines[1]).toMatchObject({ params: { cwd: h.dir, mcpServers: [] } });
    expect(lines[2]).toMatchObject({
      params: { sessionId: "sess_acp_1", prompt: [{ type: "text", text: "执行" }] },
    });
    expect(proc.busy()).toBe(false);
  });

  it("续接会话:能力含 resume 走 session/resume,不再 session/new", async () => {
    const proc = h.spawn({
      resumeSessionId: "sess_old",
      caps: { sessionCapabilities: { resume: {} } },
      onPrompt: [chunk("agent_message_chunk", "续上")],
    });
    await waitFor(() => h.capture.sessionIds.length >= 1, "会话 id");
    expect(h.capture.sessionIds).toEqual(["sess_old"]);
    proc.sendMessage("继续");
    await waitFor(() => h.capture.events.length >= 2, "续接轮次");
    expect(h.capture.events).toEqual([
      { kind: "text_delta", text: "续上" },
      { kind: "turn_outcome", outcome: "success" },
    ]);
    const lines = h.stdinLines();
    expect(lines.map((line) => line.method)).toEqual([
      "initialize",
      "session/resume",
      "session/prompt",
    ]);
    expect(lines[1]).toMatchObject({
      params: { sessionId: "sess_old", cwd: h.dir, mcpServers: [] },
    });
    expect(lines[2]).toMatchObject({ params: { sessionId: "sess_old" } });
  });

  it("仅支持 loadSession 时走 session/load,应答前回放的历史更新不进新轮", async () => {
    const proc = h.spawn({
      resumeSessionId: "sess_old",
      caps: { loadSession: true },
      onResume: [chunk("agent_message_chunk", "旧历史")],
      onPrompt: [chunk("agent_message_chunk", "新回答")],
    });
    await waitFor(() => h.capture.sessionIds.length >= 1, "会话 id");
    expect(h.capture.events).toEqual([]);
    proc.sendMessage("继续");
    await waitFor(() => h.capture.events.length >= 2, "新轮事件");
    expect(h.capture.events).toEqual([
      { kind: "text_delta", text: "新回答" },
      { kind: "turn_outcome", outcome: "success" },
    ]);
    expect(h.stdinLines().map((line) => line.method)).toEqual([
      "initialize",
      "session/load",
      "session/prompt",
    ]);
  });

  it("后端不宣告 resume/load 能力时恢复失败并产出 error 结局", async () => {
    const proc = h.spawn({ resumeSessionId: "sess_old" });
    proc.sendMessage("你好");
    await waitFor(() => h.capture.events.length >= 1, "恢复失败结局");
    expect(h.capture.events[0]).toEqual({
      kind: "turn_outcome",
      outcome: "error",
      error: "后端不支持恢复既有会话",
    });
    expect(proc.busy()).toBe(false);
    expect(() => proc.sendMessage("再来")).toThrow("后端不支持恢复既有会话");
  });

  it("初始化/session/new/prompt 失败均产出 error 结局", async () => {
    const init = h.spawn({ initError: "初始化被拒" });
    init.sendMessage("你好");
    await waitFor(() => h.capture.events.length >= 1, "初始化失败");
    expect(h.capture.events[0]).toEqual({
      kind: "turn_outcome",
      outcome: "error",
      error: "初始化被拒",
    });
    expect(init.busy()).toBe(false);

    const session = h.spawn({ sessionError: "会话无法建立" });
    session.sendMessage("你好");
    await waitFor(() => h.capture.events.length >= 2, "会话失败");
    expect(h.capture.events[1]).toEqual({
      kind: "turn_outcome",
      outcome: "error",
      error: "会话无法建立",
    });

    const prompt = h.spawn({ promptError: "轮次被拒" });
    await waitFor(() => h.capture.sessionIds.length >= 1, "prompt 会话 id");
    prompt.sendMessage("执行");
    await waitFor(() => h.capture.events.length >= 3, "prompt 失败");
    expect(h.capture.events[2]).toEqual({
      kind: "turn_outcome",
      outcome: "error",
      error: "轮次被拒",
    });
    expect(prompt.busy()).toBe(false);
  });

  it("stopReason 映射:cancelled → cancelled,refusal → error;max_tokens → success", async () => {
    const cancelled = h.spawn({ stop: "cancelled" });
    await waitFor(() => h.capture.sessionIds.length >= 1, "cancelled 会话");
    cancelled.sendMessage("一");
    await waitFor(() => h.capture.events.length >= 1, "cancelled 结局");
    expect(h.capture.events[0]).toEqual({ kind: "turn_outcome", outcome: "cancelled" });

    const refused = h.spawn({ stop: "refusal" });
    await waitFor(() => h.capture.sessionIds.length >= 2, "refusal 会话");
    refused.sendMessage("二");
    await waitFor(() => h.capture.events.length >= 2, "refusal 结局");
    expect(h.capture.events[1]).toEqual({
      kind: "turn_outcome",
      outcome: "error",
      error: "模型拒绝继续该请求",
    });

    const maxed = h.spawn({ stop: "max_tokens" });
    await waitFor(() => h.capture.sessionIds.length >= 3, "max_tokens 会话");
    maxed.sendMessage("三");
    await waitFor(() => h.capture.events.length >= 3, "max_tokens 结局");
    expect(h.capture.events[2]).toEqual({ kind: "turn_outcome", outcome: "success" });
  });

  it("轮次处理中 busy 为真且再 sendMessage 抛错", async () => {
    const proc = h.spawn({ onPrompt: [], holdPrompt: true });
    await waitFor(() => h.capture.sessionIds.length >= 1, "会话 id");
    proc.sendMessage("一");
    expect(proc.busy()).toBe(true);
    expect(() => proc.sendMessage("二")).toThrow("后端正在处理上一轮");
  });

  it("进程退出回调 onExit,退出后 sendMessage 抛错;kill 终止进程", async () => {
    const exiting = h.spawn({ exitAfterMs: 60, exitCode: 3 });
    await waitFor(() => h.capture.exits.length >= 1, "退出回调");
    expect(h.capture.exits[0]).toEqual({ code: 3, signal: null });
    expect(() => exiting.sendMessage("晚了")).toThrow("后端进程未就绪");

    const killed = h.spawn();
    killed.kill();
    await waitFor(() => h.capture.exits.length >= 2, "kill 退出回调");
    expect(h.capture.exits).toHaveLength(2);
  });
});
