import { describe, expect, it, vi } from "vitest";
import { AGENTS_UNAVAILABLE } from "./manager.js";
import { flush, setup } from "./manager-fixture.js";

describe("dispatch manager items", () => {
  it("validates and adds items against agent workspaces", async () => {
    const ctx = setup();
    const added = await ctx.manager.addItem({ prompt: "  fix build  ", agentId: "claude-code", workspaceId: "w1" });
    expect(added).toMatchObject({
      ok: true,
      item: { id: "item-1", state: "pending", title: "fix build", prompt: "fix build", workspaceId: "w1" },
    });
    expect(ctx.manager.listItems()).toHaveLength(1);
    expect(await ctx.manager.addItem({ prompt: "", agentId: "a", workspaceId: "w1" })).toEqual({
      ok: false,
      error: "缺少 prompt",
    });
    expect(await ctx.manager.addItem({ prompt: "p", agentId: "a", workspaceId: "missing" })).toEqual({
      ok: false,
      error: "工作区不存在",
      notFound: true,
    });
    const absent = setup({ getAgents: () => undefined });
    expect(await absent.manager.addItem({ prompt: "p", agentId: "a", workspaceId: "w1" })).toEqual({
      ok: false,
      error: AGENTS_UNAVAILABLE,
    });
    expect(await absent.manager.runRound()).toEqual({ ok: false, error: AGENTS_UNAVAILABLE });
  });
});

