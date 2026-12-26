import { describe, expect, it, vi } from "vitest";
import { createAgentsService } from "./service.js";

function fakeManager() {
  return {
    listWorkspaces: vi.fn(() => [{ id: "w1", path: "/w", name: "w" }]),
    listConversations: vi.fn((workspaceId) => [{ id: "c1", workspaceId }]),
    createConversation: vi.fn(async (input) => ({ ok: true, conversation: { id: "c2", ...input } })),
    prompt: vi.fn(async () => ({ ok: true })),
    cancel: vi.fn(() => ({ ok: true })),
    snapshot: vi.fn((conversationId) => ({ conversation: { id: conversationId }, events: [], timeline: { entries: [], turn: "idle" }, lastSeq: 0 })),
    subscribe: vi.fn((conversationId, listener) => () => listener),
  };
}

describe("agents service", () => {
  it("awaits readiness and delegates every call to the manager", async () => {
    const manager = fakeManager();
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const service = createAgentsService(() => gate.then(() => manager));

    const pending = service.listWorkspaces();
    let resolved = false;
    pending.then(() => {
      resolved = true;
    });
    await Promise.resolve();
    expect(resolved).toBe(false);
    release();

    expect(await pending).toEqual([{ id: "w1", path: "/w", name: "w" }]);
    expect(await service.listConversations("w1")).toEqual([{ id: "c1", workspaceId: "w1" }]);
    expect(await service.createConversation({ workspaceId: "w1", agentId: "claude-code" })).toEqual({
      ok: true,
      conversation: { id: "c2", workspaceId: "w1", agentId: "claude-code" },
    });
    expect(await service.prompt("c1", "hi")).toEqual({ ok: true });
    expect(await service.cancel("c1")).toEqual({ ok: true });
    expect(await service.snapshot("c1")).toMatchObject({ conversation: { id: "c1" }, lastSeq: 0 });
    const listener = () => {};
    const unsubscribe = await service.subscribe("c1", listener);
    unsubscribe();
    expect(manager.subscribe).toHaveBeenCalledWith("c1", listener);
    expect(manager.listConversations).toHaveBeenCalledWith("w1");
    expect(manager.prompt).toHaveBeenCalledWith("c1", "hi");
    expect(manager.cancel).toHaveBeenCalledWith("c1");
    expect(manager.snapshot).toHaveBeenCalledWith("c1");
  });

  it("rejects when the manager is not ready", async () => {
    const service = createAgentsService(async () => undefined);
    await expect(service.listWorkspaces()).rejects.toThrow("aw-plugin-agents 存储未就绪");
  });
});
