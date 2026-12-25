import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchAgentBackends,
  fetchNativeSessions,
  refreshNativeSessions,
  type NativeSessionCatalog,
} from "./hosted.js";

function fakeResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as Response;
}

const CATALOG: NativeSessionCatalog = {
  backend: "acp:gemini",
  pending: false,
  entries: [{ session_id: "s1", title: "旧会话", cwd: "/work/ph", updated_at: 12 }],
  fetchedAt: 100,
  error: "",
};

describe("宿主形态 API", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async () => fakeResponse({}));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("后端可用性按机器过滤,缺省不带查询串", async () => {
    fetchMock.mockResolvedValueOnce(fakeResponse({ items: [] }));
    await fetchAgentBackends("m 1");
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/agent-backends?machineId=m%201");

    fetchMock.mockResolvedValueOnce(fakeResponse({ items: [] }));
    await fetchAgentBackends(null);
    expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/agent-backends");
  });

  it("读原生会话目录只发 GET 并转义 Agent id", async () => {
    fetchMock.mockResolvedValueOnce(fakeResponse({ nativeSessions: CATALOG }));
    const result = await fetchNativeSessions("agt/a b");

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/agents/agt%2Fa%20b/native-sessions");
    expect(init.method).toBe("GET");
    expect(result.nativeSessions.entries[0]?.session_id).toBe("s1");
  });

  it("列举请求带幂等键与 CSRF 头", async () => {
    fetchMock.mockResolvedValueOnce(fakeResponse({ nativeSessions: CATALOG }));
    await refreshNativeSessions("agt_a");

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/agents/agt_a/native-sessions/refresh");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ "X-Requested-With": "XMLHttpRequest" });
    expect((init.headers as Record<string, string>)["Idempotency-Key"]).toBeTruthy();
  });
});
