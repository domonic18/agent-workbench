import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionDecision } from "../../shared/constants.js";
import { SessionBus } from "../bus/service.js";
import type { CwipEvent } from "../cwip/events.js";
import { openDatabase, type Db } from "../../store/database.js";
import { upsertAgentConversation } from "../../store/repositories/agent-conversation.js";
import { listPendingSessionInjections } from "../../store/repositories/session-injection.js";
import { upsertSessionConversation } from "../../store/repositories/session-conversation.js";
import type { SessionInputMirror, SessionUpstream } from "./contracts.js";
import { createSessionInputService } from "./service.js";

interface InjectedMessage {
  agentId: string;
  sessionKey: string;
  content: string;
  replyCtx?: string | undefined;
  msgId?: string | undefined;
}

interface CardAction {
  agentId: string;
  sessionKey: string;
  action: string;
  replyCtx?: string | undefined;
}

class FakeUpstream implements SessionUpstream {
  connected = true;
  acceptInject = true;
  acceptAction = true;
  injected: InjectedMessage[] = [];
  actions: CardAction[] = [];

  isConnected(): boolean {
    return this.connected;
  }

  injectMessage(input: InjectedMessage): boolean {
    if (!this.acceptInject) {
      return false;
    }
    this.injected.push(input);
    return true;
  }

  sendCardAction(input: CardAction): boolean {
    if (!this.acceptAction) {
      return false;
    }
    this.actions.push(input);
    return true;
  }
}

const STREAM_KEY = "console:oc_chat:ou_user";

function permissionEvent(replyCtx: string): CwipEvent {
  return {
    kind: "buttons",
    agentId: "agt_a",
    sessionKey: STREAM_KEY,
    replyCtx,
    content: "要执行 rm -rf 吗？",
    rows: [[{ Text: "允许", Data: "perm:allow" }]],
    request: {
      id: "perm_1",
      message: "要执行 rm -rf 吗？",
      actions: { allow: "perm:allow", deny: "perm:deny" },
    },
    raw: {
      type: "buttons",
      session_key: STREAM_KEY,
      reply_ctx: replyCtx,
      content: "要执行 rm -rf 吗？",
      buttons: [[{ Text: "允许", Data: "perm:allow" }]],
    },
  };
}

