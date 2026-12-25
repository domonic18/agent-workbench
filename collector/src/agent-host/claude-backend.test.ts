import { realpathSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionDecision } from "../../../src/shared/constants.js";
import {
  controlFrame,
  createClaudeBackendHarness,
  waitFor,
  type ClaudeBackendHarness,
} from "./claude-backend.harness.js";

/**
 * Claude 后端适配器用例：以临时 fake claude 可执行脚本模拟 stream-json 协议。
 * 夹具（脚本与捕获对象）在 harness，这里只写断言。
 */
describe("Claude Code 后端适配器", () => {
  let h: ClaudeBackendHarness;

  beforeEach(() => {
    h = createClaudeBackendHarness();
  });

  afterEach(() => {
    h.cleanup();
  });

  it("新会话:argv 带 --session-id,stdin 写用户消息行,init 确认会话 id", async () => {
    const proc = h.spawn({
      sessionId: "sess-new",
      emit: [{ type: "system", subtype: "init", session_id: "sess-new" }],
    });
    await waitFor(() => h.capture.sessionIds.length >= 1, "init 会话 id");
    expect(h.capture.sessionIds).toEqual(["sess-new"]);

    proc.sendMessage("你好");
    await waitFor(() => h.stdinLines().length >= 1, "收到用户消息行");
    expect(h.logEntries()[0]).toMatchObject({
      argv: [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--permission-prompt-tool",
        "stdio",
        "--session-id",
        "sess-new",
      ],
      cwd: realpathSync(h.dir),
    });
    expect(h.stdinLines()[0]).toEqual({
      type: "user",
      message: { role: "user", content: "你好" },
      parent_tool_use_id: null,
      session_id: "sess-new",
    });
  });

  it("续接会话:argv 带 --resume,stdin 的 session_id 沿用续接 id", async () => {
    const proc = h.spawn({ sessionId: "unused", resumeSessionId: "sess-old" });
    proc.sendMessage("继续");
    await waitFor(() => h.stdinLines().length >= 1, "收到用户消息行");
    const started = h.logEntries()[0]!;
    expect(started.argv).toContain("--resume");
    expect(started.argv).not.toContain("--session-id");
    expect(started.argv?.at(-1)).toBe("sess-old");
    expect(h.stdinLines()[0]?.session_id).toBe("sess-old");
  });

  it("assistant 帧归一化:thinking/text/tool_use,raw 只挂该帧首个事件", async () => {
    const assistantFrame = {
      type: "assistant",
      message: {
        id: "msg_1",
        role: "assistant",
        content: [
          { type: "thinking", thinking: "先想想" },
          { type: "text", text: "好的" },
          { type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "ls" } },
        ],
      },
    };
    h.spawn({ emit: [assistantFrame] });
    await waitFor(() => h.capture.events.length >= 4, "assistant 事件");
    expect(h.capture.events).toEqual([
      { kind: "reasoning_delta", text: "先想想" },
      { kind: "text_delta", text: "好的" },
      { kind: "tool_call_start", call_id: "toolu_1", name: "Bash" },
      { kind: "tool_call_args", call_id: "toolu_1", delta: JSON.stringify({ command: "ls" }) },
    ]);
    expect(h.capture.raws[0]).toEqual(assistantFrame);
    expect(h.capture.raws.slice(1)).toEqual([undefined, undefined, undefined]);
  });

  it("user 帧的 tool_result 归一化,带 is_error", async () => {
    const toolResultFrame = {
      type: "user",
      message: {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "toolu_1", content: [{ type: "text", text: "ok" }], is_error: true },
        ],
      },
    };
    h.spawn({ emit: [toolResultFrame] });
    await waitFor(() => h.capture.events.length >= 1, "tool_result 事件");
    expect(h.capture.events[0]).toEqual({
      kind: "tool_result",
      call_id: "toolu_1",
      content: "ok",
      is_error: true,
    });
    expect(h.capture.raws[0]).toEqual(toolResultFrame);
  });

  it("can_use_tool 转 approval_request;allow 回 control_response 带 updatedInput", async () => {
    const proc = h.spawn({ emit: [controlFrame("req_1")] });
    await waitFor(() => h.capture.events.length >= 1, "approval_request");
    expect(h.capture.events[0]).toEqual({
      kind: "approval_request",
      request_id: "req_1",
      title: "Bash 需要授权",
      detail: `执行命令\n${JSON.stringify({ command: "rm -rf /tmp/x" })}`,
      call_id: "toolu_1",
    });
    expect(proc.busy()).toBe(true);
    expect(proc.respondApproval("req_unknown", "allow")).toBe(false);
    expect(proc.respondApproval("req_1", "allow")).toBe(true);
    await waitFor(() => h.stdinLines().some((line) => line.type === "control_response"), "控制应答");
    expect(h.stdinLines().find((line) => line.type === "control_response")).toEqual({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: "req_1",
        response: { behavior: "allow", updatedInput: { command: "rm -rf /tmp/x" } },
      },
    });
    // 已应答的 request_id 不再挂起:忙态归位,重复应答返回 false
    expect(proc.busy()).toBe(false);
    expect(proc.respondApproval("req_1", "allow")).toBe(false);
  });

  it("deny / cancel 回注 deny 控制应答,消息分别为 已拒绝 / 已取消", async () => {
    const cases: Array<[string, SessionDecision, Record<string, unknown>]> = [
      ["req_deny", "deny", { behavior: "deny", message: "已拒绝" }],
      ["req_cancel", "cancel", { behavior: "deny", message: "已取消" }],
    ];
    for (const [requestId, decision, expected] of cases) {
      const proc = h.spawn({ emit: [controlFrame(requestId)] });
      await waitFor(
        () => h.capture.events.some((e) => e.kind === "approval_request" && e.request_id === requestId),
        `${requestId} approval_request`,
      );
      expect(proc.respondApproval(requestId, decision)).toBe(true);
      await waitFor(
        () =>
          h.stdinLines().some(
            (line) =>
              line.type === "control_response" &&
              (line.response as Record<string, unknown> | undefined)?.request_id === requestId,
          ),
        `${requestId} 控制应答`,
      );
      const line = h.stdinLines().find(
        (entry) =>
          entry.type === "control_response" &&
          (entry.response as Record<string, unknown> | undefined)?.request_id === requestId,
      );
      expect((line?.response as Record<string, unknown> | undefined)?.response).toEqual(expected);
    }
  });

  it("不支持的 control_request 回 error 应答,免得 CLI 干等", async () => {
    h.spawn({ emit: [controlFrame("req_x", "other_request")] });
    await waitFor(() => h.stdinLines().some((line) => line.type === "control_response"), "error 应答");
    expect(h.stdinLines()[0]).toEqual({
      type: "control_response",
      response: {
        subtype: "error",
        request_id: "req_x",
        error: "unsupported control request: other_request",
      },
    });
    expect(h.capture.events).toEqual([]);
  });

  it("result 帧:success / cancelled 结局与 busy 归位", async () => {
    const proc = h.spawn({
      emit: [{ type: "result", subtype: "success", is_error: false }],
      onUser: [{ type: "result", subtype: "error_cancelled", is_error: false, terminal_reason: "user_interrupt" }],
    });
    await waitFor(() => h.capture.events.length >= 1, "success 结局");
    expect(h.capture.events[0]).toEqual({ kind: "turn_outcome", outcome: "success" });

    proc.sendMessage("继续");
    expect(proc.busy()).toBe(true);
    await waitFor(() => h.capture.events.length >= 2, "cancelled 结局");
    expect(h.capture.events[1]).toEqual({ kind: "turn_outcome", outcome: "cancelled" });
    expect(proc.busy()).toBe(false);
  });

  it("result 帧失败带原因:turn_outcome error", async () => {
    h.spawn({
      emit: [{ type: "result", subtype: "error_during_execution", is_error: true, result: "执行失败" }],
    });
    await waitFor(() => h.capture.events.length >= 1, "error 结局");
    expect(h.capture.events[0]).toEqual({ kind: "turn_outcome", outcome: "error", error: "执行失败" });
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
