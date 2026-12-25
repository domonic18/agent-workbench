import { describe, expect, it } from "vitest";
import {
  acpCatalogEntry,
  acpPermissionResult,
  acpPermissionSpec,
  acpStopOutcome,
  acpUpdateEvents,
  createAcpTurnState,
  resetAcpTurnState,
  type AcpPermissionOption,
} from "./acp-protocol.js";

describe("ACP 更新归一化", () => {
  it("文本与思考分片产出 delta,空文本与未知更新忽略", () => {
    const state = createAcpTurnState();
    expect(
      acpUpdateEvents(
        { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "你好" } },
        state,
      ),
    ).toEqual([{ kind: "text_delta", text: "你好" }]);
    expect(
      acpUpdateEvents(
        { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "想想" } },
        state,
      ),
    ).toEqual([{ kind: "reasoning_delta", text: "想想" }]);
    expect(
      acpUpdateEvents(
        { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "" } },
        state,
      ),
    ).toEqual([]);
    expect(acpUpdateEvents({ sessionUpdate: "plan" }, state)).toEqual([]);
    expect(acpUpdateEvents({ sessionUpdate: "usage_update" }, state)).toEqual([]);
  });

  it("工具调用:起调用 + 原始入参,完成时产出结果;重复完成不重复产出", () => {
    const state = createAcpTurnState();
    const start = { sessionUpdate: "tool_call", toolCallId: "t1", title: "Bash", rawInput: { command: "ls" } };
    expect(acpUpdateEvents(start, state)).toEqual([
      { kind: "tool_call_start", call_id: "t1", name: "Bash" },
      { kind: "tool_call_args", call_id: "t1", delta: '{"command":"ls"}' },
    ]);
    const completed = {
      sessionUpdate: "tool_call_update",
      toolCallId: "t1",
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "ok" } }],
    };
    expect(acpUpdateEvents(completed, state)).toEqual([
      { kind: "tool_result", call_id: "t1", content: "ok" },
    ]);
    expect(acpUpdateEvents(completed, state)).toEqual([]);
    expect(acpUpdateEvents({ sessionUpdate: "tool_call", rawInput: {} }, state)).toEqual([]);
  });

  it("未收到 tool_call 直接来 update 时补起调用,失败带 is_error,结果缺省文案兜底", () => {
    const state = createAcpTurnState();
    expect(
      acpUpdateEvents(
        { sessionUpdate: "tool_call_update", toolCallId: "t2", kind: "read", rawInput: { path: "a" } },
        state,
      ),
    ).toEqual([
      { kind: "tool_call_start", call_id: "t2", name: "read" },
      { kind: "tool_call_args", call_id: "t2", delta: '{"path":"a"}' },
    ]);
    expect(
      acpUpdateEvents(
        { sessionUpdate: "tool_call_update", toolCallId: "t2", status: "failed", rawOutput: { error: "x" } },
        state,
      ),
    ).toEqual([
      { kind: "tool_result", call_id: "t2", content: '{"error":"x"}', is_error: true },
    ]);

    expect(
      acpUpdateEvents({ sessionUpdate: "tool_call_update", toolCallId: "t3", status: "failed" }, state),
    ).toEqual([
      { kind: "tool_call_start", call_id: "t3", name: "tool" },
      { kind: "tool_result", call_id: "t3", content: "工具调用失败", is_error: true },
    ]);
    expect(
      acpUpdateEvents({ sessionUpdate: "tool_call_update", toolCallId: "t4", status: "completed" }, state),
    ).toEqual([
      { kind: "tool_call_start", call_id: "t4", name: "tool" },
      { kind: "tool_result", call_id: "t4", content: "工具调用完成" },
    ]);
  });

  it("diff / terminal 内容块进结果文本;轮状态重置后同 callId 可重新起调用", () => {
    const state = createAcpTurnState();
    acpUpdateEvents(
      {
        sessionUpdate: "tool_call",
        toolCallId: "c1",
        title: "Edit",
        content: [
          { type: "diff", path: "src/a.ts" },
          { type: "terminal", terminalId: "term_1" },
        ],
        status: "completed",
      },
      state,
    );
    expect(state.calls.get("c1")?.finished).toBe(true);
    resetAcpTurnState(state);
    expect(
      acpUpdateEvents({ sessionUpdate: "tool_call", toolCallId: "c1", title: "Edit" }, state),
    ).toEqual([{ kind: "tool_call_start", call_id: "c1", name: "Edit" }]);
  });
});

