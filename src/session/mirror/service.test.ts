import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createIdentityService } from "../../domain/identity/service.js";
import type { SessionMirrorRequestBody } from "../../shared/aw-node-wire.js";
import { openDatabase, type Db } from "../../store/database.js";
import { upsertAgentConversation } from "../../store/repositories/agent-conversation.js";
import { findSessionConversation } from "../../store/repositories/session-conversation.js";
import { listSessionEvents } from "../../store/repositories/session-event.js";
import { SessionBus } from "../bus/service.js";
import { createAttachmentStore } from "./attachments.js";
import { entryFingerprint, SessionMirrorService } from "./service.js";

const STREAM = "feishu:oc_chat1:ou_me";
const PROJECT = "invest";

describe("会话镜像服务", () => {
  let db: Db;
  let bus: SessionBus;
  let service: SessionMirrorService;
  let attachmentsDir: string;
  let machineId: string;
  let now: number;

  beforeEach(async () => {
    db = await openDatabase();
    now = 1_000_000;
    const identity = createIdentityService({ db, now: () => now });
    const { machine } = await identity.registerMachine({
      id: "m-mirror-1",
      hostname: "mac-test",
      os: "darwin",
      collectorVersion: "0.1.0",
    });
    machineId = machine.id;
    await db.run(
      `INSERT INTO agent (id, machine_id, runtime, project, display_name, secret_hash, status, allowed_targets_json, created_at, updated_at, bootstrap_status)
       VALUES ('ag-1', ?, 'claude_code', ?, '镜像Agent', 'hash', 'active', '[]', 0, 0, 'registered')`,
      machineId,
      PROJECT,
    );
    // 旁路观察按 Agent 开关生效：夹具默认开启镜像
    await upsertAgentConversation(db, {
      agentId: "ag-1",
      mode: "classic",
      ccProject: PROJECT,
      ccPlatformName: "feishu",
      mirrorEnabled: true,
      enabledAt: 0,
    });
    attachmentsDir = mkdtempSync(join(tmpdir(), "aw-mirror-att-"));
    bus = new SessionBus({ db, now: () => now });
    service = new SessionMirrorService({
      db,
      bus,
      attachments: createAttachmentStore(attachmentsDir),
      now: () => now,
    });
  });

  afterEach(async () => {
    rmSync(attachmentsDir, { recursive: true, force: true });
    await db.close();
  });

  function advance(ms: number): void {
    now += ms;
  }

  async function frames(): Promise<{ seq: number; type: string }[]> {
    const rows = await listSessionEvents(db, { streamKey: STREAM });
    return rows.map((row) => ({ seq: row.seq, type: row.type }));
  }

  function body(sessions: SessionMirrorRequestBody["sessions"] = defaultSessions()) {
    return { agent_project: PROJECT, sessions };
  }

  function defaultSessions(): SessionMirrorRequestBody["sessions"] {
    return [
      {
        session_key: STREAM,
        session_id: "cc-sess-1",
        agent_session_id: "as-1",
        chat_id: "oc_chat1",
        entries: [
          { role: "user", content: "在吗", timestamp: "2026-11-30T10:00:00+08:00" },
          { role: "assistant", content: "在的", timestamp: "2026-11-30T10:00:05+08:00" },
        ],
        attachments: [],
      },
    ];
  }

  it("上报建绑定并装配一轮：收轮后帧齐全，绑定带 cc-connect 标识", async () => {
    await service.ingest({ machineId, body: body() });
    const binding = await findSessionConversation(db, STREAM);
    expect(binding).toMatchObject({
      streamKey: STREAM,
      agentId: "ag-1",
      origin: "feishu",
      chatId: "oc_chat1",
      ccProject: PROJECT,
      ccSessionId: "cc-sess-1",
      agentSessionId: "as-1",
    });
    // 宽限窗口内只有开轮与正文
    expect((await frames()).map((row) => row.type)).toEqual([
      "RUN_STARTED",
      "TEXT_MESSAGE_START",
      "TEXT_MESSAGE_CONTENT",
      "TEXT_MESSAGE_END",
    ]);
    advance(10_000);
    await service.tick();
    expect((await frames()).map((row) => row.type).at(-1)).toBe("RUN_FINISHED");
  });

  it("aw-node 丢游标重推同一批：事件层去重，不重复落帧", async () => {
    await service.ingest({ machineId, body: body() });
    advance(10_000);
    await service.tick();
    const before = (await frames()).length;
    await service.ingest({ machineId, body: body() });
    expect((await frames()).length).toBe(before);
  });

  it("未知项目或非飞书会话键的会话跳过，不落绑定", async () => {    await service.ingest({
      machineId,
      body: {
        agent_project: "not-registered",
        sessions: [
          {
            session_key: STREAM,
            session_id: "cc-sess-1",
            agent_session_id: "as-1",
            chat_id: "oc_chat1",
            entries: [{ role: "user", content: "在吗", timestamp: "2026-11-30T10:00:00+08:00" }],
            attachments: [],
          },
        ],
      },
    });
    await service.ingest({
      machineId,
      body: {
        agent_project: PROJECT,
        sessions: [
          {
            session_key: "web:local:admin",
            session_id: "cc-sess-2",
            agent_session_id: "as-2",
            chat_id: "",
            entries: [{ role: "user", content: "在吗", timestamp: "2026-11-30T10:00:00+08:00" }],
            attachments: [],
          },
        ],
      },
    });
    expect(await findSessionConversation(db, STREAM)).toBeUndefined();
    expect(await listSessionEvents(db, { streamKey: STREAM })).toEqual([]);
  });

  it("未开镜像的 Agent 上报跳过：aw-node 推全部项目，控制台只收开了开关的", async () => {
    await db.run(
      `INSERT INTO agent (id, machine_id, runtime, project, display_name, secret_hash, status, allowed_targets_json, created_at, updated_at, bootstrap_status)
       VALUES ('ag-2', ?, 'claude_code', 'other-proj', '经典Agent', 'hash', 'active', '[]', 0, 0, 'registered')`,
      machineId,
    );
    const result = await service.ingest({
      machineId,
      body: {
        agent_project: "other-proj",
        sessions: [
          {
            session_key: "feishu:oc_other:ou_me",
            session_id: "cc-sess-9",
            agent_session_id: "as-9",
            chat_id: "oc_other",
            entries: [{ role: "user", content: "在吗", timestamp: "2026-11-30T10:00:00+08:00" }],
            attachments: [],
          },
        ],
      },
    });
    expect(result).toEqual({ sessions: 0, backfill: [] });
    expect(await findSessionConversation(db, "feishu:oc_other:ou_me")).toBeUndefined();
    expect(await listSessionEvents(db, { streamKey: "feishu:oc_other:ou_me" })).toEqual([]);
  });

  it("纯清单上报也建绑定：会话立即可见，但不落帧不记活跃", async () => {
    const result = await service.ingest({
      machineId,
      body: {
        agent_project: PROJECT,
        sessions: [
          {
            session_key: STREAM,
            session_id: "cc-sess-1",
            agent_session_id: "as-1",
            chat_id: "oc_chat1",
            entries: [],
            attachments: [],
          },
        ],
      },
    });
    expect(result).toEqual({ sessions: 1, backfill: [] });
    expect(await findSessionConversation(db, STREAM)).toMatchObject({
      streamKey: STREAM,
      agentId: "ag-1",
      ccSessionId: "cc-sess-1",
    });
    expect(await frames()).toEqual([]);
    // 清单上报不触达：updated_at 保持建绑定时刻
    advance(10_000);
    await service.ingest({
      machineId,
      body: {
        agent_project: PROJECT,
        sessions: [
          {
            session_key: STREAM,
            session_id: "cc-sess-1",
            agent_session_id: "as-1",
            chat_id: "oc_chat1",
            entries: [],
            attachments: [],
          },
        ],
      },
    });
    const binding = await findSessionConversation(db, STREAM);
    expect(binding?.updatedAt).toBe(1_000_000);
  });

  it("控制台缺头部历史时回 backfill；对齐后不再回", async () => {
    // 窗口里有 2 条但只上报了 1 条（中途开启镜像的常态）：要求重推
    const short = await service.ingest({
      machineId,
      body: {
        agent_project: PROJECT,
        sessions: [
          {
            session_key: STREAM,
            session_id: "cc-sess-1",
            agent_session_id: "as-1",
            chat_id: "oc_chat1",
            entries: [{ role: "assistant", content: "在的", timestamp: "2026-11-30T10:00:05+08:00" }],
            attachments: [],
            history_count: 2,
          },
        ],
      },
    });
    expect(short.backfill).toEqual([STREAM]);
    // 整窗重推后对齐：mirror:usr + mirror:txt 各一条
    const healed = await service.ingest({
      machineId,
      body: {
        agent_project: PROJECT,
        sessions: [
          {
            session_key: STREAM,
            session_id: "cc-sess-1",
            agent_session_id: "as-1",
            chat_id: "oc_chat1",
            entries: [
              { role: "user", content: "在吗", timestamp: "2026-11-30T10:00:00+08:00" },
              { role: "assistant", content: "在的", timestamp: "2026-11-30T10:00:05+08:00" },
            ],
            attachments: [],
            history_count: 2,
          },
        ],
      },
    });
    expect(healed.backfill).toEqual([]);
  });

  it("控制台注入的回显条目不重开轮，且计入对账", async () => {
    await bus.startRun({
      streamKey: STREAM,
      origin: "web",
      agentId: "ag-1",
      message: "在吗",
      actor: "admin",
    });
    const before = await frames();
    const result = await service.ingest({
      machineId,
      body: {
        agent_project: PROJECT,
        sessions: [
          {
            session_key: STREAM,
            session_id: "cc-sess-1",
            agent_session_id: "as-1",
            chat_id: "oc_chat1",
            entries: [{ role: "user", content: "在吗", timestamp: "2026-11-30T10:00:00+08:00" }],
            attachments: [],
            history_count: 1,
          },
        ],
      },
    });
    // 回显被跳过：不再落第二轮的 RUN_STARTED
    expect(await frames()).toEqual(before);
    // 注入轮计入对账：不要求重推
    expect(result.backfill).toEqual([]);
  });

  it("附件字节落盘带元信息，正文到达后补进那一轮", async () => {
    const bytes = Buffer.from("png-bytes").toString("base64");
    await service.ingest({
      machineId,
      body: {
        agent_project: PROJECT,
        sessions: [
          {
            session_key: STREAM,
            session_id: "cc-sess-1",
            agent_session_id: "as-1",
            chat_id: "oc_chat1",
            entries: [{ role: "user", content: "看图", timestamp: "2026-11-30T10:00:00+08:00" }],
            attachments: [
              {
                message_id: "om_img1",
                created_at: now,
                kind: "image",
                name: "a.png",
                mime: "image/png",
                size: 9,
                data_base64: bytes,
              },
            ],
          },
        ],
      },
    });
    // 开轮帧先落,攒着的附件在轮开后补进这一轮
    const rows = await frames();
    expect(rows.map((row) => row.type)).toEqual(["RUN_STARTED", "ACTIVITY_SNAPSHOT"]);
    // 落盘可回读,元信息齐(mime 供取回路由下发 Content-Type)
    const store = createAttachmentStore(attachmentsDir);
    expect(store.read(STREAM, "om_img1")).toEqual({
      bytes: Buffer.from("png-bytes"),
      mime: "image/png",
      name: "a.png",
    });
  });

  it("内容指纹对会话、角色、时刻与正文都敏感", async () => {
    const base = { role: "user", content: "在吗", timestamp: "2026-11-30T10:00:00+08:00" };
    const a = entryFingerprint(STREAM, base);
    expect(a).toBe(entryFingerprint(STREAM, { ...base }));
    expect(a).not.toBe(entryFingerprint("feishu:oc_other:ou_me", base));
    expect(a).not.toBe(entryFingerprint(STREAM, { ...base, content: "不在" }));
    expect(a).not.toBe(entryFingerprint(STREAM, { ...base, timestamp: "2026-11-30T10:00:01+08:00" }));
    expect(a).not.toBe(entryFingerprint(STREAM, { ...base, role: "assistant" }));
  });
});
