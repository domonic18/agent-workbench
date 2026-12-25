import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionBus } from "../bus/service.js";
import type { CwipEvent } from "../cwip/events.js";
import { openDatabase, type Db } from "../../store/database.js";
import { upsertAgentConversation } from "../../store/repositories/agent-conversation.js";
import { upsertSessionConversation } from "../../store/repositories/session-conversation.js";
import { createFeishuFanout } from "./feishu.js";

const STREAM_KEY = "console:oc_chat:ou_user";

function replyEvent(content: string): CwipEvent {
  return {
    kind: "reply",
    agentId: "agt_a",
    sessionKey: STREAM_KEY,
    replyCtx: "rc_1",
    content,
    raw: { type: "reply", session_key: STREAM_KEY, reply_ctx: "rc_1", content, format: "text" },
  };
}

function previewStarted(content: string): CwipEvent {
  return {
    kind: "preview_started",
    agentId: "agt_a",
    sessionKey: STREAM_KEY,
    replyCtx: "rc_1",
    refId: "r1",
    content,
    previewHandle: "h1",
    raw: {
      type: "preview_start",
      session_key: STREAM_KEY,
      ref_id: "r1",
      reply_ctx: "rc_1",
      content,
    },
  };
}

function previewUpdated(content: string): CwipEvent {
  return {
    kind: "preview_updated",
    agentId: "agt_a",
    sessionKey: STREAM_KEY,
    previewHandle: "h1",
    content,
    raw: {
      type: "update_message",
      session_key: STREAM_KEY,
      preview_handle: "h1",
      content,
    },
  };
}

function previewDeleted(): CwipEvent {
  return {
    kind: "message_deleted",
    agentId: "agt_a",
    sessionKey: STREAM_KEY,
    previewHandle: "h1",
    raw: {
      type: "delete_message",
      session_key: STREAM_KEY,
      preview_handle: "h1",
    },
  };
}

function typingStopped(): CwipEvent {
  return {
    kind: "typing",
    agentId: "agt_a",
    sessionKey: STREAM_KEY,
    replyCtx: "rc_1",
    active: false,
    raw: { type: "typing_stop", session_key: STREAM_KEY, reply_ctx: "rc_1" },
  };
}

function permissionEvent(): CwipEvent {
  return {
    kind: "buttons",
    agentId: "agt_a",
    sessionKey: STREAM_KEY,
    replyCtx: "rc_1",
    content: "要执行 rm -rf 吗？",
    rows: [[{ Text: "允许", Data: "perm:allow" }]],
    request: {
      id: "perm_1",
      message: "要执行 rm -rf 吗？",
      actions: { allow: "perm:allow" },
    },
    raw: {
      type: "buttons",
      session_key: STREAM_KEY,
      reply_ctx: "rc_1",
      content: "要执行 rm -rf 吗？",
      buttons: [[{ Text: "允许", Data: "perm:allow" }]],
    },
  };
}

