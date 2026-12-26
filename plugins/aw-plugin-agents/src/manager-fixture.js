import { vi } from "vitest";
import { createAgentsManager } from "./manager.js";
import { createAgentsStore } from "./store.js";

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
    deleteMany: async (keys) => {
      for (const key of keys) map.delete(key);
    },
  };
}

export const AGENTS = {
  "claude-code": {
    entry: { id: "claude-code", kind: "claude-code", label: "Claude Code", command: "claude", args: [], files: [], preset: false },
    item: {
      id: "claude-code",
      kind: "claude-code",
      label: "Claude Code",
      available: true,
      permissionModes: ["default", "acceptEdits", "plan"],
    },
  },
  codex: {
    entry: { id: "codex", kind: "codex", label: "Codex", command: "codex", args: [], files: [], preset: false },
    item: { id: "codex", kind: "codex", label: "Codex", available: false, permissionModes: ["read-only", "auto", "full-access"] },
  },
};

export function setup() {
  const tables = { workspaces: memoryTable(), conversations: memoryTable(), transcript: memoryTable() };
  const store = createAgentsStore(tables);
  const calls = [];
  function startDriver(params) {
    const protocol = {
      prompts: [],
      cancels: 0,
      responses: [],
      prompt(text) {
        protocol.prompts.push(text);
      },
      cancel() {
        protocol.cancels += 1;
      },
      respond(id, decision) {
        protocol.responses.push({ id, decision });
        return { ok: true };
      },
    };
    const driver = {
      protocol,
      disposed: false,
      dispose: vi.fn(() => {
        driver.disposed = true;
      }),
    };
    calls.push({ ...params, driver });
    return driver;
  }
  let tick = 0;
  let idCounter = 0;
  const manager = createAgentsManager({
    store,
    startDriver,
    resolveAgent: (agentId) => AGENTS[agentId],
    now: () => 1700000000000 + (tick += 1000),
    newId: () => `id-${++idCounter}`,
  });
  return { manager, store, tables, calls };
}

export const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

export async function workspaceAndConversation(ctx, input = {}) {
  const added = await ctx.manager.addWorkspace("/tmp/work");
  const created = await ctx.manager.createConversation({ workspaceId: added.workspace.id, agentId: "claude-code", ...input });
  return { workspace: added.workspace, conversation: created.conversation };
}
