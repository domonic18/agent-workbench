import { vi } from "vitest";
import { createDispatchManager } from "./manager.js";
import { createDispatchStore } from "./store.js";

export const WORKSPACES = [
  { id: "w1", path: "/work/one", name: "one", addedAt: "2026-01-01T00:00:00.000Z" },
  { id: "w2", path: "/work/two", name: "two", addedAt: "2026-01-01T00:00:00.000Z" },
];

function memoryTable() {
  const map = new Map();
  return {
    get: (key) => map.get(key),
    keys: () => [...map.keys()],
    put: async (key, value) => {
      map.set(key, value);
    },
    delete: async (key) => {
      map.delete(key);
    },
  };
}

export function createFakeAgents() {
  const conversations = [];
  const promptCalls = [];
  const cancelCalls = [];
  const subscribers = new Map();
  let counter = 0;
  const agents = {
    listWorkspaces: vi.fn(async () => WORKSPACES),
    listConversations: vi.fn(async () => conversations),
    createConversation: vi.fn(async (input) => {
      counter += 1;
      const conversation = {
        id: `c${counter}`,
        workspaceId: input.workspaceId,
        agentId: input.agentId,
        status: "idle",
        title: "",
      };
      conversations.push(conversation);
      return { ok: true, conversation };
    }),
    prompt: vi.fn(async (conversationId, text) => {
      promptCalls.push({ conversationId, text });
      const conversation = conversations.find((item) => item.id === conversationId);
      if (conversation !== undefined) conversation.status = "running";
      return { ok: true };
    }),
    cancel: vi.fn(async (conversationId) => {
      cancelCalls.push(conversationId);
      return { ok: true };
    }),
    snapshot: vi.fn(),
    subscribe: vi.fn(async (conversationId, listener) => {
      let set = subscribers.get(conversationId);
      if (set === undefined) {
        set = new Set();
        subscribers.set(conversationId, set);
      }
      set.add(listener);
      return () => {
        set.delete(listener);
        if (set.size === 0) subscribers.delete(conversationId);
      };
    }),
  };

  function emit(conversationId, payload) {
    for (const listener of [...(subscribers.get(conversationId) ?? [])]) listener(payload);
  }

  function finish(conversationId, status = "ok") {
    const conversation = conversations.find((item) => item.id === conversationId);
    if (conversation !== undefined) conversation.status = "idle";
    emit(conversationId, {
      kind: "event",
      seq: 1,
      at: "2026-01-01T00:00:00.000Z",
      event: { type: "turn-end", status },
    });
  }

  return { agents, conversations, promptCalls, cancelCalls, subscribers, emit, finish };
}

export function setup(options = {}) {
  const fake = options.fake ?? createFakeAgents();
  const tables = { items: memoryTable() };
  const store = createDispatchStore(tables);
  const probeDirty = options.probeDirty ?? vi.fn(async () => false);
  const sampleSessions = options.sampleSessions ?? vi.fn(() => new Map());
  const warn = vi.fn();
  const intervals = [];
  let clock = options.startAt ?? 1700000000000;
  let idCounter = 0;
  const manager = createDispatchManager({
    store,
    getAgents: options.getAgents ?? (() => fake.agents),
    config: {
      tickMs: 15000,
      maxMachineSessions: 2,
      busySessionWindowMs: 900000,
      backoffRounds: 2,
      backoffMs: 300000,
      gitTimeoutMs: 1000,
      sessionRoots: [],
      ...(options.config ?? {}),
    },
    probeDirty,
    sampleSessions,
    now: () => {
      clock += 1000;
      return clock;
    },
    newId: () => `item-${++idCounter}`,
    warn,
    setIntervalFn: vi.fn((callback, ms) => {
      const handle = { callback, ms, cleared: false, unref: vi.fn() };
      intervals.push(handle);
      return handle;
    }),
    clearIntervalFn: vi.fn((handle) => {
      handle.cleared = true;
    }),
  });
  return {
    manager,
    store,
    tables,
    probeDirty,
    sampleSessions,
    warn,
    intervals,
    advance: (ms) => {
      clock += ms;
    },
    ...fake,
  };
}

export function validItem(overrides = {}) {
  return {
    id: "i1",
    title: "fix build",
    prompt: "fix the build",
    agentId: "claude-code",
    workspaceId: "w1",
    state: "pending",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

export async function flush() {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}