describe("扇出到飞书", () => {
  let db: Db;
  let bus: SessionBus;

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
  });

  afterEach(async () => {
    await db.close();
  });

  interface OutboxRow {
    idempotencyKey: string;
    payloadJson: string;
  }

  /** 扇出是异步的:轮询到发件箱出现目标行为止 */
  async function waitOutbox(count: number): Promise<OutboxRow[]> {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const rows = (await db.all(
        `SELECT idempotency_key AS "idempotencyKey", payload_json AS "payloadJson"
         FROM outbox WHERE kind = 'session_event' ORDER BY created_at, id`,
      )) as OutboxRow[];
      if (rows.length >= count) {
        return rows;
      }
      await new Promise((done) => setTimeout(done, 10));
    }
    return (await db.all(
      `SELECT idempotency_key AS "idempotencyKey", payload_json AS "payloadJson"
       FROM outbox WHERE kind = 'session_event' ORDER BY created_at, id`,
    )) as OutboxRow[];
  }

  it("正文收尾投一条文本到会话绑定的群", async () => {
    const fanout = createFeishuFanout({ db, bus });
    fanout.start();
    await bus.ingest(replyEvent("答复正文"));
    const rows = await waitOutbox(1);
    expect(rows).toHaveLength(1);
    const payload = JSON.parse(rows[0]!.payloadJson) as {
      chatId: string;
      text: string;
      agentId?: string;
    };
    expect(payload.chatId).toBe("oc_chat");
    expect(payload.text).toBe("答复正文");
    // 投递身份:由该 Agent 自己的 bot 发,不是控制台的 bot
    expect(payload.agentId).toBe("agt_a");
    // 幂等键按事件序号,重复投递不会重复发卡
    expect(rows[0]!.idempotencyKey).toBe(`session:${STREAM_KEY}:4`);
    fanout.stop();
  });

  it("待批投一张带按钮的卡片", async () => {
    const fanout = createFeishuFanout({ db, bus });
    fanout.start();
    await bus.ingest(permissionEvent());
    const rows = await waitOutbox(1);
    expect(rows).toHaveLength(1);
    const payload = JSON.parse(rows[0]!.payloadJson) as { card?: { body?: { elements?: unknown[] } } };
    const elements = payload.card?.body?.elements ?? [];
    expect(JSON.stringify(elements)).toContain("interruptId");
    fanout.stop();
  });

  it("没有绑定飞书群的会话不投(Web 起源)", async () => {
    await upsertSessionConversation(db, {
      streamKey: "console:web-agt_a:admin",
      agentId: "agt_a",
      platform: "console",
      scope: "web-agt_a",
      userId: "admin",
      chatId: null,
      origin: "web",
      now: 1,
    });
    const fanout = createFeishuFanout({ db, bus });
    fanout.start();
    await bus.ingest({
      kind: "reply",
      agentId: "agt_a",
      sessionKey: "console:web-agt_a:admin",
      replyCtx: "rc_1",
      content: "答复正文",
      raw: {
        type: "reply",
        session_key: "console:web-agt_a:admin",
        reply_ctx: "rc_1",
        content: "答复正文",
        format: "text",
      },
    });
    const row = await waitOutbox(0);
    expect(row).toHaveLength(0);
    fanout.stop();
  });

  it("预览过程行不进飞书:撤预览后重发的正文才投", async () => {
    const fanout = createFeishuFanout({ db, bus });
    fanout.start();
    // 上游的一轮:预览过程行 → 撤预览 → 以 reply 重发全文 → 停输入态
    await bus.ingest(previewStarted("处理中…"));
    await bus.ingest(previewUpdated("处理中…完毕"));
    await bus.ingest(previewDeleted());
    await bus.ingest(replyEvent("最终答复"));
    await bus.ingest(typingStopped());

    const rows = await waitOutbox(1);
    expect(rows).toHaveLength(1);
    const payload = JSON.parse(rows[0]!.payloadJson) as { text: string };
    expect(payload.text).toBe("最终答复");
    // 幂等键按正文收尾那条事件的序号（撤预览那条收尾排在前面，取最后一条）
    const end = await db.get<{ seq: number }>(
      `SELECT seq FROM session_event WHERE stream_key = ? AND type = 'TEXT_MESSAGE_END' ORDER BY seq DESC LIMIT 1`,
      STREAM_KEY,
    );
    expect(rows[0]!.idempotencyKey).toBe(`session:${STREAM_KEY}:${end?.seq}`);
    fanout.stop();
  });

  it("预览帧的正文不进飞书:只有收尾才投", async () => {
    const fanout = createFeishuFanout({ db, bus });
    fanout.start();
    await bus.ingest(previewStarted("处理中…"));
    const row = await waitOutbox(0);
    expect(row).toHaveLength(0);
    fanout.stop();
  });

  it("镜像会话不扇出:控制台看到的飞书内容本来就是群里发的,再投一遍等于复读", async () => {
    await upsertAgentConversation(db, {
      agentId: "agt_a",
      mode: "classic",
      ccProject: "proj",
      ccPlatformName: "console",
      mirrorEnabled: true,
      enabledAt: 1,
    });
    const fanout = createFeishuFanout({ db, bus });
    fanout.start();
    // 即便原帧是 reply(形态上与经典答复一致),镜像会话也不投
    await bus.ingest(replyEvent("镜像回来的答复"));
    const rows = await waitOutbox(0);
    expect(rows).toHaveLength(0);
    fanout.stop();
  });

  it("宿主形态正文收尾照常投进群:帧无原帧,按会话形态认正文", async () => {
    await upsertAgentConversation(db, {
      agentId: "agt_a",
      mode: "hosted",
      ccProject: "proj",
      ccPlatformName: "console",
      backend: "claude",
      enabledAt: 1,
    });
    const fanout = createFeishuFanout({ db, bus });
    fanout.start();
    // 后端答复整段 + 收轮:END 与 RUN_FINISHED 同属一帧
    await bus.ingestHosted({
      agentId: "agt_a",
      streamKey: STREAM_KEY,
      frames: [
        { run_id: "run_h1", reply_ctx: "rc_1", seq: 0, event: { kind: "text_delta", text: "宿主答复" } },
        { run_id: "run_h1", reply_ctx: "rc_1", seq: 1, event: { kind: "turn_outcome", outcome: "success" } },
      ],
    });
    const rows = await waitOutbox(1);
    expect(rows).toHaveLength(1);
    const payload = JSON.parse(rows[0]!.payloadJson) as {
      chatId: string;
      text: string;
      agentId?: string;
    };
    expect(payload.chatId).toBe("oc_chat");
    expect(payload.text).toBe("宿主答复");
    expect(payload.agentId).toBe("agt_a");
    fanout.stop();
  });

  it("宿主形态待批投一张带按钮的卡片", async () => {
    await upsertAgentConversation(db, {
      agentId: "agt_a",
      mode: "hosted",
      ccProject: "proj",
      ccPlatformName: "console",
      backend: "claude",
      enabledAt: 1,
    });
    const fanout = createFeishuFanout({ db, bus });
    fanout.start();
    await bus.ingestHosted({
      agentId: "agt_a",
      streamKey: STREAM_KEY,
      frames: [
        {
          run_id: "run_h2",
          reply_ctx: "rc_1",
          seq: 0,
          event: { kind: "approval_request", request_id: "req_1", title: "要执行 rm -rf 吗？" },
        },
      ],
    });
    const rows = await waitOutbox(1);
    expect(rows).toHaveLength(1);
    const payload = JSON.parse(rows[0]!.payloadJson) as { card?: unknown };
    expect(JSON.stringify(payload.card)).toContain("run_h2:req_1");
    fanout.stop();
  });
});
