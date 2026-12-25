import { EventType } from "@ag-ui/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findAgentConversation } from "../../store/repositories/agent-conversation.js";
import { createHostRouteHarness, type HostRouteHarness } from "./aw-node-host.harness.js";

describe("aw-node 宿主形态端点：事件、身份与截断", () => {
  let h: HostRouteHarness;

  beforeEach(async () => {
    h = await createHostRouteHarness();
  });

  afterEach(async () => {
    await h.close();
  });

  it("events：帧落 session_event，重复上报跳重，原帧只挂该帧首个事件", async () => {
    const payload = {
      agent_id: h.fixture.agentId,
      stream_key: h.fixture.streamKey,
      frames: [
        {
          run_id: "run_1",
          reply_ctx: "rc_1",
          seq: 0,
          event: { kind: "text_delta", text: "你" },
          raw: { type: "assistant" },
        },
        {
          run_id: "run_1",
          reply_ctx: "rc_1",
          seq: 1,
          event: { kind: "tool_call_start", call_id: "call_1", name: "Bash" },
        },
        {
          run_id: "run_1",
          reply_ctx: "rc_1",
          seq: 2,
          event: { kind: "turn_outcome", outcome: "success" },
        },
      ],
    };
    const first = await h.app.inject({
      method: "POST",
      url: "/api/aw-node/host/events",
      headers: h.headers(),
      payload,
    });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ ok: true, ingested: 3, ignored: 0 });

    const rows = await h.fixture.db.all<{ type: string; payloadJson: string }>(
      'SELECT type, payload_json AS "payloadJson" FROM session_event WHERE stream_key = ? ORDER BY seq ASC',
      h.fixture.streamKey,
    );
    expect(rows.map((row) => row.type)).toEqual([
      EventType.TEXT_MESSAGE_START,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_END,
      EventType.TOOL_CALL_START,
      EventType.TOOL_CALL_END,
      EventType.RUN_FINISHED,
    ]);
    expect(JSON.parse(rows[0]!.payloadJson)).toMatchObject({ rawEvent: { type: "assistant" } });
    expect(JSON.parse(rows[1]!.payloadJson).rawEvent).toBeUndefined();

    const replay = await h.app.inject({
      method: "POST",
      url: "/api/aw-node/host/events",
      headers: h.headers(),
      payload,
    });
    expect(replay.json()).toEqual({ ok: true, ingested: 0, ignored: 3 });
  });

  it("events：approval_request 落 interrupt 终态；未知会话 404，归属不符 403", async () => {
    const interrupt = await h.app.inject({
      method: "POST",
      url: "/api/aw-node/host/events",
      headers: h.headers(),
      payload: {
        agent_id: h.fixture.agentId,
        stream_key: h.fixture.streamKey,
        frames: [
          {
            run_id: "run_a",
            reply_ctx: "rc_a",
            seq: 0,
            event: { kind: "approval_request", request_id: "req_1", title: "Bash 需要授权" },
          },
        ],
      },
    });
    expect(interrupt.statusCode).toBe(200);
    expect(interrupt.json()).toEqual({ ok: true, ingested: 1, ignored: 0 });
    const finished = await h.fixture.db.get<{ payloadJson: string }>(
      "SELECT payload_json AS \"payloadJson\" FROM session_event WHERE stream_key = ? AND type = 'RUN_FINISHED'",
      h.fixture.streamKey,
    );
    expect(JSON.parse(finished!.payloadJson)).toMatchObject({
      runId: "run_a",
      outcome: {
        type: "interrupt",
        interrupts: [{ id: "run_a:req_1", reason: "permission_request" }],
      },
    });

    const unknownSession = await h.app.inject({
      method: "POST",
      url: "/api/aw-node/host/events",
      headers: h.headers(),
      payload: { agent_id: h.fixture.agentId, stream_key: "console:web-missing:admin", frames: [] },
    });
    expect(unknownSession.statusCode).toBe(404);

    const notOwned = await h.app.inject({
      method: "POST",
      url: "/api/aw-node/host/events",
      headers: h.headers(),
      payload: { agent_id: h.fixture.classicAgentId, stream_key: h.fixture.streamKey, frames: [] },
    });
    expect(notOwned.statusCode).toBe(403);
  });

  it("status：登记后端原生会话 id，空串不改写", async () => {
    const ok = await h.app.inject({
      method: "POST",
      url: "/api/aw-node/host/status",
      headers: h.headers(),
      payload: {
        agent_id: h.fixture.agentId,
        stream_key: h.fixture.streamKey,
        backend_session_id: "sess-native",
        instance_id: "inst-1",
      },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ ok: true });
    expect(await findAgentConversation(h.fixture.db, h.fixture.agentId)).toMatchObject({
      backendSessionId: "sess-native",
    });

    const empty = await h.app.inject({
      method: "POST",
      url: "/api/aw-node/host/status",
      headers: h.headers(),
      payload: {
        agent_id: h.fixture.agentId,
        stream_key: h.fixture.streamKey,
        backend_session_id: "",
        instance_id: "inst-1",
      },
    });
    expect(empty.statusCode).toBe(200);
    expect(await findAgentConversation(h.fixture.db, h.fixture.agentId)).toMatchObject({
      backendSessionId: "sess-native",
    });

    const forbidden = await h.app.inject({
      method: "POST",
      url: "/api/aw-node/host/status",
      headers: h.headers(),
      payload: {
        agent_id: h.fixture.classicAgentId,
        stream_key: h.fixture.streamKey,
        backend_session_id: "x",
        instance_id: "inst-1",
      },
    });
    expect(forbidden.statusCode).toBe(403);
  });

  it("abort：无终态轮次判截断，后续帧忽略且不补 RUN_FINISHED", async () => {
    const open = await h.app.inject({
      method: "POST",
      url: "/api/aw-node/host/events",
      headers: h.headers(),
      payload: {
        agent_id: h.fixture.agentId,
        stream_key: h.fixture.streamKey,
        frames: [
          {
            run_id: "run_x",
            reply_ctx: "rc_x",
            seq: 0,
            event: { kind: "text_delta", text: "半截" },
          },
        ],
      },
    });
    expect(open.json()).toEqual({ ok: true, ingested: 1, ignored: 0 });

    const abort = await h.app.inject({
      method: "POST",
      url: "/api/aw-node/host/abort",
      headers: h.headers(),
      payload: {
        agent_id: h.fixture.agentId,
        stream_key: h.fixture.streamKey,
        run_ids: ["run_x", "run_unknown"],
      },
    });
    expect(abort.statusCode).toBe(200);
    expect(abort.json()).toEqual({ ok: true });

    const late = await h.app.inject({
      method: "POST",
      url: "/api/aw-node/host/events",
      headers: h.headers(),
      payload: {
        agent_id: h.fixture.agentId,
        stream_key: h.fixture.streamKey,
        frames: [
          {
            run_id: "run_x",
            reply_ctx: "rc_x",
            seq: 1,
            event: { kind: "turn_outcome", outcome: "success" },
          },
        ],
      },
    });
    expect(late.json()).toEqual({ ok: true, ingested: 0, ignored: 1 });
    const finished = await h.fixture.db.get<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM session_event WHERE stream_key = ? AND type = 'RUN_FINISHED'",
      h.fixture.streamKey,
    );
    expect(finished!.n).toBe(0);
  });
});
