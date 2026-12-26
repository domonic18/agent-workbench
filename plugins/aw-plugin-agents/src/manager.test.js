import { describe, expect, it } from "vitest";
import { workspaceId } from "./store-records.js";
import { AGENTS, setup, settle, workspaceAndConversation } from "./manager-fixture.js";

describe("agents manager workspaces", () => {
  it("adds, dedupes and sorts workspaces", async () => {
    const ctx = setup();
    const added = await ctx.manager.addWorkspace("/tmp/alpha/");
    expect(added).toMatchObject({ ok: true, workspace: { path: "/tmp/alpha", name: "alpha" } });
    expect(added.workspace.id).toBe(workspaceId("/tmp/alpha"));
    expect(await ctx.manager.addWorkspace("/tmp/alpha")).toMatchObject({ ok: true, existing: true });
    expect(await ctx.manager.addWorkspace("relative/path")).toEqual({ ok: false, error: "路径须为绝对路径" });
    await ctx.manager.addWorkspace("/tmp/beta");
    expect(ctx.manager.listWorkspaces().map((w) => w.path)).toEqual(["/tmp/alpha", "/tmp/beta"]);
  });

  it("removes a workspace together with its conversations and runtime", async () => {
    const ctx = setup();
    const { workspace, conversation } = await workspaceAndConversation(ctx);
    await ctx.manager.prompt(conversation.id, "hi");
    await settle();
    expect(await ctx.manager.removeWorkspace(workspace.id)).toEqual({ ok: true });
    expect(ctx.store.listConversations()).toEqual([]);
    expect(ctx.store.listEvents(conversation.id)).toEqual([]);
    expect(ctx.calls[0].driver.disposed).toBe(true);
    expect(await ctx.manager.removeWorkspace(workspace.id)).toEqual({ ok: false, error: "工作区不存在", notFound: true });
  });

  it("reports workspace write and delete failures", async () => {
    const failing = setup();
    failing.tables.workspaces.put = async () => {
      throw new Error("x");
    };
    expect(await failing.manager.addWorkspace("/tmp/x")).toEqual({ ok: false, error: "工作区写入失败" });
    const ctx = setup();
    const added = await ctx.manager.addWorkspace("/tmp/y");
    ctx.tables.workspaces.delete = async () => {
      throw new Error("x");
    };
    expect(await ctx.manager.removeWorkspace(added.workspace.id)).toEqual({ ok: false, error: "工作区删除失败" });
  });
});

describe("agents manager conversations", () => {
  it("validates createConversation input and stores optional config", async () => {
    const ctx = setup();
    const added = await ctx.manager.addWorkspace("/tmp/work");
    const ws = added.workspace.id;
    expect(await ctx.manager.createConversation({ workspaceId: "nope", agentId: "claude-code" })).toEqual({
      ok: false,
      error: "工作区不存在",
      notFound: true,
    });
    expect(await ctx.manager.createConversation({ workspaceId: ws, agentId: "unknown" })).toEqual({ ok: false, error: "Agent 不存在" });
    expect(await ctx.manager.createConversation({ workspaceId: ws, agentId: "codex" })).toEqual({
      ok: false,
      error: "Agent Codex 在本机不可用",
    });
    expect(await ctx.manager.createConversation({ workspaceId: ws, agentId: "claude-code", permissionMode: "bogus" })).toEqual({
      ok: false,
      error: "无效的权限模式",
    });
    expect(await ctx.manager.createConversation({ workspaceId: ws, agentId: "claude-code", model: "x".repeat(121) })).toEqual({
      ok: false,
      error: "模型名过长",
    });
    const created = await ctx.manager.createConversation({
      workspaceId: ws,
      agentId: "claude-code",
      model: "  m1  ",
      permissionMode: "plan",
    });
    expect(created).toMatchObject({
      ok: true,
      conversation: {
        id: "id-1",
        workspaceId: ws,
        agentId: "claude-code",
        kind: "claude-code",
        title: "",
        status: "idle",
        model: "m1",
        permissionMode: "plan",
      },
    });
  });

  it("lists conversations filtered by workspace and sorted by updatedAt", async () => {
    const ctx = setup();
    const { workspace, conversation } = await workspaceAndConversation(ctx);
    const other = await ctx.manager.addWorkspace("/tmp/other");
    const second = await ctx.manager.createConversation({ workspaceId: other.workspace.id, agentId: "claude-code" });
    expect(ctx.manager.listConversations(workspace.id).map((c) => c.id)).toEqual([conversation.id]);
    expect(ctx.manager.listConversations().map((c) => c.id)).toEqual([second.conversation.id, conversation.id]);
    await ctx.manager.renameConversation(conversation.id, "fresh");
    expect(ctx.manager.listConversations().map((c) => c.id)).toEqual([conversation.id, second.conversation.id]);
  });

  it("returns an error when the running state cannot be saved", async () => {
    const ctx = setup();
    const { conversation } = await workspaceAndConversation(ctx);
    ctx.tables.conversations.put = async () => {
      throw new Error("x");
    };
    expect(await ctx.manager.prompt(conversation.id, "hi")).toEqual({ ok: false, error: "对话状态写入失败" });
    expect(ctx.calls).toHaveLength(0);
  });
});

