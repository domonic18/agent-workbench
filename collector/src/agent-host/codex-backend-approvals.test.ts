import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionDecision } from "../../../src/shared/constants.js";
import {
  createCodexBackendHarness,
  waitFor,
  type CodexBackendHarness,
} from "./codex-backend.harness.js";

/**
 * Codex 后端审批与待批口径：v2/旧版审批请求归一化、决策映射、不支持请求回错。
 */
describe("Codex 后端审批与待批", () => {
  let h: CodexBackendHarness;

  beforeEach(() => {
    h = createCodexBackendHarness();
  });

  afterEach(() => {
    h.cleanup();
  });

  it("命令审批 v2:approval_request 带标题/命令/原因,应答映射 accept 并继续该轮", async () => {
    const proc = h.spawn({
      onTurn: [
        {
          jsonrpc: "2.0",
          id: 91,
          method: "item/commandExecution/requestApproval",
          params: { command: "rm -rf /tmp/x", cwd: "/work", reason: "需要执行", callId: "call_9" },
        },
      ],
      onResponse: [
        { method: "item/agentMessage/delta", params: { itemId: "m2", delta: "继续" } },
        { method: "turn/completed", params: { turn: { status: "completed" } } },
      ],
    });
    await waitFor(() => h.capture.sessionIds.length >= 1, "会话 id");
    proc.sendMessage("执行");
    await waitFor(() => h.capture.events.length >= 1, "approval_request");

    expect(h.capture.events[0]).toEqual({
      kind: "approval_request",
      request_id: "91",
      title: "执行命令需要授权",
      detail: "命令：rm -rf /tmp/x\n目录：/work\n需要执行",
      call_id: "call_9",
    });
    expect(proc.busy()).toBe(true);
    expect(() => proc.sendMessage("下一条")).toThrow("后端正在处理上一轮");
    expect(proc.respondApproval("unknown", "allow")).toBe(false);
    expect(proc.respondApproval("91", "allow")).toBe(true);

    await waitFor(() => h.capture.events.length >= 3, "审批后继续");
    expect(h.stdinLines().find((line) => line.id === 91)).toEqual({
      jsonrpc: "2.0",
      id: 91,
      result: { decision: "accept" },
    });
    expect(h.capture.events.slice(1)).toEqual([
      { kind: "text_delta", text: "继续" },
      { kind: "turn_outcome", outcome: "success" },
    ]);
    expect(proc.respondApproval("91", "allow")).toBe(false);
    expect(proc.busy()).toBe(false);
  });

  it("审批结果映射:v2 与旧版各自口径", async () => {
    const cases: Array<[string, SessionDecision, string]> = [
      ["item/commandExecution/requestApproval", "allow", "accept"],
      ["item/commandExecution/requestApproval", "allow_all", "acceptForSession"],
      ["item/commandExecution/requestApproval", "deny", "decline"],
      ["item/commandExecution/requestApproval", "cancel", "cancel"],
      ["execCommandApproval", "allow", "approved"],
      ["execCommandApproval", "allow_all", "approved_for_session"],
      ["execCommandApproval", "deny", "denied"],
      ["execCommandApproval", "cancel", "abort"],
    ];
    for (const [index, [method, decision, expected]] of cases.entries()) {
      const requestId = 41 + index;
      const eventBase = h.capture.events.length;
      const sessionBase = h.capture.sessionIds.length;
      const proc = h.spawn({
        onTurn: [
          {
            jsonrpc: "2.0",
            id: requestId,
            method,
            params: { command: "ls", cwd: "/w", callId: "c1" },
          },
        ],
      });
      await waitFor(() => h.capture.sessionIds.length > sessionBase, `${method} 会话 id`);
      proc.sendMessage("执行");
      await waitFor(() => h.capture.events.length > eventBase, `${method} 审批请求`);
      expect(h.capture.events[eventBase]).toMatchObject({
        kind: "approval_request",
        request_id: String(requestId),
        title: "执行命令需要授权",
        call_id: "c1",
      });
      expect(proc.respondApproval(String(requestId), decision)).toBe(true);
      await waitFor(
        () => h.stdinLines().some((line) => line.id === requestId),
        `${method} 应答行`,
      );
      expect(h.stdinLines().find((line) => line.id === requestId)).toEqual({
        jsonrpc: "2.0",
        id: requestId,
        result: { decision: expected },
      });
      proc.kill();
    }
  });

  it("文件修改与权限申请审批:标题与明细按类型归一化", async () => {
    const proc = h.spawn({
      onTurn: [
        {
          jsonrpc: "2.0",
          id: 51,
          method: "item/fileChange/requestApproval",
          params: { itemId: "item_1", fileChanges: { "/a/file.ts": { diff: "+1" } }, reason: "改文件" },
        },
        {
          jsonrpc: "2.0",
          id: 52,
          method: "item/permissions/requestApproval",
          params: { permissions: { network: true }, reason: "联网" },
        },
      ],
    });
    await waitFor(() => h.capture.sessionIds.length >= 1, "会话 id");
    proc.sendMessage("执行");
    await waitFor(() => h.capture.events.length >= 2, "两个审批请求");

    expect(h.capture.events[0]).toEqual({
      kind: "approval_request",
      request_id: "51",
      title: "修改文件需要授权",
      detail: "文件：/a/file.ts\n改文件",
      call_id: "item_1",
    });
    expect(h.capture.events[1]).toEqual({
      kind: "approval_request",
      request_id: "52",
      title: "申请额外权限",
      detail: '{"network":true}\n联网',
    });
  });

  it("不支持的 server request 回 -32601 error 应答,不挂待批", async () => {
    const proc = h.spawn({
      onTurn: [
        { jsonrpc: "2.0", id: 55, method: "item/tool/call", params: {} },
        { method: "turn/completed", params: { turn: { status: "completed" } } },
      ],
    });
    await waitFor(() => h.capture.sessionIds.length >= 1, "会话 id");
    proc.sendMessage("执行");
    await waitFor(() => h.stdinLines().some((line) => line.id === 55), "error 应答");

    expect(h.stdinLines().find((line) => line.id === 55)).toEqual({
      jsonrpc: "2.0",
      id: 55,
      error: { code: -32601, message: "unsupported server request: item/tool/call" },
    });
    expect(h.capture.events).toEqual([{ kind: "turn_outcome", outcome: "success" }]);
    expect(proc.busy()).toBe(false);
  });
});
