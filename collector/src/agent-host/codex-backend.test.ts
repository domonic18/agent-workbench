import { realpathSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createCodexBackendHarness,
  waitFor,
  type CodexBackendHarness,
} from "./codex-backend.harness.js";

/**
 * Codex 后端适配器用例：以临时 fake codex 可执行脚本模拟 `codex app-server`
 * 的 JSON-RPC 协议。夹具（脚本与捕获对象）在 harness，这里只写断言。
 */
describe("Codex 后端适配器", () => {
  let h: CodexBackendHarness;

  beforeEach(() => {
    h = createCodexBackendHarness();
  });

  afterEach(() => {
    h.cleanup();
  });

  it("新会话:argv 为 app-server,初始化建线程,排队消息随线程就绪发出并归一化", async () => {
    const deltaFrame = {
      jsonrpc: "2.0",
      method: "item/agentMessage/delta",
      params: { itemId: "m1", delta: "你好" },
    };
    const onTurn = [
      deltaFrame,
      { jsonrpc: "2.0", method: "item/reasoning/summaryTextDelta", params: { itemId: "r1", delta: "想想" } },
      { jsonrpc: "2.0", method: "turn/completed", params: { turn: { status: "completed" } } },
    ];
    const proc = h.spawn({ onTurn });
    proc.sendMessage("在吗");
    await waitFor(() => h.capture.events.length >= 3, "turn 事件");

    expect(h.logEntries()[0]).toMatchObject({
      argv: ["app-server"],
      cwd: realpathSync(h.dir),
    });
    expect(h.capture.sessionIds).toEqual(["thr_1"]);
    expect(h.capture.events).toEqual([
      { kind: "text_delta", text: "你好" },
      { kind: "reasoning_delta", text: "想想" },
      { kind: "turn_outcome", outcome: "success" },
    ]);
    expect(h.capture.raws[0]).toEqual(deltaFrame);
    const lines = h.stdinLines();
    expect(lines.map((line) => line.method)).toEqual([
      "initialize",
      "initialized",
      "thread/start",
      "turn/start",
    ]);
    expect(lines[2]).toMatchObject({
      params: { cwd: h.dir, approvalPolicy: "on-request", sandbox: "workspace-write" },
    });
    expect(lines[3]).toMatchObject({
      params: { threadId: "thr_1", input: [{ type: "text", text: "在吗" }] },
    });
    expect(proc.busy()).toBe(false);
  });

  it("续接会话:带 resumeSessionId 走 thread/resume,不再 thread/start", async () => {
    h.spawn({ resumeSessionId: "thr_old" });
    await waitFor(() => h.capture.sessionIds.length >= 1, "会话 id");
    expect(h.capture.sessionIds).toEqual(["thr_old"]);
    const lines = h.stdinLines();
    expect(lines.map((line) => line.method)).toEqual([
      "initialize",
      "initialized",
      "thread/resume",
    ]);
    expect(lines[2]).toMatchObject({ params: { threadId: "thr_old" } });
  });

  it("条目通知归一化:文本/推理流、工具起止与结果;流式条目完成不重复文本", async () => {
    const proc = h.spawn({
      onTurn: [
        { method: "item/reasoning/summaryTextDelta", params: { itemId: "r1", delta: "想" } },
        { method: "item/agentMessage/delta", params: { itemId: "m1", delta: "好" } },
        {
          method: "item/started",
          params: { item: { type: "commandExecution", id: "call_1", command: "ls -la", cwd: "/work" } },
        },
        {
          method: "item/completed",
          params: {
            item: {
              type: "commandExecution",
              id: "call_1",
              command: "ls -la",
              aggregatedOutput: "ok\n",
              exitCode: 0,
              status: "completed",
            },
          },
        },
        {
          method: "item/completed",
          params: { item: { type: "agentMessage", id: "m1", content: [{ type: "text", text: "好" }] } },
        },
        {
          method: "item/completed",
          params: { item: { type: "reasoning", id: "r1", summary: [{ text: "想" }] } },
        },
        { method: "turn/completed", params: { turn: { status: "completed" } } },
      ],
    });
    await waitFor(() => h.capture.sessionIds.length >= 1, "会话 id");
    proc.sendMessage("执行");
    await waitFor(() => h.capture.events.length >= 6, "条目事件");

    expect(h.capture.events).toEqual([
      { kind: "reasoning_delta", text: "想" },
      { kind: "text_delta", text: "好" },
      { kind: "tool_call_start", call_id: "call_1", name: "shell" },
      { kind: "tool_call_args", call_id: "call_1", delta: JSON.stringify({ command: "ls -la", cwd: "/work" }) },
      { kind: "tool_result", call_id: "call_1", content: "ok\n" },
      { kind: "turn_outcome", outcome: "success" },
    ]);
    expect(proc.busy()).toBe(false);
  });

  it("无流式增量的条目完成时兜底产出文本/推理/工具结果", async () => {
    const proc = h.spawn({
      onTurn: [
        {
          method: "item/completed",
          params: { item: { type: "agentMessage", id: "m2", content: [{ type: "text", text: "完整" }] } },
        },
        {
          method: "item/completed",
          params: { item: { type: "reasoning", id: "r2", summary: [{ text: "思考" }] } },
        },
        {
          method: "item/completed",
          params: {
            item: { type: "commandExecution", id: "call_2", command: "false", exitCode: 2, status: "completed" },
          },
        },
        { method: "turn/completed", params: { turn: { status: "completed" } } },
      ],
    });
    await waitFor(() => h.capture.sessionIds.length >= 1, "会话 id");
    proc.sendMessage("执行");
    await waitFor(() => h.capture.events.length >= 6, "兜底事件");

    expect(h.capture.events).toEqual([
      { kind: "text_delta", text: "完整" },
      { kind: "reasoning_delta", text: "思考" },
      { kind: "tool_call_start", call_id: "call_2", name: "shell" },
      { kind: "tool_call_args", call_id: "call_2", delta: JSON.stringify({ command: "false" }) },
      { kind: "tool_result", call_id: "call_2", content: "exit 2", is_error: true },
      { kind: "turn_outcome", outcome: "success" },
    ]);
    expect(proc.busy()).toBe(false);
  });

  it("旧版 codex/event 通知:文本/推理/命令起止/完成归一化,有流式增量时不重复兜底文本", async () => {
    const proc = h.spawn({
      onTurn: [
        { method: "codex/event", params: { msg: { type: "agent_message_delta", delta: "旧" } } },
        { method: "codex/event", params: { msg: { type: "agent_message", message: "旧" } } },
        { method: "codex/event", params: { msg: { type: "agent_reasoning_delta", delta: "思" } } },
        {
          method: "codex/event",
          params: { msg: { type: "exec_command_begin", call_id: "c1", command: "echo hi" } },
        },
        {
          method: "codex/event",
          params: {
            msg: { type: "exec_command_end", call_id: "c1", exit_code: 1, aggregated_output: "bad" },
          },
        },
        { method: "codex/event", params: { msg: { type: "task_complete" } } },
      ],
    });
    await waitFor(() => h.capture.sessionIds.length >= 1, "会话 id");
    proc.sendMessage("执行");
    await waitFor(() => h.capture.events.length >= 6, "旧版事件");

    expect(h.capture.events).toEqual([
      { kind: "text_delta", text: "旧" },
      { kind: "reasoning_delta", text: "思" },
      { kind: "tool_call_start", call_id: "c1", name: "shell" },
      { kind: "tool_call_args", call_id: "c1", delta: JSON.stringify({ command: "echo hi" }) },
      { kind: "tool_result", call_id: "c1", content: "bad", is_error: true },
      { kind: "turn_outcome", outcome: "success" },
    ]);
  });

  it("旧版 turn_aborted 归一化为 cancelled 结局", async () => {
    const proc = h.spawn({
      onTurn: [{ method: "codex/event", params: { msg: { type: "turn_aborted" } } }],
    });
    await waitFor(() => h.capture.sessionIds.length >= 1, "会话 id");
    proc.sendMessage("执行");
    await waitFor(() => h.capture.events.length >= 1, "中断结局");
    expect(h.capture.events[0]).toEqual({ kind: "turn_outcome", outcome: "cancelled" });
    expect(proc.busy()).toBe(false);
  });

  it("turn/completed 失败与中断结局,以及 error 通知记因", async () => {
    const failed = h.spawn({
      onTurn: [
        { method: "turn/completed", params: { turn: { status: "failed", error: { message: "上游失败" } } } },
      ],
    });
    await waitFor(() => h.capture.sessionIds.length >= 1, "failed 会话");
    failed.sendMessage("一");
    await waitFor(() => h.capture.events.length >= 1, "failed 结局");
    expect(h.capture.events[0]).toEqual({
      kind: "turn_outcome",
      outcome: "error",
      error: "上游失败",
    });

    const interrupted = h.spawn({
      onTurn: [{ method: "turn/completed", params: { turn: { status: "interrupted" } } }],
    });
    await waitFor(() => h.capture.sessionIds.length >= 2, "interrupted 会话");
    interrupted.sendMessage("二");
    await waitFor(() => h.capture.events.length >= 2, "interrupted 结局");
    expect(h.capture.events[1]).toEqual({ kind: "turn_outcome", outcome: "cancelled" });

    const errored = h.spawn({
      onTurn: [
        { method: "error", params: { error: { message: "通知里的错" } } },
        { method: "turn/completed", params: { turn: { status: "" } } },
      ],
    });
    await waitFor(() => h.capture.sessionIds.length >= 3, "error 通知会话");
    errored.sendMessage("三");
    await waitFor(() => h.capture.events.length >= 3, "error 通知结局");
    expect(h.capture.events[2]).toEqual({
      kind: "turn_outcome",
      outcome: "error",
      error: "通知里的错",
    });
  });

  it("初始化/线程/turn/start 失败均产出 error 结局且释放忙态", async () => {
    const init = h.spawn({ initError: "初始化被拒" });
    init.sendMessage("你好");
    await waitFor(() => h.capture.events.length >= 1, "初始化失败");
    expect(h.capture.events[0]).toEqual({
      kind: "turn_outcome",
      outcome: "error",
      error: "初始化被拒",
    });
    expect(init.busy()).toBe(false);

    const thread = h.spawn({ threadError: "线程无法建立" });
    thread.sendMessage("你好");
    await waitFor(() => h.capture.events.length >= 2, "线程失败");
    expect(h.capture.events[1]).toEqual({
      kind: "turn_outcome",
      outcome: "error",
      error: "线程无法建立",
    });
    expect(thread.busy()).toBe(false);

    const turn = h.spawn({ turnError: "轮次被拒" });
    await waitFor(() => h.capture.sessionIds.length >= 1, "会话 id");
    turn.sendMessage("执行");
    await waitFor(() => h.capture.events.length >= 3, "turn 失败");
    expect(h.capture.events[2]).toEqual({
      kind: "turn_outcome",
      outcome: "error",
      error: "轮次被拒",
    });
    expect(turn.busy()).toBe(false);
  });

  it("轮次处理中再 sendMessage 抛错", async () => {
    const proc = h.spawn({ onTurn: [] });
    await waitFor(() => h.capture.sessionIds.length >= 1, "会话 id");
    proc.sendMessage("一");
    expect(proc.busy()).toBe(true);
    expect(() => proc.sendMessage("二")).toThrow("后端正在处理上一轮");
  });

  it("进程退出回调 onExit,退出后 sendMessage 抛错", async () => {
    const proc = h.spawn({ exitAfterMs: 60, exitCode: 3 });
    await waitFor(() => h.capture.exits.length >= 1, "退出回调");
    expect(h.capture.exits[0]).toEqual({ code: 3, signal: null });
    expect(() => proc.sendMessage("晚了")).toThrow("后端进程未就绪");
  });

  it("kill 终止后端进程并回调 onExit", async () => {
    const proc = h.spawn();
    proc.kill();
    await waitFor(() => h.capture.exits.length >= 1, "kill 退出回调");
    expect(h.capture.exits).toHaveLength(1);
  });
});
