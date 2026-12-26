const BASE = "/api/aw-dispatch";

export const STORE_UNAVAILABLE = "存储域 aw_dispatch 未就绪";

export const ROUTE_PATHS = {
  items: `${BASE}/items`,
  itemAdd: `${BASE}/item/add`,
  itemCancel: `${BASE}/item/cancel`,
  run: `${BASE}/run`,
};

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function failure(result) {
  return json(result?.notFound ? 404 : 400, { ok: false, error: result?.error ?? "请求失败" });
}

async function readBody(request) {
  try {
    const body = await request.json();
    return body !== null && typeof body === "object" && !Array.isArray(body) ? body : undefined;
  } catch {
    return undefined;
  }
}

function hasString(body, key) {
  return typeof body[key] === "string" && body[key].length > 0;
}

export function createRoutes({ getManager }) {
  async function withManager(handler) {
    let manager;
    try {
      manager = await getManager();
    } catch {
      manager = undefined;
    }
    if (manager === undefined) return json(503, { ok: false, error: STORE_UNAVAILABLE });
    try {
      return await handler(manager);
    } catch {
      return json(500, { ok: false, error: "内部错误" });
    }
  }

  function getRoute(path, handle) {
    return { path, methods: ["GET"], requestBody: "buffered", fetch: (request) => handle(request) };
  }

  function postRoute(path, handle) {
    return {
      path,
      methods: ["POST"],
      requestBody: "buffered",
      fetch: async (request) => {
        const body = await readBody(request);
        if (body === undefined) return json(400, { ok: false, error: "请求体须为 JSON 对象" });
        return handle(body, request);
      },
    };
  }

  return [
    getRoute(ROUTE_PATHS.items, () => withManager((manager) => json(200, { items: manager.listItems() }))),
    postRoute(ROUTE_PATHS.itemAdd, (body) =>
      withManager(async (manager) => {
        const result = await manager.addItem(body);
        return result.ok ? json(200, { ok: true, item: result.item }) : failure(result);
      }),
    ),
    postRoute(ROUTE_PATHS.itemCancel, (body) => {
      if (!hasString(body, "id")) return json(400, { ok: false, error: "缺少 id" });
      return withManager(async (manager) => {
        const result = await manager.cancelItem(body.id);
        return result.ok ? json(200, { ok: true }) : failure(result);
      });
    }),
    postRoute(ROUTE_PATHS.run, () =>
      withManager(async (manager) => {
        const result = await manager.runRound();
        return result.ok ? json(200, result) : json(503, { ok: false, error: result.error });
      }),
    ),
  ];
}