describe("ACP 权限请求", () => {
  const options = [
    { optionId: "a1", kind: "allow_once" },
    { optionId: "a2", kind: "allow_always" },
    { optionId: "r1", kind: "reject_once" },
    { optionId: "r2", kind: "reject_always" },
  ];

  it("标题与明细由工具调用信息拼出,保留 call_id 与可选项", () => {
    const spec = acpPermissionSpec({
      toolCall: {
        toolCallId: "t1",
        title: "执行命令",
        rawInput: { command: "rm -rf tmp" },
      },
      options,
    });
    expect(spec).toEqual({
      options,
      event: {
        kind: "approval_request",
        title: "执行命令 需要授权",
        detail: '{"command":"rm -rf tmp"}',
        call_id: "t1",
      },
    });
    const fromContent = acpPermissionSpec({
      toolCall: {
        title: "修改文件",
        content: [{ type: "diff", path: "a.ts" }],
      },
      options,
    });
    expect(fromContent?.event).toEqual({
      kind: "approval_request",
      title: "修改文件 需要授权",
      detail: "a.ts",
    });
    expect(acpPermissionSpec({ toolCall: {}, options })).toEqual({
      options,
      event: { kind: "approval_request", title: "工具调用需要授权" },
    });
    expect(acpPermissionSpec({ options: [] })).toBeNull();
  });

  it("处置决定映射到可用选项,缺项退到备选或取消", () => {
    expect(acpPermissionResult("allow", options)).toEqual({
      outcome: { outcome: "selected", optionId: "a1" },
    });
    expect(acpPermissionResult("allow_all", options)).toEqual({
      outcome: { outcome: "selected", optionId: "a2" },
    });
    expect(acpPermissionResult("deny", options)).toEqual({
      outcome: { outcome: "selected", optionId: "r1" },
    });
    expect(acpPermissionResult("cancel", options)).toEqual({ outcome: { outcome: "cancelled" } });

    const allowAlwaysOnly: AcpPermissionOption[] = [{ optionId: "x", kind: "allow_always" }];
    expect(acpPermissionResult("allow", allowAlwaysOnly)).toEqual({
      outcome: { outcome: "selected", optionId: "x" },
    });
    const rejectAlwaysOnly: AcpPermissionOption[] = [{ optionId: "y", kind: "reject_always" }];
    expect(acpPermissionResult("deny", rejectAlwaysOnly)).toEqual({
      outcome: { outcome: "selected", optionId: "y" },
    });
    expect(acpPermissionResult("allow", [{ optionId: "z", kind: "reject_once" }])).toEqual({
      outcome: { outcome: "cancelled" },
    });
    expect(acpPermissionResult("allow", [{ optionId: "allow_once", kind: "custom" }])).toEqual({
      outcome: { outcome: "selected", optionId: "allow_once" },
    });
  });
});

describe("ACP 结束原因与目录条目", () => {
  it("stopReason 映射到轮结局", () => {
    expect(acpStopOutcome("end_turn")).toEqual({ outcome: "success" });
    expect(acpStopOutcome("max_tokens")).toEqual({ outcome: "success" });
    expect(acpStopOutcome("max_turn_requests")).toEqual({ outcome: "success" });
    expect(acpStopOutcome("cancelled")).toEqual({ outcome: "cancelled" });
    expect(acpStopOutcome("refusal")).toEqual({ outcome: "error", error: "模型拒绝继续该请求" });
    expect(acpStopOutcome("weird")).toEqual({
      outcome: "error",
      error: "后端未正常结束：weird",
    });
    expect(acpStopOutcome("")).toEqual({
      outcome: "error",
      error: "后端未正常结束：未知原因",
    });
  });

  it("目录条目归一化:兼容 ISO 与数字时间戳,缺 sessionId 丢弃", () => {
    expect(
      acpCatalogEntry({
        sessionId: " s1 ",
        title: " 修 bug ",
        cwd: "/work/a",
        updatedAt: "2026-12-25T00:00:00.000Z",
      }),
    ).toEqual({
      session_id: "s1",
      title: "修 bug",
      cwd: "/work/a",
      updated_at: Date.parse("2026-12-25T00:00:00.000Z"),
    });
    expect(acpCatalogEntry({ sessionId: "s2", updatedAt: 1234 })).toEqual({
      session_id: "s2",
      title: "",
      cwd: "",
      updated_at: 1234,
    });
    expect(acpCatalogEntry({ sessionId: "s3", updatedAt: "not-a-date" })?.updated_at).toBe(0);
    expect(acpCatalogEntry({ title: "缺 id" })).toBeNull();
    expect(acpCatalogEntry("s4")).toBeNull();
  });
});