describe("dispatch manager gates and backoff", () => {
  it("holds on G2 idempotently and dispatches once the workspace is clear", async () => {
    const ctx = setup({ config: { backoffRounds: 10 } });
    const added = await ctx.manager.addItem({ prompt: "run", agentId: "claude-code", workspaceId: "w1" });
    const { conversation } = await ctx.agents.createConversation({ workspaceId: "w1", agentId: "codex" });
    conversation.status = "running";
    expect(await ctx.manager.runRound()).toEqual({ ok: true, dispatched: 0, held: 1, failed: 0, skipped: 0 });
    const held = ctx.store.getItem(added.item.id);
    expect(held).toMatchObject({ state: "pending", holdReason: "cwd_session_active" });
    expect(typeof held.heldAt).toBe("string");
    expect(await ctx.manager.runRound()).toEqual({ ok: true, dispatched: 0, held: 1, failed: 0, skipped: 0 });
    expect(ctx.store.getItem(added.item.id)).toEqual(held);
    conversation.status = "idle";
    expect(await ctx.manager.runRound()).toEqual({ ok: true, dispatched: 1, held: 0, failed: 0, skipped: 0 });
    const running = ctx.store.getItem(added.item.id);
    expect(running).toMatchObject({ state: "running", conversationId: "c2" });
    expect(running).not.toHaveProperty("holdReason");
    expect(running).not.toHaveProperty("heldAt");
    expect(ctx.promptCalls).toEqual([{ conversationId: "c2", text: "run" }]);
  });

  it("G1 skips without holding when the same agent already has a running conversation", async () => {
    const ctx = setup();
    const { conversation } = await ctx.agents.createConversation({ workspaceId: "w2", agentId: "claude-code" });
    conversation.status = "running";
    const added = await ctx.manager.addItem({ prompt: "run", agentId: "claude-code", workspaceId: "w1" });
    const before = ctx.store.getItem(added.item.id);
    expect(await ctx.manager.runRound()).toEqual({ ok: true, dispatched: 0, held: 0, failed: 0, skipped: 1 });
    expect(ctx.store.getItem(added.item.id)).toEqual(before);
    expect(ctx.probeDirty).not.toHaveBeenCalled();
  });

  it("dispatches at most one item per agent per round", async () => {
    const ctx = setup();
    const first = await ctx.manager.addItem({ prompt: "a", agentId: "claude-code", workspaceId: "w1" });
    const second = await ctx.manager.addItem({ prompt: "b", agentId: "claude-code", workspaceId: "w2" });
    expect(await ctx.manager.runRound()).toEqual({ ok: true, dispatched: 1, held: 0, failed: 0, skipped: 1 });
    expect(ctx.store.getItem(first.item.id).state).toBe("running");
    expect(ctx.store.getItem(second.item.id)).toEqual(second.item);
  });

  it("treats active session files as busy only while mtime advances", async () => {
    const key = "-work-one/11111111-1111-1111-1111-111111111111.jsonl";
    let mtime = 1699999999000;
    const ctx = setup({ sampleSessions: () => new Map([[key, mtime]]) });
    const added = await ctx.manager.addItem({ prompt: "run", agentId: "claude-code", workspaceId: "w1" });
    expect(await ctx.manager.runRound()).toEqual({ ok: true, dispatched: 0, held: 1, failed: 0, skipped: 0 });
    expect(ctx.store.getItem(added.item.id)).toMatchObject({ holdReason: "cwd_session_active" });
    expect(await ctx.manager.runRound()).toEqual({ ok: true, dispatched: 1, held: 0, failed: 0, skipped: 0 });
    expect(ctx.store.getItem(added.item.id).state).toBe("running");
  });

  it("holds dirty worktrees and passes with a warning when the probe is unknown", async () => {
    const ctx = setup({ probeDirty: vi.fn(async () => true) });
    const added = await ctx.manager.addItem({ prompt: "run", agentId: "claude-code", workspaceId: "w1" });
    expect(await ctx.manager.runRound()).toEqual({ ok: true, dispatched: 0, held: 1, failed: 0, skipped: 0 });
    expect(ctx.store.getItem(added.item.id)).toMatchObject({ state: "pending", holdReason: "dirty_worktree" });
    ctx.probeDirty.mockResolvedValue("unknown");
    expect(await ctx.manager.runRound()).toEqual({ ok: true, dispatched: 1, held: 0, failed: 0, skipped: 0 });
    expect(ctx.warn).toHaveBeenCalledWith("脏工作区探测失败，本轮放行", { cwd: "/work/one" });
    expect(ctx.store.getItem(added.item.id).state).toBe("running");
  });

  it("soft-blocks at machine_limit without persisting a reason, then backs off and recovers", async () => {
    const key = "-work-two/22222222-2222-2222-2222-222222222222.jsonl";
    let mtime = 1699999999000;
    let active = true;
    const ctx = setup({
      config: { maxMachineSessions: 1, backoffRounds: 2, backoffMs: 300000 },
      sampleSessions: () => {
        if (!active) return new Map();
        mtime += 60000;
        return new Map([[key, mtime]]);
      },
    });
    const added = await ctx.manager.addItem({ prompt: "run", agentId: "claude-code", workspaceId: "w1" });
    const before = ctx.store.getItem(added.item.id);
    expect(await ctx.manager.runRound()).toEqual({ ok: true, dispatched: 0, held: 1, failed: 0, skipped: 0 });
    expect(ctx.store.getItem(added.item.id)).toEqual(before);
    expect(await ctx.manager.runRound()).toEqual({ ok: true, dispatched: 0, held: 1, failed: 0, skipped: 0 });
    active = false;
    expect(await ctx.manager.runRound()).toEqual({ ok: true, dispatched: 0, held: 0, failed: 0, skipped: 1 });
    ctx.advance(300000);
    expect(await ctx.manager.runRound()).toEqual({ ok: true, dispatched: 1, held: 0, failed: 0, skipped: 0 });
    expect(ctx.store.getItem(added.item.id).state).toBe("running");
  });
});

