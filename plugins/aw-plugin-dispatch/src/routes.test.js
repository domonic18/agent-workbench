import { describe, expect, it, vi } from "vitest";
import { createRoutes, ROUTE_PATHS } from "./routes.js";

function fakeManager(overrides = {}) {
  return {
    listItems: vi.fn(() => [{ id: "i1", state: "pending" }]),
    addItem: vi.fn(async (input) => ({ ok: true, item: { id: "i2", ...input, state: "pending" } })),
    cancelItem: vi.fn(async () => ({ ok: true })),
    runRound: vi.fn(async () => ({ ok: true, dispatched: 1, held: 0, failed: 0, skipped: 0 })),
    ...overrides,
  };
}

function setup({ manager = fakeManager(), getManager } = {}) {
  const routes = createRoutes({ getManager: getManager ?? (async () => manager) });
  const byPath = new Map(routes.map((route) => [route.path, route]));
  return { manager, routes, byPath };
}

async function call(route, method, { body } = {}) {
  const init = { method };
  if (body !== undefined) {
    init.body = typeof body === "string" ? body : JSON.stringify(body);
    init.headers = { "content-type": "application/json" };
  }
  const response = await route.fetch(new Request(`http://localhost${route.path}`, init));
  return { status: response.status, body: await response.json() };
}

describe("dispatch routes", () => {
  it("registers every path under /api/aw-dispatch with buffered bodies", () => {
    const { routes } = setup();
    expect(routes.map((route) => route.path)).toEqual(Object.values(ROUTE_PATHS));
    expect(new Set(routes.map((route) => route.path)).size).toBe(routes.length);
    for (const route of routes) {
      expect(route.path.startsWith("/api/aw-dispatch/")).toBe(true);
      expect(route.requestBody).toBe("buffered");
      expect(["GET", "POST"]).toContain(route.methods[0]);
      expect(typeof route.fetch).toBe("function");
    }
  });

  it("answers 503 before storage is ready and 500 on handler throw", async () => {
    const unresolved = setup({ getManager: () => Promise.reject(new Error("pending")) });
    expect(await call(unresolved.byPath.get(ROUTE_PATHS.items), "GET")).toEqual({
      status: 503,
      body: { ok: false, error: "存储域 aw_dispatch 未就绪" },
    });
    const failing = setup({
      manager: fakeManager({
        listItems: vi.fn(() => {
          throw new Error("boom");
        }),
      }),
    });
    expect(await call(failing.byPath.get(ROUTE_PATHS.items), "GET")).toEqual({
      status: 500,
      body: { ok: false, error: "内部错误" },
    });
  });

  it("lists, adds, cancels and runs", async () => {
    const { byPath, manager } = setup();
    expect(await call(byPath.get(ROUTE_PATHS.items), "GET")).toEqual({
      status: 200,
      body: { items: [{ id: "i1", state: "pending" }] },
    });
    const add = byPath.get(ROUTE_PATHS.itemAdd);
    expect(await call(add, "POST", { body: "{bad" })).toEqual({
      status: 400,
      body: { ok: false, error: "请求体须为 JSON 对象" },
    });
    expect(await call(add, "POST", { body: { prompt: "p", agentId: "a", workspaceId: "w1" } })).toEqual({
      status: 200,
      body: { ok: true, item: { id: "i2", prompt: "p", agentId: "a", workspaceId: "w1", state: "pending" } },
    });
    expect(manager.addItem).toHaveBeenCalledWith({ prompt: "p", agentId: "a", workspaceId: "w1" });

    const cancel = byPath.get(ROUTE_PATHS.itemCancel);
    expect(await call(cancel, "POST", { body: {} })).toEqual({ status: 400, body: { ok: false, error: "缺少 id" } });
    expect(await call(cancel, "POST", { body: { id: "i2" } })).toEqual({ status: 200, body: { ok: true } });
    expect(manager.cancelItem).toHaveBeenCalledWith("i2");

    expect(await call(byPath.get(ROUTE_PATHS.run), "POST", { body: {} })).toEqual({
      status: 200,
      body: { ok: true, dispatched: 1, held: 0, failed: 0, skipped: 0 },
    });
  });

  it("maps manager failures to 404/400/503", async () => {
    const { byPath } = setup({
      manager: fakeManager({
        addItem: vi.fn(async () => ({ ok: false, error: "工作区不存在", notFound: true })),
        cancelItem: vi.fn(async () => ({ ok: false, error: "工作项已结束" })),
        runRound: vi.fn(async () => ({ ok: false, error: "外部 Agent 服务（aw-plugin-agents）未就绪" })),
      }),
    });
    expect(await call(byPath.get(ROUTE_PATHS.itemAdd), "POST", { body: {} })).toEqual({
      status: 404,
      body: { ok: false, error: "工作区不存在" },
    });
    expect(await call(byPath.get(ROUTE_PATHS.itemCancel), "POST", { body: { id: "i1" } })).toEqual({
      status: 400,
      body: { ok: false, error: "工作项已结束" },
    });
    expect(await call(byPath.get(ROUTE_PATHS.run), "POST", { body: {} })).toEqual({
      status: 503,
      body: { ok: false, error: "外部 Agent 服务（aw-plugin-agents）未就绪" },
    });
  });
});
