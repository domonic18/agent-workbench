import { createEventStream } from "./sse.js";

const BASE = "/api/aw-agents";

export const ROUTE_PATHS = {
  catalog: `${BASE}/catalog`,
  state: `${BASE}/state`,
  fsList: `${BASE}/fs/list`,
  workspaceAdd: `${BASE}/workspace/add`,
  workspaceRemove: `${BASE}/workspace/remove`,
  conversations: `${BASE}/conversations`,
  conversationCreate: `${BASE}/conversation/create`,
  conversationGet: `${BASE}/conversation`,
  conversationPrompt: `${BASE}/conversation/prompt`,
  conversationConfigure: `${BASE}/conversation/configure`,
  conversationCancel: `${BASE}/conversation/cancel`,
  conversationRespond: `${BASE}/conversation/respond`,
  conversationRename: `${BASE}/conversation/rename`,
  conversationDelete: `${BASE}/conversation/delete`,
  events: `${BASE}/events`,
};

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function failure(result) {
  const status = result?.notFound ? 404 : result?.conflict ? 409 : 400;
  return json(status, { ok: false, error: result?.error ?? "请求失败" });
}

function okResponse(result) {
  return result.ok ? json(200, { ok: true }) : failure(result);
}

function conversationResponse(result) {
  return result.ok ? json(200, { ok: true, conversation: result.conversation }) : failure(result);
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

export function createRoutes({ getManager, getCatalog, listDirs, homePath }) {
  async function withManager(handler) {
    let manager;
    try {
      manager = await getManager();
    } catch {
      return json(503, { ok: false, error: "存储域 aw_agents 未就绪" });
    }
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

  function postConversationRoute(path, handle) {
    return postRoute(path, (body, request) => {
      if (!hasString(body, "conversationId")) return json(400, { ok: false, error: "缺少 conversationId" });
      return withManager((manager) => handle(manager, body, request));
    });
  }

  function listRoute(request) {
    const params = new URL(request.url).searchParams;
    const workspaceId = params.get("workspaceId") || undefined;
    return withManager(async (manager) => json(200, { conversations: manager.listConversations(workspaceId) }));
  }

  function getConversationRoute(request) {
    const conversationId = new URL(request.url).searchParams.get("conversationId");
    if (conversationId === null || conversationId.length === 0) return json(400, { ok: false, error: "缺少 conversationId" });
    return withManager((manager) => {
      const snap = manager.snapshot(conversationId);
      return snap === undefined ? json(404, { ok: false, error: "对话不存在" }) : json(200, snap);
    });
  }

  function eventsRoute(request) {
    const params = new URL(request.url).searchParams;
    const conversationId = params.get("conversationId");
    if (conversationId === null || conversationId.length === 0) return json(400, { ok: false, error: "缺少 conversationId" });
    const sinceRaw = params.get("since");
    const sinceNumber = sinceRaw !== null && sinceRaw.trim() !== "" ? Number(sinceRaw) : NaN;
    const since = Number.isFinite(sinceNumber) ? sinceNumber : undefined;
    return withManager((manager) => {
      if (manager.snapshot(conversationId) === undefined) return json(404, { ok: false, error: "对话不存在" });
      return createEventStream({
        snapshot: () => manager.snapshot(conversationId, since),
        subscribe: (listener) => manager.subscribe(conversationId, listener),
        heartbeatMs: 15000,
        signal: request.signal,
      });
    });
  }

  return [
    getRoute(ROUTE_PATHS.catalog, () => json(200, { agents: getCatalog() })),
    getRoute(ROUTE_PATHS.state, () =>
      withManager((manager) => {
        const home = typeof homePath === "string" && homePath.length > 0 ? listDirs(homePath) : { ok: false, error: "无法定位主目录" };
        return json(200, {
          workspaces: manager.listWorkspaces(),
          conversations: manager.listConversations(),
          agents: getCatalog(),
          home,
        });
      }),
    ),
    postRoute(ROUTE_PATHS.fsList, (body) => {
      if (!hasString(body, "path")) return json(400, { ok: false, error: "缺少 path" });
      const listing = listDirs(body.path);
      return listing.ok ? json(200, listing) : json(400, { ok: false, error: listing.error });
    }),
    postRoute(ROUTE_PATHS.workspaceAdd, (body) => {
      if (!hasString(body, "path")) return json(400, { ok: false, error: "缺少 path" });
      const listing = listDirs(body.path);
      if (!listing.ok) return json(400, { ok: false, error: listing.error });
      return withManager(async (manager) => {
        const result = await manager.addWorkspace(listing.path);
        return result.ok ? json(200, { ok: true, workspace: result.workspace, existing: result.existing === true }) : failure(result);
      });
    }),
    postRoute(ROUTE_PATHS.workspaceRemove, (body) => {
      if (!hasString(body, "id")) return json(400, { ok: false, error: "缺少 id" });
      return withManager(async (manager) => okResponse(await manager.removeWorkspace(body.id)));
    }),
    getRoute(ROUTE_PATHS.conversations, listRoute),
    postRoute(ROUTE_PATHS.conversationCreate, (body) => {
      if (!hasString(body, "workspaceId")) return json(400, { ok: false, error: "缺少 workspaceId" });
      if (!hasString(body, "agentId")) return json(400, { ok: false, error: "缺少 agentId" });
      return withManager(async (manager) => {
        const result = await manager.createConversation({
          workspaceId: body.workspaceId,
          agentId: body.agentId,
          model: body.model,
          permissionMode: body.permissionMode,
        });
        return conversationResponse(result);
      });
    }),
    getRoute(ROUTE_PATHS.conversationGet, getConversationRoute),
    postConversationRoute(ROUTE_PATHS.conversationPrompt, async (manager, body) => {
      if (typeof body.text !== "string" || body.text.trim().length === 0) return json(400, { ok: false, error: "缺少 text" });
      return okResponse(await manager.prompt(body.conversationId, body.text));
    }),
    postConversationRoute(ROUTE_PATHS.conversationConfigure, async (manager, body) =>
      conversationResponse(
        await manager.configureConversation(body.conversationId, {
          model: body.model,
          permissionMode: body.permissionMode,
        }),
      ),
    ),
    postConversationRoute(ROUTE_PATHS.conversationCancel, (manager, body) => okResponse(manager.cancel(body.conversationId))),
    postConversationRoute(ROUTE_PATHS.conversationRespond, (manager, body) => {
      if (typeof body.requestId !== "string" && typeof body.requestId !== "number") {
        return json(400, { ok: false, error: "缺少 requestId" });
      }
      if (body.decision === null || typeof body.decision !== "object" || Array.isArray(body.decision)) {
        return json(400, { ok: false, error: "decision 须为对象" });
      }
      return okResponse(manager.respond(body.conversationId, String(body.requestId), body.decision));
    }),
    postConversationRoute(ROUTE_PATHS.conversationRename, async (manager, body) => {
      if (typeof body.title !== "string") return json(400, { ok: false, error: "缺少 title" });
      return conversationResponse(await manager.renameConversation(body.conversationId, body.title));
    }),
    postConversationRoute(ROUTE_PATHS.conversationDelete, async (manager, body) =>
      okResponse(await manager.deleteConversation(body.conversationId)),
    ),
    getRoute(ROUTE_PATHS.events, eventsRoute),
  ];
}
