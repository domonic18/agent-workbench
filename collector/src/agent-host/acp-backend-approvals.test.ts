import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createAcpBackendHarness,
  waitFor,
  type AcpBackendHarness,
} from "./acp-backend.harness.js";

const OPTIONS = [
  { optionId: "a1", kind: "allow_once" },
  { optionId: "a2", kind: "allow_always" },
  { optionId: "r1", kind: "reject_once" },
  { optionId: "r2", kind: "reject_always" },
];

function permissionRequest(id: number): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id,
    method: "session/request_permission",
    params: {
      toolCall: {
        toolCallId: "t1",
        title: "执行命令",
        rawInput: { command: "rm -rf tmp" },
      },
      options: OPTIONS,
    },
  };
}

function chunk(text: string) {
  return {
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: "sess_acp_1",
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text },
      },
    },
  };
}

describe("ACP 后端权限请求与异常帧", () => {
  let h: AcpBackendHarness;

  beforeEach(() => {
    h = createAcpBackendHarness();
  });

  afterEach(() => {
    h.cleanup();
  });

  it("session/request_permission 挂起为待批,决策回执映射到选项,审批后继续该轮", async () => {
    const proc = h.spawn({
      onPrompt: [permissionRequest(77)],
      holdPrompt: true,
      onResponse: [chunk("继续")],
    });
    await waitFor(() => h.capture.sessionIds.length >= 1, "会话 id");
    proc.sendMessage("执行");
    await waitFor(() => h.capture.events.length >= 1, "审批请求");

    expect(h.capture.events[0]).toEqual({
      kind: "approval_request",
      request_id: "77",
      title: "执行命令 需要授权",
      detail: '{"command":"rm -rf tmp"}',
      call_id: "t1",
    });
    expect(proc.busy()).toBe(true);
    expect(() => proc.sendMessage("第二条")).toThrow("后端正在处理上一轮");
    expect(proc.respondApproval("999", "allow")).toBe(false);
    expect(proc.respondApproval("77", "allow")).toBe(true);

    await waitFor(() => h.capture.events.length >= 3, "审批后继续");
    expect(h.stdinLines().find((line) => line.id === 77)).toEqual({
      jsonrpc: "2.0",
      id: 77,
      result: { outcome: { outcome: "selected", optionId: "a1" } },
    });
    expect(h.capture.events.slice(1)).toEqual([
      { kind: "text_delta", text: "继续" },
      { kind: "turn_outcome", outcome: "success" },
    ]);
    expect(proc.respondApproval("77", "allow")).toBe(false);
    expect(proc.busy()).toBe(false);
  });

  it("拒绝决策映射 reject 选项;不导致挂起残留", async () => {
    const proc = h.spawn({
      onPrompt: [permissionRequest(78)],
      holdPrompt: true,
    });
    await waitFor(() => h.capture.sessionIds.length >= 1, "会话 id");
    proc.sendMessage("执行");
    await waitFor(() => h.capture.events.length >= 1, "审批请求");
    expect(proc.respondApproval("78", "deny")).toBe(true);
    await waitFor(() => h.capture.events.length >= 2, "拒绝后收轮");
    expect(h.stdinLines().find((line) => line.id === 78)).toEqual({
      jsonrpc: "2.0",
      id: 78,
      result: { outcome: { outcome: "selected", optionId: "r1" } },
    });
    expect(h.capture.events[1]).toEqual({ kind: "turn_outcome", outcome: "success" });
    expect(proc.busy()).toBe(false);
  });

  it("不支持的 server request 回 -32601,权限请求缺选项回 -32602,不挂待批", async () => {
    const proc = h.spawn({
      onPrompt: [
        { jsonrpc: "2.0", id: 88, method: "fs/read_text_file", params: { path: "/a" } },
        { jsonrpc: "2.0", id: 89, method: "session/request_permission", params: {} },
      ],
    });
    await waitFor(() => h.capture.sessionIds.length >= 1, "会话 id");
    proc.sendMessage("执行");
    await waitFor(
      () => h.stdinLines().some((line) => line.id === 88) && h.stdinLines().some((line) => line.id === 89),
      "错误应答",
    );
    expect(h.stdinLines().find((line) => line.id === 88)).toEqual({
      jsonrpc: "2.0",
      id: 88,
      error: { code: -32601, message: "unsupported server request: fs/read_text_file" },
    });
    expect(h.stdinLines().find((line) => line.id === 89)).toEqual({
      jsonrpc: "2.0",
      id: 89,
      error: { code: -32602, message: "invalid permission request" },
    });
    await waitFor(() => h.capture.events.length >= 1, "轮结局");
    expect(h.capture.events).toEqual([{ kind: "turn_outcome", outcome: "success" }]);
    expect(proc.busy()).toBe(false);
  });
});
