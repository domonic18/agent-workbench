import { describe, expect, it, vi } from "vitest";
import { createRoutes, ROUTE_PATHS } from "./routes.js";

const CATALOG = [{ id: "claude-code", kind: "claude-code", label: "Claude Code", available: true, permissionModes: ["default"] }];

function fakeManager(overrides = {}) {
  return {
    listWorkspaces: vi.fn(() => [{ id: "w1", path: "/w", name: "w" }]),
    addWorkspace: vi.fn(async (path) => ({ ok: true, workspace: { id: "w1", path } })),
    removeWorkspace: vi.fn(async () => ({ ok: true })),
    listConversations: vi.fn((workspaceId) => (workspaceId === undefined ? [{ id: "c1" }, { id: "c2" }] : [{ id: "c1", workspaceId }])),
    createConversation: vi.fn(async (input) => ({ ok: true, conversation: { id: "c1", ...input } })),
    configureConversation: vi.fn(async (id, input) => ({ ok: true, conversation: { id, ...input } })),
    renameConversation: vi.fn(async (id, title) => ({ ok: true, conversation: { id, title } })),
    deleteConversation: vi.fn(async () => ({ ok: true })),
    prompt: vi.fn(async () => ({ ok: true })),
    cancel: vi.fn(() => ({ ok: true })),
    respond: vi.fn(() => ({ ok: true })),
    snapshot: vi.fn((id) =>
      id === "c1" ? { conversation: { id }, events: [], timeline: { entries: [], turn: "idle" }, lastSeq: 0 } : undefined,
    ),
    subscribe: vi.fn(() => () => {}),
    ...overrides,
  };
}

function listDirs(path) {
  if (path === "/w") return { ok: true, path: "/w", dirs: [{ name: "sub", path: "/w/sub" }] };
  if (path === "/home/me") return { ok: true, path: "/home/me", dirs: [] };
  return { ok: false, error: "路径不存在或无法访问" };
}

function setup({ managerOverrides, homePath = "/home/me", getManager } = {}) {
  const manager = fakeManager(managerOverrides);
  const routes = createRoutes({
    getManager: getManager ?? (async () => manager),
    getCatalog: () => CATALOG,
    listDirs,
    homePath,
  });
  const byPath = new Map(routes.map((route) => [route.path, route]));
  return { manager, routes, byPath };
}

async function call(route, method, { body, query } = {}) {
  const search = query === undefined ? "" : `?${new URLSearchParams(query)}`;
  const init = { method };
  if (body !== undefined) {
    init.body = typeof body === "string" ? body : JSON.stringify(body);
    init.headers = { "content-type": "application/json" };
  }
  const response = await route.fetch(new Request(`http://localhost${route.path}${search}`, init));
  return { status: response.status, body: await response.json() };
}

describe("agents routes descriptors", () => {
  it("registers every path under /api/aw-agents with buffered bodies", () => {
    const { routes } = setup();
    expect(routes.map((route) => route.path)).toEqual(Object.values(ROUTE_PATHS));
    expect(new Set(routes.map((route) => route.path)).size).toBe(routes.length);
    for (const route of routes) {
      expect(route.path.startsWith("/api/aw-agents/")).toBe(true);
      expect(route.requestBody).toBe("buffered");
      expect(route.methods.length).toBe(1);
      expect(["GET", "POST"]).toContain(route.methods[0]);
      expect(typeof route.fetch).toBe("function");
    }
  });

  it("answers 503 before storage is ready and 500 on handler throw", async () => {
    const notReady = setup({ getManager: async () => Promise.reject(new Error("pending")) });
    expect(await call(notReady.byPath.get(ROUTE_PATHS.state), "GET")).toEqual({
      status: 503,
      body: { ok: false, error: "存储域 aw_agents 未就绪" },
    });
    const failing = setup({
      managerOverrides: {
        listWorkspaces: vi.fn(() => {
          throw new Error("boom");
        }),
      },
    });
    expect(await call(failing.byPath.get(ROUTE_PATHS.state), "GET")).toEqual({
      status: 500,
      body: { ok: false, error: "内部错误" },
    });
  });
});