describe("会话输入路径", () => {
  let db: Db;
  let bus: SessionBus;
  let upstream: FakeUpstream;
  let service: ReturnType<typeof createSessionInputService>;

  beforeEach(async () => {
    db = await openDatabase();
    await db.run(
      `INSERT INTO agent (id, machine_id, runtime, project, display_name, secret_hash, status, allowed_targets_json, created_at, updated_at, bootstrap_status)
       VALUES ('agt_a', NULL, 'claude_code', 'proj', '机器人A', 'hash', 'active', '[]', 0, 0, 'registered')`,
    );
    await upsertSessionConversation(db, {
      streamKey: STREAM_KEY,
      agentId: "agt_a",
      platform: "console",
      scope: "oc_chat",
      userId: "ou_user",
      chatId: "oc_chat",
      origin: "feishu",
      now: 1,
    });
    bus = new SessionBus({ db });
    upstream = new FakeUpstream();
    service = createSessionInputService({ db, bus, upstream, now: () => 100 });
  });

  afterEach(async () => {
    await db.close();
  });

  async function enableManaged(): Promise<void> {
    await upsertAgentConversation(db, {
      agentId: "agt_a",
      mode: "managed",
      ccProject: "proj",
      ccPlatformName: "console",
      enabledAt: 1,
    });
  }

  it("经典形态的 Agent 不能从控制台发消息", async () => {
    const result = await service.submitMessage({
      streamKey: STREAM_KEY,
      content: "在吗",
      origin: "web",
    });
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.code).toBe("NOT_MANAGED");
    expect(upstream.injected).toHaveLength(0);
  });

  it("Agent 未连入会话网关时拒发", async () => {
    await enableManaged();
    upstream.connected = false;
    const result = await service.submitMessage({
      streamKey: STREAM_KEY,
      content: "在吗",
      origin: "web",
    });
    expect(result.ok === false && result.code).toBe("AGENT_OFFLINE");
  });

  it("空消息直接拒,不入库不注入", async () => {
    await enableManaged();
    const result = await service.submitMessage({
      streamKey: STREAM_KEY,
      content: "   ",
      origin: "web",
    });
    expect(result.ok === false && result.code).toBe("EMPTY_CONTENT");
    expect(upstream.injected).toHaveLength(0);
  });

  it("注入上游并落一条 RUN_STARTED,输入回显在事件流里", async () => {
    await enableManaged();
    const result = await service.submitMessage({
      streamKey: STREAM_KEY,
      content: "在吗",
      origin: "web",
      actor: "admin",
    });
    expect(result.ok).toBe(true);
    expect(upstream.injected).toHaveLength(1);
    const injected = upstream.injected[0]!;
    expect(injected.content).toBe("在吗");
    expect(injected.sessionKey).toBe(STREAM_KEY);
    expect(injected.replyCtx).toBe(result.ok === true ? result.replyCtx : "");
    expect(injected.msgId).toBe(result.ok === true ? result.runId : "");

    const rows = await bus.replay(STREAM_KEY);
    const started = rows.find((row) => row.type === "RUN_STARTED");
    expect(started).toBeDefined();
    const payload = started!.payload as {
      input?: { messages?: unknown[] };
      metadata?: { aw?: { origin?: string; actor?: string } };
    };
    expect(payload.input?.messages).toHaveLength(1);
    // 输入审计：发起面与发起人落在 metadata.aw
    expect(payload.metadata?.aw?.origin).toBe("web");
    expect(payload.metadata?.aw?.actor).toBe("admin");
  });

  it("上游不收注入时该轮判截断,不补终态", async () => {
    await enableManaged();
    upstream.acceptInject = false;
    const result = await service.submitMessage({
      streamKey: STREAM_KEY,
      content: "在吗",
      origin: "web",
    });
    expect(result.ok === false && result.code).toBe("UPSTREAM_REJECTED");
    const rows = await bus.replay(STREAM_KEY);
    expect(rows.some((row) => row.type === "RUN_FINISHED")).toBe(false);
  });

  it("有未决待批时不能直接发消息(须先处置)", async () => {
    await enableManaged();
    await bus.ingest(permissionEvent("rc_1"));
    const result = await service.submitMessage({
      streamKey: STREAM_KEY,
      content: "在吗",
      origin: "web",
    });
    expect(result.ok === false && result.code).toBe("PENDING_INTERRUPT");
    expect(result.ok === false && result.missing).toHaveLength(1);
  });

  it("处置待批:回注 perm 动作,并开新一轮带 resume", async () => {
    await enableManaged();
    await bus.ingest(permissionEvent("rc_1"));
    const pending = await bus.pendingInterrupts(STREAM_KEY);
    expect(pending).toHaveLength(1);
    const interruptId = pending[0]!.id;

    const result = await service.submitDecision({
      streamKey: STREAM_KEY,
      interruptId,
      decision: "allow",
      origin: "web",
    });
    expect(result.ok).toBe(true);
    expect(upstream.actions).toHaveLength(1);
    expect(upstream.actions[0]!.action).toBe("perm:allow");
    // 答复沿用原轮的 reply_ctx：上游按它把答复送回同一轮
    expect(upstream.actions[0]!.replyCtx).toBe("rc_1");

    const rows = await bus.replay(STREAM_KEY);
    const resumes = rows
      .filter((row) => row.type === "RUN_STARTED")
      .map((row) => (row.payload as { input?: { resume?: unknown[] } }).input?.resume);
    expect(resumes[1]).toEqual([
      { interruptId, status: "resolved", payload: { decision: "allow" } },
    ]);
  });

  it("重复处置幂等:不再回注上游", async () => {
    await enableManaged();
    await bus.ingest(permissionEvent("rc_1"));
    const interruptId = (await bus.pendingInterrupts(STREAM_KEY))[0]!.id;
    await service.submitDecision({
      streamKey: STREAM_KEY,
      interruptId,
      decision: "allow",
      origin: "web",
    });
    const again = await service.submitDecision({
      streamKey: STREAM_KEY,
      interruptId,
      decision: "allow",
      origin: "web",
    });
    expect(again.ok).toBe(true);
    expect(again.ok === true && again.alreadyHandled).toBe(true);
    expect(upstream.actions).toHaveLength(1);
  });

  it("处置取值映射到上游 perm 动作", async () => {
    await enableManaged();
    const decisions: Array<[SessionDecision, string]> = [
      ["allow", "perm:allow"],
      ["deny", "perm:deny"],
      ["allow_all", "perm:allow_all"],
      ["cancel", "perm:deny"],
    ];
    let round = 0;
    for (const [decision, action] of decisions) {
      round += 1;
      await bus.ingest(permissionEvent(`rc_${round}`));
      const pending = await bus.pendingInterrupts(STREAM_KEY);
      const interruptId = pending[pending.length - 1]!.id;
      await service.submitDecision({
        streamKey: STREAM_KEY,
        interruptId,
        decision,
        origin: "web",
      });
      expect(upstream.actions.at(-1)?.action).toBe(action);
    }
  });
});

class FakeMirror implements SessionInputMirror {
  begun: Array<{ streamKey: string; runId: string }> = [];

  beginInjectedTurn(streamKey: string, runId: string): void {
    this.begun.push({ streamKey, runId });
  }
}

const MIRROR_STREAM = "feishu:oc_9:ou_9";

