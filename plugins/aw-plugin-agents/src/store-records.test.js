import { describe, expect, it } from "vitest";
import {
  conversationProblems,
  normalizeWorkspacePath,
  transcriptKey,
  transcriptProblems,
  workspaceId,
  workspaceName,
  workspaceProblems,
} from "./store-records.js";

const AT = "2026-12-26T00:00:00.000Z";

function workspace(overrides = {}) {
  const path = "/tmp/project";
  return { id: workspaceId(path), path, name: "project", addedAt: AT, ...overrides };
}

function conversation(overrides = {}) {
  return {
    id: "conv-1",
    workspaceId: workspaceId("/tmp/project"),
    agentId: "claude-code",
    kind: "claude-code",
    title: "",
    createdAt: AT,
    updatedAt: AT,
    status: "idle",
    ...overrides,
  };
}

describe("normalizeWorkspacePath", () => {
  it("normalizes absolute paths and strips trailing slash", () => {
    expect(normalizeWorkspacePath("/tmp/project/")).toBe("/tmp/project");
    expect(normalizeWorkspacePath("/tmp/a/../b")).toBe("/tmp/b");
    expect(normalizeWorkspacePath("/")).toBe("/");
  });

  it("rejects relative paths, empty input and NUL bytes", () => {
    expect(normalizeWorkspacePath("tmp")).toBeUndefined();
    expect(normalizeWorkspacePath("")).toBeUndefined();
    expect(normalizeWorkspacePath("/tmp/\0x")).toBeUndefined();
    expect(normalizeWorkspacePath(undefined)).toBeUndefined();
  });
});

describe("derived ids and names", () => {
  it("derives deterministic ids from path and conversation seq keys", () => {
    expect(workspaceId("/tmp/project")).toMatch(/^[0-9a-f]{64}$/);
    expect(workspaceId("/tmp/project")).toBe(workspaceId("/tmp/project"));
    expect(workspaceId("/tmp/a")).not.toBe(workspaceId("/tmp/b"));
    expect(transcriptKey("conv-1", 1)).toMatch(/^[0-9a-f]{64}$/);
    expect(transcriptKey("conv-1", 1)).not.toBe(transcriptKey("conv-1", 2));
    expect(transcriptKey("conv-1", 1)).not.toBe(transcriptKey("conv-2", 1));
  });

  it("uses the last path segment as workspace name", () => {
    expect(workspaceName("/tmp/project")).toBe("project");
    expect(workspaceName("/")).toBe("/");
    expect(workspaceName("/tmp/project/")).toBe("project");
  });
});

describe("workspaceProblems", () => {
  it("accepts a valid workspace and reports invalid fields", () => {
    expect(workspaceProblems(workspace())).toEqual([]);
    expect(workspaceProblems(workspace({ id: "bad" }))).toContain("id 须为 64 位 hex");
    expect(workspaceProblems(workspace({ path: "/tmp/project/" }))).toContain("path 须为规范化绝对路径");
    expect(workspaceProblems(workspace({ name: "" }))).toContain("name 须为非空字符串");
    expect(workspaceProblems(workspace({ addedAt: "2026-12-26" }))).toContain("addedAt 须为 ISO 毫秒时间");
    expect(workspaceProblems({ ...workspace(), extra: 1 })).toContain("未知字段 extra");
    expect(workspaceProblems(null)).toEqual(["工作区记录不是对象"]);
  });
});

describe("conversationProblems", () => {
  it("accepts a valid conversation with optional fields", () => {
    expect(conversationProblems(conversation())).toEqual([]);
    expect(
      conversationProblems(conversation({ agentSessionRef: "s1", model: "m", resolvedModel: "m2", permissionMode: "plan" })),
    ).toEqual([]);
  });

  it("reports invalid values", () => {
    expect(conversationProblems(conversation({ id: "" }))).toContain("id 须为非空字符串");
    expect(conversationProblems(conversation({ workspaceId: "x" }))).toContain("workspaceId 须为 64 位 hex");
    expect(conversationProblems(conversation({ kind: "other" }))).toContain("kind 不合法");
    expect(conversationProblems(conversation({ status: "running2" }))).toContain("status 不合法");
    expect(conversationProblems(conversation({ createdAt: "x" }))).toContain("createdAt 须为 ISO 毫秒时间");
    expect(conversationProblems(conversation({ title: undefined }))).toContain("title 须为字符串");
    expect(conversationProblems(conversation({ agentSessionRef: "" }))).toContain("agentSessionRef 须为非空字符串");
    expect(conversationProblems({ ...conversation(), seen: true })).toContain("未知字段 seen");
  });
});

describe("transcriptProblems", () => {
  it("accepts a valid event record", () => {
    const record = { conversationId: "conv-1", seq: 1, at: AT, event: { type: "turn-start" } };
    expect(transcriptProblems(record)).toEqual([]);
    expect(transcriptProblems({ ...record, seq: 0 })).toEqual([]);
    expect(transcriptProblems({ ...record, event: { type: "item-start", itemId: "i1", kind: "tool" } })).toEqual([]);
  });

  it("reports invalid records", () => {
    const record = { conversationId: "conv-1", seq: 1, at: AT, event: { type: "turn-start" } };
    expect(transcriptProblems({ ...record, seq: -1 })).toContain("seq 须为非负整数");
    expect(transcriptProblems({ ...record, seq: 1.5 })).toContain("seq 须为非负整数");
    expect(transcriptProblems({ ...record, at: "bad" })).toContain("at 须为 ISO 毫秒时间");
    expect(transcriptProblems({ ...record, event: { type: "mystery" } })).toContain("event.type 不合法");
    expect(transcriptProblems({ ...record, event: [] })).toContain("event 须为对象");
    expect(transcriptProblems({ ...record, extra: 1 })).toContain("未知字段 extra");
  });
});
