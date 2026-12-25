import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAuthSnapshot, markAuthenticated, markUnauthenticated } from "../stores/auth.js";
import { api, ApiError } from "./client.js";

function fakeResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

describe("REST 客户端", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    markUnauthenticated();
    fetchMock = vi.fn(async () => fakeResponse(200, { ok: true }));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("只读请求不带 CSRF 头,写请求带", async () => {
    await api.get("/api/overview");
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      method: "GET",
      headers: { Accept: "application/json" },
    });

    await api.post("/api/auth/login", { password: "x" });
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "XMLHttpRequest",
      },
      body: JSON.stringify({ password: "x" }),
    });
  });

  it("错误体映射为 ApiError", async () => {
    fetchMock.mockResolvedValueOnce(
      fakeResponse(422, { error: { code: "VALIDATION_FAILED", message: "口令为空" } }),
    );
    await expect(api.post("/api/auth/login", {})).rejects.toMatchObject({
      name: "ApiError",
      status: 422,
      code: "VALIDATION_FAILED",
      message: "口令为空",
    });
  });

  it("已登录会话收到 401 时回落未登录", async () => {
    markAuthenticated();
    fetchMock.mockResolvedValueOnce(
      fakeResponse(401, { error: { code: "UNAUTHORIZED", message: "未登录" } }),
    );
    await expect(api.get("/api/overview")).rejects.toBeInstanceOf(ApiError);
    expect(getAuthSnapshot()).toEqual({ status: "unauthenticated", setupRequired: false });
  });

  it("旧代次的迟到 401 不推翻重新登录后的状态", async () => {
    markUnauthenticated();
    markAuthenticated();
    let settle: (value: Response) => void = () => {};
    fetchMock.mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        settle = resolve;
      }),
    );
    const pending = api.get("/api/overview");
    markUnauthenticated();
    markAuthenticated();
    settle(fakeResponse(401, { error: { code: "UNAUTHORIZED", message: "未登录" } }));
    await expect(pending).rejects.toBeInstanceOf(ApiError);
    expect(getAuthSnapshot()).toEqual({ status: "authenticated" });
  });
});
