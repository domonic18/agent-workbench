import { describe, expect, it } from "vitest";
import { createHostedCatalogStore } from "./catalog.js";

describe("宿主原生会话目录状态", () => {
  it("发起 → 拉取 → 回传 → 快照可读;同一 Agent+后端的在途请求复用", () => {
    let clock = 1_000;
    const store = createHostedCatalogStore({ now: () => clock, ttlMs: 100 });
    const first = store.request({ machineId: "m1", agentId: "ag_1", backend: "acp:gemini" });
    expect(first).toMatchObject({ agent_id: "ag_1", backend: "acp:gemini" });
    expect(first.request_id).not.toBe("");
    expect(
      store.request({ machineId: "m1", agentId: "ag_1", backend: "acp:gemini" }).request_id,
    ).toBe(first.request_id);
    expect(store.takePull("m1")).toEqual([first]);
    expect(store.takePull("m2")).toEqual([]);
    expect(store.view("ag_1", "acp:gemini")).toEqual({
      backend: "acp:gemini",
      pending: true,
      entries: [],
      fetchedAt: 0,
      error: "",
    });

    const entries = [
      { session_id: "s1", title: "旧会话", cwd: "/work/a", updated_at: 10 },
    ];
    expect(
      store.settle("m1", { request_id: first.request_id, backend: "acp:gemini", entries }),
    ).toEqual({ ok: true });
    expect(store.view("ag_1", "acp:gemini")).toEqual({
      backend: "acp:gemini",
      pending: false,
      entries,
      fetchedAt: 1_000,
      error: "",
    });
    expect(store.takePull("m1")).toEqual([]);
    // 重复回传幂等成功，不覆盖快照
    clock = 2_000;
    expect(
      store.settle("m1", { request_id: first.request_id, backend: "acp:gemini", entries: [] }),
    ).toEqual({ ok: true });
    expect(store.view("ag_1", "acp:gemini").entries).toEqual(entries);
  });

  it("回传错机器 403、错后端 422,均不结算在途请求", () => {
    const store = createHostedCatalogStore({ now: () => 0 });
    const request = store.request({ machineId: "m1", agentId: "ag_1", backend: "acp:pi" });
    expect(
      store.settle("m2", { request_id: request.request_id, backend: "acp:pi", entries: [] }),
    ).toEqual({ ok: false, code: "FORBIDDEN", message: "列举请求不属于这台机器" });
    expect(
      store.settle("m1", { request_id: request.request_id, backend: "acp:qwen", entries: [] }),
    ).toEqual({ ok: false, code: "MISMATCH", message: "上报的后端与列举请求不一致" });
    expect(store.view("ag_1", "acp:pi").pending).toBe(true);
  });

  it("回传 error 记入快照;超时不回传则视图报超时,重新发起可替换旧请求", () => {
    let clock = 0;
    const store = createHostedCatalogStore({ now: () => clock, ttlMs: 100 });
    const failed = store.request({ machineId: "m1", agentId: "ag_1", backend: "acp:agy" });
    store.settle("m1", {
      request_id: failed.request_id,
      backend: "acp:agy",
      entries: [],
      error: "该后端不支持列出原生会话",
    });
    expect(store.view("ag_1", "acp:agy")).toMatchObject({
      pending: false,
      entries: [],
      error: "该后端不支持列出原生会话",
    });

    const slow = store.request({ machineId: "m1", agentId: "ag_1", backend: "acp:agy" });
    expect(store.takePull("m1")).toEqual([slow]);
    clock = 150;
    expect(store.takePull("m1")).toEqual([]);
    expect(store.view("ag_1", "acp:agy")).toMatchObject({
      pending: false,
      error: "执行机未在时限内响应列举请求",
    });

    const retry = store.request({ machineId: "m1", agentId: "ag_1", backend: "acp:agy" });
    expect(retry.request_id).not.toBe(slow.request_id);
    expect(store.takePull("m1")).toEqual([retry]);
  });

  it("未知 request_id 的回传视为幂等成功;不同后端各自独立快照", () => {
    const store = createHostedCatalogStore({ now: () => 5 });
    expect(
      store.settle("m1", { request_id: "ghost", backend: "acp:pi", entries: [] }),
    ).toEqual({ ok: true });
    const gemini = store.request({ machineId: "m1", agentId: "ag_1", backend: "acp:gemini" });
    const pi = store.request({ machineId: "m1", agentId: "ag_1", backend: "acp:pi" });
    store.settle("m1", {
      request_id: gemini.request_id,
      backend: "acp:gemini",
      entries: [{ session_id: "g1", title: "", cwd: "", updated_at: 0 }],
    });
    expect(store.view("ag_1", "acp:pi").pending).toBe(true);
    expect(store.view("ag_1", "acp:gemini").entries.map((entry) => entry.session_id)).toEqual([
      "g1",
    ]);
    store.settle("m1", { request_id: pi.request_id, backend: "acp:pi", entries: [] });
    expect(store.view("ag_1", "acp:pi").pending).toBe(false);
  });
});
