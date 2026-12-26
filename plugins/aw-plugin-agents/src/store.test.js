import { describe, expect, it } from "vitest";
import { createAgentsStore } from "./store.js";
import { transcriptKey, workspaceId } from "./store-records.js";

const AT = "2026-12-26T00:00:00.000Z";

function memoryTable() {
  const map = new Map();
  const deleted = [];
  return {
    map,
    deleted,
    keys: () => map.keys(),
    get: (key) => map.get(key),
    put: async (key, value) => {
      map.set(key, value);
    },
    delete: async (key) => {
      map.delete(key);
    },
    deleteMany: async (keys) => {
      deleted.push(...keys);
      for (const key of keys) map.delete(key);
    },
  };
}

function makeStore() {
  const tables = { workspaces: memoryTable(), conversations: memoryTable(), transcript: memoryTable() };
  return { tables, store: createAgentsStore(tables) };
}

function workspace(path = "/tmp/project") {
  return { id: workspaceId(path), path, name: "project", addedAt: AT };
}

function conversation(id = "conv-1", overrides = {}) {
  return {
    id,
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

describe("workspaces", () => {
  it("puts, lists and finds workspaces", async () => {
    const { store } = makeStore();
    const record = workspace();
    await store.putWorkspace(record);
    expect(store.listWorkspaces()).toEqual([record]);
    expect(store.getWorkspace(record.id)).toEqual(record);
    expect(store.findWorkspaceByPath("/tmp/project")).toEqual(record);
    expect(store.getWorkspace("missing")).toBeUndefined();
  });

  it("rejects invalid workspace records before writing", async () => {
    const { store, tables } = makeStore();
    await expect(store.putWorkspace({ id: "bad" })).rejects.toThrow("工作区记录不合法");
    expect(tables.workspaces.map.size).toBe(0);
  });

  it("removes workspaces", async () => {
    const { store } = makeStore();
    const record = workspace();
    await store.putWorkspace(record);
    await store.removeWorkspace(record.id);
    expect(store.listWorkspaces()).toEqual([]);
  });
});

describe("conversations", () => {
  it("puts, lists and validates conversations", async () => {
    const { store } = makeStore();
    const record = conversation();
    await store.putConversation(record);
    expect(store.listConversations()).toEqual([record]);
    expect(store.getConversation("conv-1")).toEqual(record);
    await expect(store.putConversation(conversation("conv-2", { status: "stuck" }))).rejects.toThrow("对话记录不合法");
  });
});

describe("transcript", () => {
  it("appends events under deterministic keys and lists sorted by seq", async () => {
    const { store, tables } = makeStore();
    await store.appendEvent({ conversationId: "conv-1", seq: 2, at: AT, event: { type: "turn-end", status: "ok" } });
    await store.appendEvent({ conversationId: "conv-1", seq: 1, at: AT, event: { type: "turn-start" } });
    await store.appendEvent({ conversationId: "conv-2", seq: 1, at: AT, event: { type: "turn-start" } });
    const events = store.listEvents("conv-1");
    expect(events.map((record) => record.seq)).toEqual([1, 2]);
    expect(tables.transcript.map.has(transcriptKey("conv-1", 1))).toBe(true);
    expect(store.listEvents("conv-2")).toHaveLength(1);
  });

  it("computes nextSeq from existing events", async () => {
    const { store } = makeStore();
    expect(store.nextSeq("conv-1")).toBe(1);
    await store.appendEvent({ conversationId: "conv-1", seq: 1, at: AT, event: { type: "turn-start" } });
    await store.appendEvent({ conversationId: "conv-1", seq: 4, at: AT, event: { type: "turn-end", status: "ok" } });
    await store.appendEvent({ conversationId: "conv-2", seq: 9, at: AT, event: { type: "turn-start" } });
    expect(store.nextSeq("conv-1")).toBe(5);
    expect(store.nextSeq("conv-3")).toBe(1);
  });

  it("validates events on append", async () => {
    const { store } = makeStore();
    await expect(
      store.appendEvent({ conversationId: "conv-1", seq: 1, at: AT, event: { type: "bogus" } }),
    ).rejects.toThrow("事件记录不合法");
  });

  it("removes only the conversation's events", async () => {
    const { store, tables } = makeStore();
    await store.appendEvent({ conversationId: "conv-1", seq: 1, at: AT, event: { type: "turn-start" } });
    await store.appendEvent({ conversationId: "conv-1", seq: 2, at: AT, event: { type: "turn-end", status: "ok" } });
    await store.appendEvent({ conversationId: "conv-2", seq: 1, at: AT, event: { type: "turn-start" } });
    await store.removeEvents("conv-1");
    expect(store.listEvents("conv-1")).toEqual([]);
    expect(store.listEvents("conv-2")).toHaveLength(1);
    expect(tables.transcript.deleted).toHaveLength(2);
    await store.removeEvents("conv-3");
  });
});
