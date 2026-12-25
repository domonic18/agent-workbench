import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findSessionInjection } from "../../store/repositories/session-injection.js";
import { createHostRouteHarness, type HostRouteHarness } from "./aw-node-host.harness.js";

describe("aw-node 宿主形态端点：拉取与回执", () => {
  let h: HostRouteHarness;

  beforeEach(async () => {
    h = await createHostRouteHarness();
  });

  afterEach(async () => {
    await h.close();
  });

  it("pull：返回本机 hosted Agent 与待执行项，并保活", async () => {
    const message = await h.queue();
    const decision = await h.queue({
      runId: "run_2",
      content: "",
      kind: "decision",
      replyCtx: "rc_2",
      interruptId: "run_2:req_1",
      decision: "allow",
      now: 20,
    });
    const response = await h.app.inject({
      method: "POST",
      url: "/api/aw-node/host/pull",
      headers: h.headers(),
      payload: {},
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      agents: [
        {
          agent_id: h.fixture.agentId,
          project: "ph",
          backend: "claude",
          sessions: [{ stream_key: h.fixture.streamKey, backend_session_id: "sess-0" }],
        },
      ],
      items: [
        {
          id: message.id,
          agent_id: h.fixture.agentId,
          stream_key: h.fixture.streamKey,
          run_id: "run_1",
          reply_ctx: "rc_1",
          kind: "message",
          content: "你好",
          interrupt_id: "",
          decision: "",
        },
        {
          id: decision.id,
          agent_id: h.fixture.agentId,
          stream_key: h.fixture.streamKey,
          run_id: "run_2",
          reply_ctx: "rc_2",
          kind: "decision",
          content: "",
          interrupt_id: "run_2:req_1",
          decision: "allow",
        },
      ],
    });
    const machine = await h.fixture.db.get<{ lastSeenAt: number }>(
      'SELECT last_seen_at AS "lastSeenAt" FROM machine WHERE id = \'m1\'',
    );
    expect(machine!.lastSeenAt).toBeGreaterThan(0);
  });

  it("ack：回执 sent 幂等；未知 id 404，归属不符 403，字段缺失 422", async () => {
    const item = await h.queue();
    const first = await h.app.inject({
      method: "POST",
      url: "/api/aw-node/host/ack",
      headers: h.headers(),
      payload: { id: item.id, ok: true },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ ok: true });
    expect(await findSessionInjection(h.fixture.db, item.id)).toMatchObject({ status: "sent" });

    const late = await h.app.inject({
      method: "POST",
      url: "/api/aw-node/host/ack",
      headers: h.headers(),
      payload: { id: item.id, ok: false, error: "迟到失败" },
    });
    expect(late.statusCode).toBe(200);
    expect(await findSessionInjection(h.fixture.db, item.id)).toMatchObject({
      status: "sent",
      error: "",
    });

    const missing = await h.app.inject({
      method: "POST",
      url: "/api/aw-node/host/ack",
      headers: h.headers(),
      payload: { id: 999_999, ok: true },
    });
    expect(missing.statusCode).toBe(404);

    const foreign = await h.queue({ agentId: h.fixture.classicAgentId, runId: "run_c" });
    const forbidden = await h.app.inject({
      method: "POST",
      url: "/api/aw-node/host/ack",
      headers: h.headers(),
      payload: { id: foreign.id, ok: true },
    });
    expect(forbidden.statusCode).toBe(403);

    const invalid = await h.app.inject({
      method: "POST",
      url: "/api/aw-node/host/ack",
      headers: h.headers(),
      payload: { id: item.id },
    });
    expect(invalid.statusCode).toBe(422);
  });

  it("机器鉴权：凭据错误返回 401", async () => {
    const response = await h.app.inject({
      method: "POST",
      url: "/api/aw-node/host/pull",
      headers: h.headers("wrong-secret"),
      payload: {},
    });
    expect(response.statusCode).toBe(401);
  });
});
