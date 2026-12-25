/**
 * 原生会话目录与交接的 HTTP 面：列举请求随 host/pull 下发、aw-node 回传结算、
 * 控制台按原生会话 id 交接（作废在途注入、截断开着的轮次）。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createIdentityService } from "../../domain/identity/service.js";
import { findSessionInjection } from "../../store/repositories/session-injection.js";
import { createHostRouteHarness, type HostRouteHarness } from "./aw-node-host.harness.js";

describe("宿主原生会话目录与交接", () => {
  let h: HostRouteHarness;

  beforeEach(async () => {
    h = await createHostRouteHarness();
  });

  afterEach(async () => {
    await h.close();
  });

  const nativeUrl = (agentId = h.fixture.agentId): string =>
    `/api/agents/${agentId}/native-sessions`;

  const read = (agentId?: string) =>
    h.app.inject({ method: "GET", url: nativeUrl(agentId), headers: { cookie: h.cookie } });

  const refresh = (key: string) =>
    h.app.inject({
      method: "POST",
      url: `${nativeUrl()}/refresh`,
      headers: h.writeHeaders(key),
      payload: {},
    });

  const pull = () =>
    h.app.inject({
      method: "POST",
      url: "/api/aw-node/host/pull",
      headers: h.headers(),
      payload: {},
    });

  const report = (payload: Record<string, unknown>, headers = h.headers()) =>
    h.app.inject({
      method: "POST",
      url: "/api/aw-node/host/catalog",
      headers,
      payload,
    });

  const switchSession = (key: string, backendSessionId: string) =>
    h.app.inject({
      method: "PUT",
      url: `/api/agents/${h.fixture.agentId}/conversation`,
      headers: h.writeHeaders(key),
      payload: { backendSessionId },
    });

  it("只对宿主形态且已绑机器的 Agent 开放：未登录 401、未知 404、经典形态与未绑机器 409", async () => {
    const anonymous = await h.app.inject({ method: "GET", url: nativeUrl() });
    expect(anonymous.statusCode).toBe(401);

    const unknown = await read("agt_none");
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().error.code).toBe("NOT_FOUND");

    const classic = await read(h.fixture.classicAgentId);
    expect(classic.statusCode).toBe(409);
    expect(classic.json().error.code).toBe("CONFLICT");

    await h.fixture.db.run("UPDATE agent SET machine_id = NULL WHERE id = ?", h.fixture.agentId);
    const unbound = await read();
    expect(unbound.statusCode).toBe(409);
    expect(unbound.json().error.message).toBe("该 Agent 未绑定执行机");
  });

  it("刷新登记请求 → 随 pull 下发（重复刷新复用）→ 回传结算 → 读快照", async () => {
    const refreshed = await refresh("c1");
    expect(refreshed.statusCode).toBe(200);
    expect(refreshed.json().nativeSessions).toEqual({
      backend: "claude",
      pending: true,
      entries: [],
      fetchedAt: 0,
      error: "",
    });

    const first = await pull();
    const requests = first.json().catalog_requests as Array<Record<string, string>>;
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ agent_id: h.fixture.agentId, backend: "claude" });

    // 在途期间重复刷新复用同一请求，不重复下发
    await refresh("c2");
    const second = await pull();
    expect(second.json().catalog_requests).toEqual(requests);

    const settled = await report({
      request_id: requests[0]!.request_id,
      backend: "claude",
      entries: [{ session_id: "s1", title: "旧会话", cwd: "/work/ph", updated_at: 12 }],
    });
    expect(settled.statusCode).toBe(200);
    expect(settled.json()).toEqual({ ok: true });

    const view = await read();
    expect(view.statusCode).toBe(200);
    const snapshot = view.json().nativeSessions as Record<string, unknown>;
    expect(snapshot).toMatchObject({
      backend: "claude",
      pending: false,
      entries: [{ session_id: "s1", title: "旧会话", cwd: "/work/ph", updated_at: 12 }],
      error: "",
    });
    expect(snapshot.fetchedAt as number).toBeGreaterThan(0);

    // 结算后不再下发
    const after = await pull();
    expect(after.json().catalog_requests).toBeUndefined();
  });

  it("回传校验：换机器 403、换后端 422、失败原因落快照、重复回传幂等", async () => {
    await refresh("c3");
    const requests = (await pull()).json().catalog_requests as Array<Record<string, string>>;
    const requestId = requests[0]!.request_id;

    const identity = createIdentityService({ db: h.fixture.db, newSecret: () => "secret-m2" });
    const other = await identity.registerMachine({
      id: "m2",
      hostname: "h2",
      os: "linux",
      collectorVersion: "1",
    });
    const foreign = await report(
      { request_id: requestId, backend: "claude", entries: [] },
      { authorization: `Bearer m2.${other.secret}`, "content-type": "application/json" },
    );
    expect(foreign.statusCode).toBe(403);
    expect(foreign.json().error.code).toBe("FORBIDDEN");

    const mismatched = await report({ request_id: requestId, backend: "codex", entries: [] });
    expect(mismatched.statusCode).toBe(422);
    expect(mismatched.json().error.code).toBe("MISMATCH");

    // 两次被拒都不结算，请求仍在途
    expect((await read()).json().nativeSessions.pending).toBe(true);

    const failed = await report({
      request_id: requestId,
      backend: "claude",
      entries: [],
      error: "该后端不支持列出原生会话",
    });
    expect(failed.statusCode).toBe(200);
    expect((await read()).json().nativeSessions).toMatchObject({
      pending: false,
      entries: [],
      error: "该后端不支持列出原生会话",
    });

    // 同一 request_id 重复回传幂等，不改写已有快照
    const repeat = await report({
      request_id: requestId,
      backend: "claude",
      entries: [{ session_id: "s9", title: "迟到的重复上报", cwd: "/work/ph", updated_at: 1 }],
    });
    expect(repeat.statusCode).toBe(200);
    expect((await read()).json().nativeSessions.entries).toEqual([]);
  });

  it("交接：改原生会话 id 作废在途注入并截断开着的轮次；未变化不清理；空串清空", async () => {
    const opened = await h.app.inject({
      method: "POST",
      url: "/api/aw-node/host/events",
      headers: h.headers(),
      payload: {
        agent_id: h.fixture.agentId,
        stream_key: h.fixture.streamKey,
        frames: [
          {
            run_id: "run_1",
            reply_ctx: "rc_1",
            seq: 0,
            event: { kind: "text_delta", text: "在途" },
          },
        ],
      },
    });
    expect(opened.json()).toEqual({ ok: true, ingested: 1, ignored: 0 });

    const pending = await h.queue();
    const switched = await switchSession("h1", "sess-new");
    expect(switched.statusCode).toBe(200);
    expect(switched.json().conversation).toMatchObject({
      mode: "hosted",
      backend: "claude",
      backendSessionId: "sess-new",
    });
    expect(await findSessionInjection(h.fixture.db, pending.id)).toMatchObject({
      status: "failed",
      error: "原生会话已切换，在途注入作废",
    });

    // 下一轮 pull 把新 id 交给 aw-node；旧轮的帧被忽略
    const agents = (await pull()).json().agents as Array<{
      sessions: Array<{ backend_session_id: string }>;
    }>;
    expect(agents[0]!.sessions[0]!.backend_session_id).toBe("sess-new");
    const late = await h.app.inject({
      method: "POST",
      url: "/api/aw-node/host/events",
      headers: h.headers(),
      payload: {
        agent_id: h.fixture.agentId,
        stream_key: h.fixture.streamKey,
        frames: [
          { run_id: "run_1", reply_ctx: "rc_1", seq: 1, event: { kind: "text_delta", text: "迟到" } },
        ],
      },
    });
    expect(late.json()).toEqual({ ok: true, ingested: 0, ignored: 1 });

    // 同一个 id 再写一次不算切换：在途注入保留
    const kept = await h.queue({ runId: "run_2", replyCtx: "rc_2", now: 30 });
    const same = await switchSession("h2", "sess-new");
    expect(same.statusCode).toBe(200);
    expect(await findSessionInjection(h.fixture.db, kept.id)).toMatchObject({ status: "pending" });

    // 空串清空绑定，同样算切换
    const cleared = await switchSession("h3", "");
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().conversation.backendSessionId).toBe("");
    expect(await findSessionInjection(h.fixture.db, kept.id)).toMatchObject({
      status: "failed",
      error: "原生会话已切换，在途注入作废",
    });
  });
});