describe("agents routes catalog, state and fs", () => {
  it("serves catalog and state snapshots", async () => {
    const { byPath } = setup();
    expect(await call(byPath.get(ROUTE_PATHS.catalog), "GET")).toEqual({ status: 200, body: { agents: CATALOG } });
    const state = await call(byPath.get(ROUTE_PATHS.state), "GET");
    expect(state).toEqual({
      status: 200,
      body: {
        workspaces: [{ id: "w1", path: "/w", name: "w" }],
        conversations: [{ id: "c1" }, { id: "c2" }],
        agents: CATALOG,
        home: { ok: true, path: "/home/me", dirs: [] },
      },
    });
    const noHome = setup({ homePath: "" });
    expect((await call(noHome.byPath.get(ROUTE_PATHS.state), "GET")).body.home).toEqual({ ok: false, error: "无法定位主目录" });
  });

  it("lists directories and validates request bodies", async () => {
    const { byPath } = setup();
    const route = byPath.get(ROUTE_PATHS.fsList);
    expect(await call(route, "POST", { body: "{bad" })).toEqual({ status: 400, body: { ok: false, error: "请求体须为 JSON 对象" } });
    expect(await call(route, "POST", { body: [] })).toEqual({ status: 400, body: { ok: false, error: "请求体须为 JSON 对象" } });
    expect(await call(route, "POST", { body: {} })).toEqual({ status: 400, body: { ok: false, error: "缺少 path" } });
    expect(await call(route, "POST", { body: { path: "/missing" } })).toEqual({
      status: 400,
      body: { ok: false, error: "路径不存在或无法访问" },
    });
    expect(await call(route, "POST", { body: { path: "/w" } })).toEqual({
      status: 200,
      body: { ok: true, path: "/w", dirs: [{ name: "sub", path: "/w/sub" }] },
    });
  });

  it("adds only existing directories and removes workspaces", async () => {
    const { manager, byPath } = setup();
    const add = byPath.get(ROUTE_PATHS.workspaceAdd);
    expect(await call(add, "POST", { body: {} })).toEqual({ status: 400, body: { ok: false, error: "缺少 path" } });
    expect(await call(add, "POST", { body: { path: "/missing" } })).toEqual({
      status: 400,
      body: { ok: false, error: "路径不存在或无法访问" },
    });
    expect(await call(add, "POST", { body: { path: "/w" } })).toEqual({
      status: 200,
      body: { ok: true, workspace: { id: "w1", path: "/w" }, existing: false },
    });
    expect(manager.addWorkspace).toHaveBeenCalledWith("/w");
    const remove = byPath.get(ROUTE_PATHS.workspaceRemove);
    expect(await call(remove, "POST", { body: {} })).toEqual({ status: 400, body: { ok: false, error: "缺少 id" } });
    expect(await call(remove, "POST", { body: { id: "w1" } })).toEqual({ status: 200, body: { ok: true } });
  });
});

