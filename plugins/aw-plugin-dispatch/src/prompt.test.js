import { describe, expect, it } from "vitest";
import { normalizeError, normalizeItemInput } from "./prompt.js";
import { MAX_PROMPT, MAX_TITLE } from "./store-records.js";

describe("dispatch item input", () => {
  it("trims inputs and derives a title from the first prompt line", () => {
    expect(
      normalizeItemInput({ prompt: "  fix the build\nmore detail", agentId: "claude-code", workspaceId: "w1" }),
    ).toEqual({
      value: { title: "fix the build", prompt: "fix the build\nmore detail", agentId: "claude-code", workspaceId: "w1" },
    });
    expect(normalizeItemInput({ title: "  My item ", prompt: "go", agentId: "a", workspaceId: "w" })).toEqual({
      value: { title: "My item", prompt: "go", agentId: "a", workspaceId: "w" },
    });
  });

  it("rejects missing or oversized fields", () => {
    expect(normalizeItemInput(null)).toEqual({ error: "请求体须为对象" });
    expect(normalizeItemInput([])).toEqual({ error: "请求体须为对象" });
    expect(normalizeItemInput({ agentId: "a", workspaceId: "w" })).toEqual({ error: "缺少 prompt" });
    expect(normalizeItemInput({ prompt: "   ", agentId: "a", workspaceId: "w" })).toEqual({ error: "缺少 prompt" });
    expect(normalizeItemInput({ prompt: "x".repeat(MAX_PROMPT + 1), agentId: "a", workspaceId: "w" })).toEqual({
      error: "prompt 过长",
    });
    expect(normalizeItemInput({ title: "x".repeat(MAX_TITLE + 1), prompt: "p", agentId: "a", workspaceId: "w" })).toEqual({
      error: "标题须为 1-200 字符",
    });
    expect(normalizeItemInput({ prompt: "p", workspaceId: "w" })).toEqual({ error: "缺少 agentId" });
    expect(normalizeItemInput({ prompt: "p", agentId: "a" })).toEqual({ error: "缺少 workspaceId" });
    expect(normalizeItemInput({ title: "t", prompt: "p", agentId: "a", workspaceId: "w" }).value.title).toBe("t");
  });

  it("normalizes error text", () => {
    expect(normalizeError("")).toBe("未知错误");
    expect(normalizeError("x".repeat(600)).length).toBeLessThanOrEqual(501);
  });
});
