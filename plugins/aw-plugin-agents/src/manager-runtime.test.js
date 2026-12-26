import { describe, expect, it, vi } from "vitest";
import { setup, settle, workspaceAndConversation } from "./manager-fixture.js";

describe("agents manager cancel and respond", () => {
  it("cancels a running turn and handles a missing runtime", async () => {
    const ctx = setup();
    const { conversation } = await workspaceAndConversation(ctx);
    expect(ctx.manager.cancel(conversation.id)).toEqual({ ok: false, error: "当前没有运行中的回合" });
    expect(ctx.manager.cancel("missing")).toEqual({ ok: false, error: "对话不存在", notFound: true });
    await ctx.manager.prompt(conversation.id, "long");
    await settle();
    expect(ctx.manager.cancel(conversation.id)).toEqual({ ok: true });
    expect(ctx.calls[0].driver.protocol.cancels).toBe(1);
    ctx.calls[0].onExit({ code: null, signal: "SIGTERM" });
    await settle();
    expect(ctx.store.listEvents(conversation.id).at(-1).event).toEqual({ type: "turn-end", status: "cancelled" });
    expect(ctx.store.getConversation(conversation.id).status).toBe("idle");
    await ctx.store.putConversation({ ...ctx.store.getConversation(conversation.id), status: "running" });
    expect(ctx.manager.cancel(conversation.id)).toEqual({ ok: true });
    await settle();
    expect(ctx.store.listEvents(conversation.id).at(-1).event).toEqual({ type: "turn-end", status: "cancelled" });
    expect(ctx.store.getConversation(conversation.id).status).toBe("idle");
  });

  it("kills the process when cancel is not acknowledged within grace", async () => {
    vi.useFakeTimers();
    try {
      const ctx = setup();
      const { conversation } = await workspaceAndConversation(ctx);
      await ctx.manager.prompt(conversation.id, "hang");
      const payloads = [];
      ctx.manager.subscribe(conversation.id, (payload) => payloads.push(payload));
      ctx.manager.cancel(conversation.id);
      await vi.advanceTimersByTimeAsync(4999);
      expect(ctx.calls[0].driver.disposed).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      for (let i = 0; i < 30; i += 1) await Promise.resolve();
      expect(ctx.calls[0].driver.disposed).toBe(true);
      expect(payloads).toContainEqual({ kind: "notice", text: "Agent 未响应取消，已终止进程" });
      expect(ctx.store.getConversation(conversation.id).status).toBe("idle");
      expect(ctx.store.listEvents(conversation.id).at(-1).event).toEqual({ type: "turn-end", status: "cancelled" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("routes respond decisions to the live runtime protocol", async () => {
    const ctx = setup();
    const { conversation } = await workspaceAndConversation(ctx);
    expect(ctx.manager.respond(conversation.id, "req-1", { optionId: "allow" })).toEqual({ ok: false, error: "对话未在运行" });
    expect(ctx.manager.respond("missing", "req-1", {})).toEqual({ ok: false, error: "对话不存在", notFound: true });
    await ctx.manager.prompt(conversation.id, "go");
    expect(ctx.manager.respond(conversation.id, "req-1", { optionId: "allow" })).toEqual({ ok: true });
    expect(ctx.calls[0].driver.protocol.responses).toEqual([{ id: "req-1", decision: { optionId: "allow" } }]);
    ctx.manager.dispose();
    expect(ctx.manager.respond(conversation.id, "req-1", { optionId: "allow" })).toEqual({ ok: false, error: "对话未在运行" });
  });
});

describe("agents manager configuration and history", () => {
  it("updates model and permission mode and stops the runtime", async () => {
    const ctx = setup();
    const { conversation } = await workspaceAndConversation(ctx, { model: "m1", permissionMode: "plan" });
    await ctx.manager.prompt(conversation.id, "hi");
    await settle();
    expect(await ctx.manager.configureConversation(conversation.id, { model: "m2" })).toEqual({
      ok: false,
      error: "对话运行中，暂不能修改配置",
      conflict: true,
    });
    ctx.calls[0].hooks.emit({ type: "turn-end", status: "ok" });
    await settle();
    const payloads = [];
    ctx.manager.subscribe(conversation.id, (p) => payloads.push(p));
    const updated = await ctx.manager.configureConversation(conversation.id, { model: "", permissionMode: "acceptEdits" });
    expect(updated.ok).toBe(true);
    expect(updated.conversation).not.toHaveProperty("model");
    expect(updated.conversation.permissionMode).toBe("acceptEdits");
    expect(ctx.calls[0].driver.disposed).toBe(true);
    expect(payloads).toContainEqual({ kind: "status", conversation: updated.conversation });
    expect(await ctx.manager.configureConversation(conversation.id, { permissionMode: "bogus" })).toEqual({
      ok: false,
      error: "无效的权限模式",
    });
    expect(await ctx.manager.configureConversation(conversation.id, { model: "x".repeat(121) })).toEqual({
      ok: false,
      error: "模型名过长",
    });
    expect(await ctx.manager.configureConversation("missing", {})).toEqual({ ok: false, error: "对话不存在", notFound: true });
  });

  it("renames conversations with length validation", async () => {
    const ctx = setup();
    const { conversation } = await workspaceAndConversation(ctx);
    expect(await ctx.manager.renameConversation(conversation.id, "  ")).toEqual({ ok: false, error: "标题须为 1-200 字符" });
    expect(await ctx.manager.renameConversation(conversation.id, "x".repeat(201))).toEqual({
      ok: false,
      error: "标题须为 1-200 字符",
    });
    expect(await ctx.manager.renameConversation("missing", "t")).toEqual({ ok: false, error: "对话不存在", notFound: true });
    const renamed = await ctx.manager.renameConversation(conversation.id, "  renamed  ");
    expect(renamed).toMatchObject({ ok: true, conversation: { title: "renamed" } });
    expect(ctx.store.getConversation(conversation.id).title).toBe("renamed");
  });

  it("deletes conversations, events and runtime and notifies subscribers", async () => {
    const ctx = setup();
    const { conversation } = await workspaceAndConversation(ctx);
    await ctx.manager.prompt(conversation.id, "hi");
    await settle();
    const payloads = [];
    ctx.manager.subscribe(conversation.id, (p) => payloads.push(p));
    expect(await ctx.manager.deleteConversation(conversation.id)).toEqual({ ok: true });
    expect(ctx.calls[0].driver.disposed).toBe(true);
    expect(ctx.store.getConversation(conversation.id)).toBeUndefined();
    expect(ctx.store.listEvents(conversation.id)).toEqual([]);
    expect(payloads).toContainEqual({ kind: "notice", text: "对话已删除" });
    expect(await ctx.manager.deleteConversation(conversation.id)).toEqual({ ok: false, error: "对话不存在", notFound: true });
  });

  it("snapshots persisted events and timeline with since filtering", async () => {
    const ctx = setup();
    const { conversation } = await workspaceAndConversation(ctx);
    await ctx.manager.prompt(conversation.id, "hello");
    const { hooks } = ctx.calls[0];
    hooks.emit({ type: "item-start", itemId: "c1", kind: "assistant" });
    hooks.emit({ type: "item-final", itemId: "c1", patch: { text: "hi back" } });
    hooks.emit({ type: "turn-end", status: "ok" });
    await settle();
    expect(ctx.manager.snapshot("missing")).toBeUndefined();
    const snap = ctx.manager.snapshot(conversation.id);
    expect(snap.conversation.id).toBe(conversation.id);
    expect(snap.events).toHaveLength(5);
    expect(snap.lastSeq).toBe(5);
    expect(snap.timeline).toEqual({
      turn: "idle",
      entries: [
        { type: "user", text: "hello" },
        { type: "item", item: { itemId: "c1", kind: "assistant", status: "done", text: "hi back", finished: true } },
      ],
    });
    expect(ctx.manager.snapshot(conversation.id, 3).events.map((r) => r.seq)).toEqual([4, 5]);
  });

  it("repairs stale running conversations and disposes cleanly", async () => {
    const ctx = setup();
    const { conversation } = await workspaceAndConversation(ctx);
    await ctx.store.putConversation({ ...ctx.store.getConversation(conversation.id), status: "running" });
    await ctx.manager.repairStale();
    expect(ctx.store.getConversation(conversation.id).status).toBe("idle");
    const payloads = [];
    ctx.manager.subscribe(conversation.id, (p) => payloads.push(p));
    await ctx.manager.prompt(conversation.id, "hi");
    ctx.manager.dispose();
    expect(ctx.calls[0].driver.disposed).toBe(true);
    ctx.calls[0].hooks.delta("c1", "text", "x");
    expect(payloads).toEqual([{ kind: "status", conversation: expect.objectContaining({ status: "running" }) }]);
  });

  it("delivers streamed deltas after the item-start event that precedes them", async () => {
    const ctx = setup();
    const { conversation } = await workspaceAndConversation(ctx);
    await ctx.manager.prompt(conversation.id, "hi");
    await settle();
    const payloads = [];
    ctx.manager.subscribe(conversation.id, (p) => payloads.push(p));
    const { hooks } = ctx.calls[0];
    hooks.emit({ type: "item-start", itemId: "m1b0", kind: "assistant" });
    hooks.delta("m1b0", "text", "Hel");
    hooks.delta("m1b0", "text", "lo");
    hooks.emit({ type: "item-final", itemId: "m1b0", patch: { text: "Hello" } });
    await settle();
    expect(payloads.map((p) => (p.kind === "event" ? p.event.type : p.kind))).toEqual([
      "item-start",
      "delta",
      "delta",
      "item-final",
    ]);
    expect(payloads[0].event).toEqual({ type: "item-start", itemId: "m1b0", kind: "assistant" });
    expect(payloads[3].event.type).toBe("item-final");
  });

  it("surfaces storage failures as notices and errors", async () => {
    const ctx = setup();
    const { conversation } = await workspaceAndConversation(ctx);
    const payloads = [];
    ctx.manager.subscribe(conversation.id, (p) => payloads.push(p));
    const originalTranscriptPut = ctx.tables.transcript.put;
    ctx.tables.transcript.put = async () => {
      throw new Error("disk full");
    };
    await ctx.manager.prompt(conversation.id, "hi");
    await settle();
    expect(payloads).toContainEqual({ kind: "notice", text: "事件写入存储失败，刷新后可能缺失该条" });
    ctx.tables.transcript.put = originalTranscriptPut;
    ctx.calls[0].hooks.meta({ sessionRef: "s1" });
    await settle();
    expect(payloads).toContainEqual({ kind: "status", conversation: expect.objectContaining({ agentSessionRef: "s1" }) });
    ctx.tables.conversations.put = async () => {
      throw new Error("disk full");
    };
    ctx.calls[0].hooks.meta({ model: "m9" });
    await settle();
    expect(payloads).toContainEqual({ kind: "notice", text: "会话信息写入存储失败" });
    ctx.calls[0].hooks.emit({ type: "turn-end", status: "ok" });
    await settle();
    expect(payloads).toContainEqual({ kind: "notice", text: "对话状态写入存储失败" });
  });
});
