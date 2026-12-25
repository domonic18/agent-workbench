import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventType } from "@ag-ui/core";
import { openDatabase, type Db } from "../../store/database.js";
import { upsertAgentConversation } from "../../store/repositories/agent-conversation.js";
import { listPendingHostedInjections } from "../../store/repositories/session-injection.js";
import {
  findSessionConversation,
  upsertSessionConversation,
} from "../../store/repositories/session-conversation.js";
import { SessionBus } from "../bus/service.js";
import { createHostedUpstream } from "../hosted/upstream.js";
import type { SessionInputHosted, SessionUpstream } from "./contracts.js";
import { createSessionInputService } from "./service.js";

const AGENT = "agt_h";
const STREAM_KEY = "console:web-agt_h:admin";

class FakeUpstream implements SessionUpstream {
  injected: unknown[] = [];
  actions: unknown[] = [];

  isConnected(): boolean {
    return true;
  }

  injectMessage(input: Parameters<SessionUpstream["injectMessage"]>[0]): boolean {
    this.injected.push(input);
    return true;
  }

  sendCardAction(input: Parameters<SessionUpstream["sendCardAction"]>[0]): boolean {
    this.actions.push(input);
    return true;
  }
}

class FakeHosted implements SessionInputHosted {
  accept = true;
  messages: Array<Parameters<SessionInputHosted["enqueueMessage"]>[0]> = [];
  decisions: Array<Parameters<SessionInputHosted["enqueueDecision"]>[0]> = [];

  async enqueueMessage(input: Parameters<SessionInputHosted["enqueueMessage"]>[0]): Promise<boolean> {
    if (!this.accept) {
      return false;
    }
    this.messages.push(input);
    return true;
  }

  async enqueueDecision(input: Parameters<SessionInputHosted["enqueueDecision"]>[0]): Promise<boolean> {
    if (!this.accept) {
      return false;
    }
    this.decisions.push(input);
    return true;
  }
}