describe("agents manager prompt lifecycle", () => {
  it("launches the driver, persists events and broadcasts deltas, meta and status", async () => {
    const ctx = setup();
    const { conversation } = await workspaceAndConversation(ctx);
    const payloads = [];
    ctx.manager.subscribe(conversation.id, (payload) => payloads.push(payload));
    expect(await ctx.manager.prompt(conversation.id, "  hello  ")).toEqual({ ok: true });
    expect(ctx.calls).toHaveLength(1);
    expect(ctx.calls[0]).toMatchObject({ cwd: "/tmp/work", conversation: { id: conversation.id }, entry: AGENTS["claude-code"].entry });
    expect(ctx.calls[0].driver.protocol.prompts).toEqual(["hello"]);
    expect(ctx.store.getConversation(conversation.id)).toMatchObject({ status: "running", title: "hello" });
    const { hooks } = ctx.calls[0];
    hooks.delta("c1", "text", "Hel");
    hooks.emit({ type: "item-start", itemId: "c1", kind: "assistant" });
    hooks.meta({ sessionRef: "sess-9", model: "claude-x" });
    hooks.emit({ type: "item-final", itemId: "c1", patch: { text: "Hello" } });
    hooks.emit({ type: "turn-end", status: "ok" });
    await settle();
    expect(ctx.store.getConversation(conversation.id)).toMatchObject({
      status: "idle",
      agentSessionRef: "sess-9",
      resolvedModel: "claude-x",
    });
    expect(ctx.store.listEvents(conversation.id).map((r) => [r.seq, r.event.type])).toEqual([
      [1, "user-message"],
      [2, "turn-start"],
      [3, "item-start"],
      [4, "item-final"],
      [5, "turn-end"],
    ]);
    expect(payloads).toContainEqual({ kind: "delta", itemId: "c1", field: "text", delta: "Hel" });
    expect(payloads.some((p) => p.kind === "status" && p.conversation.status === "idle")).toBe(true);
    expect(payloads.some((p) => p.kind === "event" && p.event.type === "item-final")).toBe(true);
    await ctx.manager.prompt(conversation.id, "next");
    expect(ctx.calls).toHaveLength(1);
    expect(ctx.calls[0].driver.protocol.prompts).toEqual(["hello", "next"]);
    ctx.calls[0].onExit({ code: 1, signal: null, stderrTail: "fatal detail" });
    await settle();
    expect(ctx.store.getConversation(conversation.id).status).toBe("error");
    const [errorItem, turnEnd] = ctx.store.listEvents(conversation.id).slice(-2).map((r) => r.event);
    expect(errorItem).toMatchObject({ type: "item-start", kind: "error", status: "failed" });
    expect(errorItem.text).toContain("Agent 进程退出（code=1）");
    expect(errorItem.text).toContain("fatal detail");
    expect(turnEnd).toMatchObject({ type: "turn-end", status: "error", error: "Agent 进程退出（code=1）" });
    await ctx.manager.prompt(conversation.id, "after");
    expect(ctx.calls).toHaveLength(2);
    expect(ctx.calls[1].conversation.agentSessionRef).toBe("sess-9");
    ctx.manager.dispose();
  });

  it("validates prompts and rejects concurrent turns", async () => {
    const ctx = setup();
    const { conversation } = await workspaceAndConversation(ctx);
    expect(await ctx.manager.prompt(conversation.id, "   ")).toEqual({ ok: false, error: "消息不能为空" });
    expect(await ctx.manager.prompt(conversation.id, "x".repeat(20001))).toEqual({ ok: false, error: "消息过长" });
    expect(await ctx.manager.prompt("missing", "hi")).toEqual({ ok: false, error: "对话不存在", notFound: true });
    const first = ctx.manager.prompt(conversation.id, "one");
    expect(await ctx.manager.prompt(conversation.id, "two")).toEqual({
      ok: false,
      error: "当前对话正在运行，请等待或取消",
      conflict: true,
    });
    expect(await first).toEqual({ ok: true });
    expect(await ctx.manager.prompt(conversation.id, "three")).toEqual({
      ok: false,
      error: "当前对话正在运行，请等待或取消",
      conflict: true,
    });
  });

  it("describes startup failures and signals in error items", async () => {
    const ctx = setup();
    const { conversation } = await workspaceAndConversation(ctx);
    await ctx.manager.prompt(conversation.id, "one");
    ctx.calls[0].onExit({ error: new Error("ENOENT") });
    await settle();
    expect(ctx.store.listEvents(conversation.id).at(-2).event.text).toContain("进程启动失败：ENOENT");
    await ctx.manager.prompt(conversation.id, "two");
    ctx.calls[1].onExit({ code: null, signal: "SIGKILL" });
    await settle();
    expect(ctx.store.listEvents(conversation.id).at(-1).event).toMatchObject({
      type: "turn-end",
      status: "error",
      error: "Agent 进程终止（signal=SIGKILL）",
    });
  });
});