describe("dispatch manager settlement and failures", () => {
  it("settles turn-end to done or failed and lets cancel stop a running item", async () => {
    const ctx = setup();
    const first = await ctx.manager.addItem({ prompt: "first", agentId: "claude-code", workspaceId: "w1" });
    await ctx.manager.runRound();
    expect(ctx.store.getItem(first.item.id)).toMatchObject({ state: "running", conversationId: "c1" });
    ctx.finish("c1", "ok");
    await flush();
    expect(ctx.store.getItem(first.item.id)).toMatchObject({ state: "done" });
    expect(ctx.store.getItem(first.item.id)).not.toHaveProperty("error");

    const second = await ctx.manager.addItem({ prompt: "second", agentId: "codex", workspaceId: "w2" });
    await ctx.manager.runRound();
    expect(ctx.store.getItem(second.item.id).conversationId).toBe("c2");
    ctx.finish("c2", "error");
    await flush();
    expect(ctx.store.getItem(second.item.id)).toMatchObject({ state: "failed", error: "回合结束：error" });

    const third = await ctx.manager.addItem({ prompt: "third", agentId: "claude-code", workspaceId: "w1" });
    await ctx.manager.runRound();
    expect(ctx.store.getItem(third.item.id)).toMatchObject({ state: "running", conversationId: "c3" });
    expect(await ctx.manager.cancelItem(third.item.id)).toEqual({ ok: true });
    expect(ctx.store.getItem(third.item.id)).toMatchObject({ state: "cancelled" });
    expect(ctx.cancelCalls).toEqual(["c3"]);
    ctx.finish("c3", "cancelled");
    await flush();
    expect(ctx.store.getItem(third.item.id)).toMatchObject({ state: "cancelled" });

    const pending = await ctx.manager.addItem({ prompt: "pending", agentId: "claude-code", workspaceId: "w1" });
    expect(await ctx.manager.cancelItem(pending.item.id)).toEqual({ ok: true });
    expect(ctx.store.getItem(pending.item.id).state).toBe("cancelled");
    expect(await ctx.manager.cancelItem(pending.item.id)).toEqual({ ok: true });
    expect(await ctx.manager.cancelItem(first.item.id)).toEqual({ ok: false, error: "工作项已结束" });
    expect(await ctx.manager.cancelItem("missing")).toEqual({ ok: false, error: "工作项不存在", notFound: true });
    expect(await ctx.manager.cancelItem("")).toEqual({ ok: false, error: "缺少 id" });
  });

  it("marks items failed when createConversation, subscribe or prompt fail", async () => {
    const ctx = setup();
    ctx.agents.createConversation.mockResolvedValueOnce({ ok: false, error: "Agent 不存在" });
    const first = await ctx.manager.addItem({ prompt: "a", agentId: "missing", workspaceId: "w1" });
    expect(await ctx.manager.runRound()).toEqual({ ok: true, dispatched: 0, held: 0, failed: 1, skipped: 0 });
    expect(ctx.store.getItem(first.item.id)).toMatchObject({ state: "failed", error: "Agent 不存在" });

    ctx.agents.subscribe.mockRejectedValueOnce(new Error("boom"));
    const second = await ctx.manager.addItem({ prompt: "b", agentId: "claude-code", workspaceId: "w1" });
    expect(await ctx.manager.runRound()).toEqual({ ok: true, dispatched: 0, held: 0, failed: 1, skipped: 0 });
    expect(ctx.store.getItem(second.item.id)).toMatchObject({ state: "failed", error: "订阅对话事件失败" });

    ctx.agents.prompt.mockResolvedValueOnce({ ok: false, error: "发送失败" });
    const third = await ctx.manager.addItem({ prompt: "c", agentId: "codex", workspaceId: "w2" });
    expect(await ctx.manager.runRound()).toEqual({ ok: true, dispatched: 0, held: 0, failed: 1, skipped: 0 });
    expect(ctx.store.getItem(third.item.id)).toMatchObject({ state: "failed", error: "发送失败" });
    expect(ctx.subscribers.size).toBe(0);
  });

  it("fails items whose workspace disappeared", async () => {
    const ctx = setup();
    const added = await ctx.manager.addItem({ prompt: "p", agentId: "claude-code", workspaceId: "w1" });
    ctx.agents.listWorkspaces.mockResolvedValueOnce([]);
    expect(await ctx.manager.runRound()).toEqual({ ok: true, dispatched: 0, held: 0, failed: 1, skipped: 0 });
    expect(ctx.store.getItem(added.item.id)).toMatchObject({ state: "failed", error: "工作区不存在" });
  });

  it("runs one round at a time, starts immediately, ticks and stops cleanly", async () => {
    const ctx = setup();
    const added = await ctx.manager.addItem({ prompt: "p", agentId: "claude-code", workspaceId: "w1" });
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    ctx.agents.listConversations.mockImplementationOnce(() => gate.then(() => []));
    const first = ctx.manager.runRound();
    expect(ctx.manager.runRound()).toBe(first);
    release();
    await first;
    expect(ctx.store.getItem(added.item.id).state).toBe("running");

    ctx.manager.start();
    ctx.manager.start();
    expect(ctx.intervals).toHaveLength(1);
    expect(ctx.intervals[0].ms).toBe(15000);
    expect(ctx.intervals[0].unref).toHaveBeenCalled();
    await flush();
    ctx.manager.dispose();
    expect(ctx.intervals[0].cleared).toBe(true);
  });
});