describe("会话输入路径（宿主形态）", () => {
  let db: Db;
  let bus: SessionBus;
  let upstream: FakeUpstream;
  let hosted: FakeHosted;
  let service: ReturnType<typeof createSessionInputService>;

  beforeEach(async () => {
    db = await openDatabase();
    await db.run(
      `INSERT INTO machine (id, hostname, os, collector_version, collector_secret_hash, status, created_at, last_seen_at)
       VALUES ('m1', 'h', 'darwin', '1', 'h', 'active', 0, 100)`,
    );
    await db.run(
      `INSERT INTO agent (id, machine_id, runtime, project, display_name, secret_hash, status, allowed_targets_json, created_at, updated_at, bootstrap_status)
       VALUES ('agt_h', 'm1', 'claude_code', 'proj', '宿主Agent', 'hash', 'active', '[]', 0, 0, 'registered')`,
    );
    await upsertAgentConversation(db, {
      agentId: AGENT,
      mode: "hosted",
      ccProject: "proj",
      ccPlatformName: "console",
      backend: "claude",
      enabledAt: 1,
    });
    await upsertSessionConversation(db, {
      streamKey: STREAM_KEY,
      agentId: AGENT,
      platform: "console",
      scope: "web-agt_h",
      userId: "admin",
      chatId: null,
      origin: "web",
      now: 1,
    });
    bus = new SessionBus({ db });
    upstream = new FakeUpstream();
    hosted = new FakeHosted();
    service = createSessionInputService({ db, bus, upstream, hosted, now: () => 100 });
  });

  afterEach(async () => {
    await db.close();
  });

  async function pendingInterrupt(): Promise<string> {
    await bus.ingestHosted({
      agentId: AGENT,
      streamKey: STREAM_KEY,
      frames: [
        {
          run_id: "run_prev",
          reply_ctx: "rc_prev",
          seq: 0,
          event: { kind: "approval_request", request_id: "req_1", title: "Bash 需要授权" },
        },
      ],
    });
    const pending = await bus.pendingInterrupts(STREAM_KEY);
    return pending[0]!.id;
  }

  it("发消息：开轮并落宿主注入队列（kind=message 带 reply_ctx）", async () => {
    const real = createSessionInputService({
      db,
      bus,
      upstream,
      hosted: createHostedUpstream({ db, now: () => 100 }),
      now: () => 100,
    });
    const result = await real.submitMessage({
      streamKey: STREAM_KEY,
      content: "你好",
      origin: "web",
      actor: "admin",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const queued = await listPendingHostedInjections(db, { agentIds: [AGENT] });
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
      streamKey: STREAM_KEY,
      agentId: AGENT,
      runId: result.runId,
      content: "你好",
      ccProject: "proj",
      ccSessionKey: STREAM_KEY,
      kind: "message",
      replyCtx: result.replyCtx,
      interruptId: "",
      decision: "",
      status: "pending",
    });
    expect(upstream.injected).toHaveLength(0);
    const rows = await bus.replay(STREAM_KEY);
    expect(rows.map((row) => row.type)).toEqual([EventType.RUN_STARTED]);
    expect(rows[0]!.payload).toMatchObject({
      runId: result.runId,
      metadata: { aw: { origin: "web", actor: "admin", replyCtx: result.replyCtx } },
    });
  });

  it("处置待批：落 kind=decision 带 interrupt_id 与 decision，并开 resume 轮", async () => {
    const real = createSessionInputService({
      db,
      bus,
      upstream,
      hosted: createHostedUpstream({ db, now: () => 100 }),
      now: () => 100,
    });
    const interruptId = await pendingInterrupt();
    const result = await real.submitDecision({
      streamKey: STREAM_KEY,
      interruptId,
      decision: "allow",
      origin: "web",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.alreadyHandled).toBeUndefined();
    if (result.alreadyHandled) {
      return;
    }

    const queued = await listPendingHostedInjections(db, { agentIds: [AGENT] });
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
      streamKey: STREAM_KEY,
      agentId: AGENT,
      runId: result.runId,
      content: "",
      kind: "decision",
      replyCtx: "rc_prev",
      interruptId,
      decision: "allow",
    });

    const runStarted = (await bus.replay(STREAM_KEY))
      .filter((row) => row.type === EventType.RUN_STARTED)
      .at(-1)!;
    expect(runStarted.payload).toMatchObject({
      runId: result.runId,
      input: {
        resume: [
          { interruptId, status: "resolved", payload: { decision: "allow" } },
        ],
      },
      metadata: { aw: { replyCtx: "rc_prev" } },
    });
    expect(await bus.pendingInterrupts(STREAM_KEY)).toEqual([]);
  });

  it("重复处置幂等：不再入队", async () => {
    const interruptId = await pendingInterrupt();
    const first = await service.submitDecision({
      streamKey: STREAM_KEY,
      interruptId,
      decision: "deny",
      origin: "web",
    });
    expect(first.ok).toBe(true);
    const again = await service.submitDecision({
      streamKey: STREAM_KEY,
      interruptId,
      decision: "deny",
      origin: "web",
    });
    expect(again).toEqual({ ok: true, alreadyHandled: true, streamKey: STREAM_KEY });
    expect(hosted.decisions).toHaveLength(1);
    expect(hosted.decisions[0]).toMatchObject({
      streamKey: STREAM_KEY,
      agentId: AGENT,
      interruptId,
      decision: "deny",
      ccProject: "proj",
    });
  });

  it("机器心跳过期按离线拒发：不开轮不入队", async () => {
    expect(await service.agentConnected(AGENT)).toBe(true);
    await db.run("UPDATE machine SET last_seen_at = ? WHERE id = 'm1'", 100 - 6 * 60 * 1000);
    expect(await service.agentConnected(AGENT)).toBe(false);

    const message = await service.submitMessage({
      streamKey: STREAM_KEY,
      content: "在吗",
      origin: "web",
    });
    expect(message.ok === false && message.code).toBe("AGENT_OFFLINE");
    expect(hosted.messages).toHaveLength(0);
    expect(await bus.replay(STREAM_KEY)).toEqual([]);
  });

  it("机器心跳过期：待批处置同样按离线拒发", async () => {
    const interruptId = await pendingInterrupt();
    await db.run("UPDATE machine SET last_seen_at = ? WHERE id = 'm1'", 100 - 6 * 60 * 1000);
    const result = await service.submitDecision({
      streamKey: STREAM_KEY,
      interruptId,
      decision: "allow",
      origin: "web",
    });
    expect(result.ok === false && result.code).toBe("AGENT_OFFLINE");
    expect(hosted.decisions).toHaveLength(0);
    expect((await bus.pendingInterrupts(STREAM_KEY)).map((item) => item.id)).toEqual([interruptId]);
  });

  it("宿主链路未装配：消息与处置都按截断收口，不补终态", async () => {
    const bare = createSessionInputService({ db, bus, upstream, now: () => 100 });
    const message = await bare.submitMessage({
      streamKey: STREAM_KEY,
      content: "在吗",
      origin: "web",
    });
    expect(message.ok === false && message.code).toBe("UPSTREAM_REJECTED");
    const started = (await bus.replay(STREAM_KEY)).find(
      (row) => row.type === EventType.RUN_STARTED,
    )!;
    const messageRunId = (started.payload as { runId: string }).runId;
    expect(bus.runStatus(STREAM_KEY, messageRunId)).toBe("truncated");

    const interruptId = await pendingInterrupt();
    const decision = await bare.submitDecision({
      streamKey: STREAM_KEY,
      interruptId,
      decision: "allow",
      origin: "web",
    });
    expect(decision.ok === false && decision.code).toBe("UPSTREAM_REJECTED");
    const rows = await bus.replay(STREAM_KEY);
    // 只有待批宣判那条 RUN_FINISHED(interrupt)，消息轮与处置轮都不补终态
    const finished = rows.filter((row) => row.type === EventType.RUN_FINISHED);
    expect(finished.map((row) => row.payload.runId)).toEqual(["run_prev"]);
    const decisionStarted = rows
      .filter((row) => row.type === EventType.RUN_STARTED)
      .at(-1)!;
    const decisionRunId = (decisionStarted.payload as { runId: string }).runId;
    expect(bus.runStatus(STREAM_KEY, decisionRunId)).toBe("truncated");
  });

  it("宿主队列拒收：返回 UPSTREAM_REJECTED 并截断该轮", async () => {
    hosted.accept = false;
    const message = await service.submitMessage({
      streamKey: STREAM_KEY,
      content: "在吗",
      origin: "web",
    });
    expect(message.ok === false && message.code).toBe("UPSTREAM_REJECTED");
    const rows = await bus.replay(STREAM_KEY);
    expect(rows.some((row) => row.type === EventType.RUN_FINISHED)).toBe(false);
    const runId = (rows[0]!.payload as { runId: string }).runId;
    expect(bus.runStatus(STREAM_KEY, runId)).toBe("truncated");
    expect(hosted.messages).toHaveLength(0);
  });

  it("宿主形态可在控制台新建会话，流键第一段取平台实例名", async () => {
    const result = await service.createWebSession(AGENT);
    expect(result).toEqual({ ok: true, streamKey: STREAM_KEY });
    expect(await findSessionConversation(db, STREAM_KEY)).toMatchObject({
      agentId: AGENT,
      platform: "console",
      updatedAt: 100,
    });
  });
});