describe("agents routes conversations", () => {
  it("creates conversations and lists them by workspace", async () => {
    const { manager, byPath } = setup({
      managerOverrides: {
        createConversation: vi.fn(async (input) => ({ ok: true, conversation: { id: "c9", ...input } })),
      },
    });
    const create = byPath.get(ROUTE_PATHS.conversationCreate);
    expect(await call(create, "POST", { body: { agentId: "claude-code" } })).toEqual({
      status: 400,
      body: { ok: false, error: "缺少 workspaceId" },
    });
    expect(await call(create, "POST", { body: { workspaceId: "w1" } })).toEqual({
      status: 400,
      body: { ok: false, error: "缺少 agentId" },
    });
    const created = await call(create, "POST", {
      body: { workspaceId: "w1", agentId: "claude-code", model: "m", permissionMode: "plan" },
    });
    expect(created.status).toBe(200);
    expect(created.body.conversation).toMatchObject({ id: "c9", workspaceId: "w1", agentId: "claude-code", model: "m", permissionMode: "plan" });
    const list = byPath.get(ROUTE_PATHS.conversations);
    expect(await call(list, "GET", { query: { workspaceId: "w7" } })).toEqual({
      status: 200,
      body: { conversations: [{ id: "c1", workspaceId: "w7" }] },
    });
    expect(manager.listConversations).toHaveBeenCalledWith("w7");
    expect((await call(list, "GET")).body.conversations).toHaveLength(2);
    expect(manager.listConversations).toHaveBeenCalledWith(undefined);
  });

  it("serves conversation snapshots and 404s unknown ones", async () => {
    const { byPath } = setup();
    const route = byPath.get(ROUTE_PATHS.conversationGet);
    expect(await call(route, "GET")).toEqual({ status: 400, body: { ok: false, error: "缺少 conversationId" } });
    expect(await call(route, "GET", { query: { conversationId: "nope" } })).toEqual({
      status: 404,
      body: { ok: false, error: "对话不存在" },
    });
    expect(await call(route, "GET", { query: { conversationId: "c1" } })).toEqual({
      status: 200,
      body: { conversation: { id: "c1" }, events: [], timeline: { entries: [], turn: "idle" }, lastSeq: 0 },
    });
  });

  it("validates and maps prompt, cancel and configure results", async () => {
    const { byPath, manager } = setup({
      managerOverrides: {
        prompt: vi.fn(async () => ({ ok: false, error: "当前对话正在运行，请等待或取消", conflict: true })),
        cancel: vi.fn(() => ({ ok: false, error: "当前没有运行中的回合" })),
      },
    });
    const prompt = byPath.get(ROUTE_PATHS.conversationPrompt);
    expect(await call(prompt, "POST", { body: { text: "hi" } })).toEqual({
      status: 400,
      body: { ok: false, error: "缺少 conversationId" },
    });
    expect(await call(prompt, "POST", { body: { conversationId: "c1", text: "  " } })).toEqual({
      status: 400,
      body: { ok: false, error: "缺少 text" },
    });
    expect(await call(prompt, "POST", { body: { conversationId: "c1", text: "hi" } })).toEqual({
      status: 409,
      body: { ok: false, error: "当前对话正在运行，请等待或取消" },
    });
    expect(manager.prompt).toHaveBeenCalledWith("c1", "hi");
    expect(await call(byPath.get(ROUTE_PATHS.conversationCancel), "POST", { body: { conversationId: "c1" } })).toEqual({
      status: 400,
      body: { ok: false, error: "当前没有运行中的回合" },
    });
    const configure = byPath.get(ROUTE_PATHS.conversationConfigure);
    expect(
      await call(configure, "POST", { body: { conversationId: "c1", model: "m2", permissionMode: "plan" } }),
    ).toEqual({
      status: 200,
      body: { ok: true, conversation: { id: "c1", model: "m2", permissionMode: "plan" } },
    });
    expect(manager.configureConversation).toHaveBeenCalledWith("c1", { model: "m2", permissionMode: "plan" });
  });

  it("validates respond, rename and delete payloads", async () => {
    const { byPath, manager } = setup({
      managerOverrides: {
        renameConversation: vi.fn(async () => ({ ok: false, error: "对话不存在", notFound: true })),
        deleteConversation: vi.fn(async () => ({ ok: true })),
      },
    });
    const respond = byPath.get(ROUTE_PATHS.conversationRespond);
    expect(await call(respond, "POST", { body: { conversationId: "c1", decision: {} } })).toEqual({
      status: 400,
      body: { ok: false, error: "缺少 requestId" },
    });
    expect(await call(respond, "POST", { body: { conversationId: "c1", requestId: "r1", decision: null } })).toEqual({
      status: 400,
      body: { ok: false, error: "decision 须为对象" },
    });
    expect(await call(respond, "POST", { body: { conversationId: "c1", requestId: 7, decision: { optionId: "allow" } } })).toEqual({
      status: 200,
      body: { ok: true },
    });
    expect(manager.respond).toHaveBeenCalledWith("c1", "7", { optionId: "allow" });
    const rename = byPath.get(ROUTE_PATHS.conversationRename);
    expect(await call(rename, "POST", { body: { conversationId: "c1" } })).toEqual({
      status: 400,
      body: { ok: false, error: "缺少 title" },
    });
    expect(await call(rename, "POST", { body: { conversationId: "c1", title: "t" } })).toEqual({
      status: 404,
      body: { ok: false, error: "对话不存在" },
    });
    expect(await call(byPath.get(ROUTE_PATHS.conversationDelete), "POST", { body: { conversationId: "c1" } })).toEqual({
      status: 200,
      body: { ok: true },
    });
  });

  it("streams SSE with snapshot first and rejects missing conversations", async () => {
    const { manager, byPath } = setup();
    const route = byPath.get(ROUTE_PATHS.events);
    expect(await call(route, "GET")).toEqual({ status: 400, body: { ok: false, error: "缺少 conversationId" } });
    expect(await call(route, "GET", { query: { conversationId: "nope" } })).toEqual({
      status: 404,
      body: { ok: false, error: "对话不存在" },
    });
    const controller = new AbortController();
    const request = new Request("http://localhost/api/aw-agents/events?conversationId=c1&since=4", { signal: controller.signal });
    const response = await route.fetch(request);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = response.body.getReader();
    const chunk = await reader.read();
    const text = new TextDecoder().decode(chunk.value);
    expect(text).toContain('data: {"kind":"snapshot"');
    expect(text).toContain('"lastSeq":0');
    expect(manager.snapshot).toHaveBeenCalledWith("c1", 4);
    expect(manager.subscribe).toHaveBeenCalledWith("c1", expect.any(Function));
    controller.abort();
    await reader.cancel();
    const plain = new AbortController();
    const response2 = await route.fetch(
      new Request("http://localhost/api/aw-agents/events?conversationId=c1&since=abc", { signal: plain.signal }),
    );
    const reader2 = response2.body.getReader();
    await reader2.read();
    expect(manager.snapshot).toHaveBeenCalledWith("c1", undefined);
    plain.abort();
    await reader2.cancel();
  });
});