describe("会话输入路径（镜像形态）", () => {
  let db: Db;
  let bus: SessionBus;
  let upstream: FakeUpstream;
  let mirror: FakeMirror;
  let service: ReturnType<typeof createSessionInputService>;

  beforeEach(async () => {
    db = await openDatabase();
    // 镜像形态看机器心跳:Agent 挂在机器 m1 上,心跳新鲜
    await db.run(
      `INSERT INTO machine (id, hostname, os, collector_version, collector_secret_hash, status, created_at, last_seen_at)
       VALUES ('m1', 'h', 'darwin', '1', 'h', 'active', 0, 100)`,
    );
    await db.run(
      `INSERT INTO agent (id, machine_id, runtime, project, display_name, secret_hash, status, allowed_targets_json, created_at, updated_at, bootstrap_status)
       VALUES ('agt_m', 'm1', 'claude_code', 'invest', '镜像Agent', 'hash', 'active', '[]', 0, 0, 'registered')`,
    );
    await upsertAgentConversation(db, {
      agentId: "agt_m",
      mode: "classic",
      ccProject: "invest",
      ccPlatformName: "feishu",
      mirrorEnabled: true,
      enabledAt: 1,
    });
    await upsertSessionConversation(db, {
      streamKey: MIRROR_STREAM,
      agentId: "agt_m",
      platform: "feishu",
      scope: "oc_9",
      userId: "ou_9",
      chatId: "oc_9",
      origin: "feishu",
      ccProject: "invest",
      now: 1,
    });
    bus = new SessionBus({ db });
    upstream = new FakeUpstream();
    mirror = new FakeMirror();
    service = createSessionInputService({ db, bus, upstream, mirror, now: () => 100 });
  });

  afterEach(async () => {
    await db.close();
  });

  it("镜像形态发消息:开轮 + 登记注入轮 + 落注入队列,不走 CWIP", async () => {
    const result = await service.submitMessage({
      streamKey: MIRROR_STREAM,
      content: "控制台问一句",
      origin: "web",
    });
    expect(result.ok).toBe(true);
    // 注入轮登记用真实轮次 id,且在开轮之后
    expect(mirror.begun).toEqual([
      { streamKey: MIRROR_STREAM, runId: result.ok === true ? result.runId : "" },
    ]);
    const pending = await listPendingSessionInjections(db, { projects: ["invest"] });
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      streamKey: MIRROR_STREAM,
      agentId: "agt_m",
      runId: result.ok === true ? result.runId : "",
      content: "控制台问一句",
      ccProject: "invest",
      ccSessionKey: MIRROR_STREAM,
      status: "pending",
    });
    // 控制台不直连 CWIP 网关
    expect(upstream.injected).toHaveLength(0);
    const rows = await bus.replay(MIRROR_STREAM);
    expect(rows.some((row) => row.type === "RUN_STARTED")).toBe(true);
  });

  it("机器心跳过期按离线拒发,轮次不开", async () => {
    await db.run("UPDATE machine SET last_seen_at = ? WHERE id = 'm1'", 100 - 6 * 60 * 1000);
    const result = await service.submitMessage({
      streamKey: MIRROR_STREAM,
      content: "在吗",
      origin: "web",
    });
    expect(result.ok === false && result.code).toBe("AGENT_OFFLINE");
    expect(mirror.begun).toHaveLength(0);
    expect(await listPendingSessionInjections(db, { projects: ["invest"] })).toEqual([]);
    expect(await bus.replay(MIRROR_STREAM)).toEqual([]);
  });

  it("镜像形态控制台不新建会话", async () => {
    const result = await service.createWebSession("agt_m");
    expect(result.ok === false && result.code).toBe("NOT_MANAGED");
  });

  it("镜像会话没有待批:处置直接返回已处理", async () => {
    const result = await service.submitDecision({
      streamKey: MIRROR_STREAM,
      interruptId: "perm_x",
      decision: "allow",
      origin: "web",
    });
    expect(result.ok).toBe(true);
    expect(result.ok === true && result.alreadyHandled).toBe(true);
    expect(upstream.actions).toHaveLength(0);
  });

  it("镜像链路未装配:开轮后按截断收口,不补终态", async () => {
    const bare = createSessionInputService({ db, bus, upstream, now: () => 100 });
    const result = await bare.submitMessage({
      streamKey: MIRROR_STREAM,
      content: "在吗",
      origin: "web",
    });
    expect(result.ok === false && result.code).toBe("UPSTREAM_REJECTED");
    expect(mirror.begun).toHaveLength(0);
    const rows = await bus.replay(MIRROR_STREAM);
    expect(rows.some((row) => row.type === "RUN_FINISHED")).toBe(false);
    const started = rows.find((row) => row.type === "RUN_STARTED");
    const runId = (started!.payload as { input?: { runId?: string } }).input?.runId;
    expect(await bare.agentConnected("agt_m")).toBe(true);
    expect(bus.runStatus(MIRROR_STREAM, runId!)).toBe("truncated");
  });
});
