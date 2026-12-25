/**
 * 宿主形态的 HTTP 面：形态开关互斥与在途清理、会话清单/详情的形态字段、
 * 宿主会话的 Web 侧建会话与发消息（落 session_injection）。
 */
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hashSecret } from "../../domain/security/secrets.js";
import { openDatabase, type Db } from "../../store/database.js";
import {
  findAgentConversation,
  updateAgentBackendSessionId,
} from "../../store/repositories/agent-conversation.js";
import { upsertSessionConversation } from "../../store/repositories/session-conversation.js";
import { listPendingHostedInjections } from "../../store/repositories/session-injection.js";
import { buildApp } from "../app.js";
import { ensureConsoleCredential } from "../credential.js";

const PASSWORD = "secret1234567";
const AGENT_ID = "agt_h";
const SECRET = "agent-secret-h";
const STREAM_KEY = `console:web-${AGENT_ID}:admin`;

describe("宿主形态会话的 HTTP 接口", () => {
  let db: Db;
  let app: FastifyInstance;
  let cookie: string;

  beforeEach(async () => {
    db = await openDatabase();
    await ensureConsoleCredential(db, PASSWORD);
    const secretHash = await hashSecret(SECRET);
    await db.run(
      `INSERT INTO machine (id, hostname, os, collector_version, collector_secret_hash, status, created_at, last_seen_at)
       VALUES ('m1', 'h', 'linux', '1', 'h', 'active', 0, ?)`,
      Date.now(),
    );
    await db.run(
      `INSERT INTO agent (id, machine_id, runtime, project, display_name, secret_hash, status, allowed_targets_json, created_at, updated_at, bootstrap_status)
       VALUES (?, 'm1', 'claude_code', 'proj', '宿主A', ?, 'active', '[]', 0, 0, 'registered')`,
      AGENT_ID,
      secretHash,
    );
    app = buildApp({ logLevel: "silent", db });
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { password: PASSWORD },
    });
    const raw = login.headers["set-cookie"];
    const value = Array.isArray(raw) ? raw[0] : raw;
    cookie = (value ?? "").split(";")[0] as string;
  });

  afterEach(async () => {
    await app.close();
    await db.close();
  });

  const writeHeaders = (key: string) => ({
    cookie,
    "x-requested-with": "XMLHttpRequest",
    "idempotency-key": key,
  });

  it("形态开关可切到宿主并选后端；宿主与镜像互斥", async () => {
    const conflict = await app.inject({
      method: "PUT",
      url: `/api/agents/${AGENT_ID}/conversation`,
      headers: writeHeaders("h1"),
      payload: { mode: "hosted", mirrorEnabled: true },
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error.code).toBe("CONFLICT");

    const hosted = await app.inject({
      method: "PUT",
      url: `/api/agents/${AGENT_ID}/conversation`,
      headers: writeHeaders("h2"),
      payload: { mode: "hosted", backend: "claude" },
    });
    expect(hosted.statusCode).toBe(200);
    expect(hosted.json().conversation).toMatchObject({
      mode: "hosted",
      backend: "claude",
      mirrorEnabled: false,
    });

    // 宿主形态下想开镜像被拒
    const toMirror = await app.inject({
      method: "PUT",
      url: `/api/agents/${AGENT_ID}/conversation`,
      headers: writeHeaders("h3"),
      payload: { mirrorEnabled: true },
    });
    expect(toMirror.statusCode).toBe(409);
  });

  it("宿主会话：Web 建会话、清单/详情带 surface=hosted、发消息落注入队列", async () => {
    await app.inject({
      method: "PUT",
      url: `/api/agents/${AGENT_ID}/conversation`,
      headers: writeHeaders("h4"),
      payload: { mode: "hosted" },
    });

    const created = await app.inject({
      method: "POST",
      url: "/api/sessions",
      headers: writeHeaders("h5"),
      payload: { agentId: AGENT_ID },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().streamKey).toBe(STREAM_KEY);

    const list = await app.inject({ method: "GET", url: "/api/sessions", headers: { cookie } });
    const item = (list.json().items as Array<Record<string, unknown>>)[0];
    expect(item).toMatchObject({
      streamKey: STREAM_KEY,
      surface: "hosted",
      connected: true,
      running: false,
    });

    const detail = await app.inject({
      method: "GET",
      url: `/api/sessions/${encodeURIComponent(STREAM_KEY)}`,
      headers: { cookie },
    });
    expect(detail.json().session).toMatchObject({ streamKey: STREAM_KEY, surface: "hosted" });

    const sent = await app.inject({
      method: "POST",
      url: `/api/sessions/${encodeURIComponent(STREAM_KEY)}/messages`,
      headers: writeHeaders("h6"),
      payload: { content: "在吗" },
    });
    expect(sent.statusCode).toBe(200);
    const queued = await listPendingHostedInjections(db, { agentIds: [AGENT_ID] });
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ streamKey: STREAM_KEY, content: "在吗", kind: "message" });
  });

  it("离开宿主形态：在途注入置 failed、开着的轮次判截断", async () => {
    await app.inject({
      method: "PUT",
      url: `/api/agents/${AGENT_ID}/conversation`,
      headers: writeHeaders("h7"),
      payload: { mode: "hosted" },
    });
    await app.inject({
      method: "POST",
      url: "/api/sessions",
      headers: writeHeaders("h8"),
      payload: { agentId: AGENT_ID },
    });
    const sent = await app.inject({
      method: "POST",
      url: `/api/sessions/${encodeURIComponent(STREAM_KEY)}/messages`,
      headers: writeHeaders("h9"),
      payload: { content: "在吗" },
    });
    expect(sent.statusCode).toBe(200);

    const before = await app.inject({ method: "GET", url: "/api/sessions", headers: { cookie } });
    expect((before.json().items as Array<{ running: boolean }>)[0]?.running).toBe(true);

    const switched = await app.inject({
      method: "PUT",
      url: `/api/agents/${AGENT_ID}/conversation`,
      headers: writeHeaders("h10"),
      payload: { mode: "classic" },
    });
    expect(switched.statusCode).toBe(200);

    expect(await listPendingHostedInjections(db, { agentIds: [AGENT_ID] })).toEqual([]);
    const after = await app.inject({ method: "GET", url: "/api/sessions", headers: { cookie } });
    expect((after.json().items as Array<{ running: boolean; surface: string }>)[0]).toMatchObject({
      running: false,
      surface: "classic",
    });
  });

  it("后端标识校验:非法 422,内置与 acp:<preset> 均可保存,缺省保留现值", async () => {
    for (const [index, backend] of ["gpt", "acp:", "acp:Review", "acp:bad space"].entries()) {
      const bad = await app.inject({
        method: "PUT",
        url: `/api/agents/${AGENT_ID}/conversation`,
        headers: writeHeaders(`b-bad-${index}`),
        payload: { mode: "hosted", backend },
      });
      expect(bad.statusCode).toBe(422);
    }

    const codex = await app.inject({
      method: "PUT",
      url: `/api/agents/${AGENT_ID}/conversation`,
      headers: writeHeaders("b-codex"),
      payload: { mode: "hosted", backend: "codex" },
    });
    expect(codex.statusCode).toBe(200);
    expect(codex.json().conversation).toMatchObject({ mode: "hosted", backend: "codex" });

    const acp = await app.inject({
      method: "PUT",
      url: `/api/agents/${AGENT_ID}/conversation`,
      headers: writeHeaders("b-acp"),
      payload: { backend: "acp:review-bot" },
    });
    expect(acp.statusCode).toBe(200);
    expect(acp.json().conversation).toMatchObject({
      mode: "hosted",
      backend: "acp:review-bot",
    });

    const patch = await app.inject({
      method: "PUT",
      url: `/api/agents/${AGENT_ID}/conversation`,
      headers: writeHeaders("b-patch"),
      payload: { mode: "hosted" },
    });
    expect(patch.statusCode).toBe(200);
    expect(patch.json().conversation.backend).toBe("acp:review-bot");
  });

  it("切换后端：清空原生会话 id、在途注入置 failed、开着的轮次判截断", async () => {
    await app.inject({
      method: "PUT",
      url: `/api/agents/${AGENT_ID}/conversation`,
      headers: writeHeaders("b-hosted"),
      payload: { mode: "hosted", backend: "claude" },
    });
    await updateAgentBackendSessionId(db, AGENT_ID, "sess-claude");
    expect((await findAgentConversation(db, AGENT_ID))?.backendSessionId).toBe("sess-claude");

    await app.inject({
      method: "POST",
      url: "/api/sessions",
      headers: writeHeaders("b-session"),
      payload: { agentId: AGENT_ID },
    });
    const sent = await app.inject({
      method: "POST",
      url: `/api/sessions/${encodeURIComponent(STREAM_KEY)}/messages`,
      headers: writeHeaders("b-msg"),
      payload: { content: "在吗" },
    });
    expect(sent.statusCode).toBe(200);
    const before = await app.inject({ method: "GET", url: "/api/sessions", headers: { cookie } });
    expect((before.json().items as Array<{ running: boolean }>)[0]?.running).toBe(true);

    const switched = await app.inject({
      method: "PUT",
      url: `/api/agents/${AGENT_ID}/conversation`,
      headers: writeHeaders("b-switch"),
      payload: { backend: "codex" },
    });
    expect(switched.statusCode).toBe(200);
    expect(switched.json().conversation).toMatchObject({
      mode: "hosted",
      backend: "codex",
      backendSessionId: "",
    });
    expect((await findAgentConversation(db, AGENT_ID))?.backendSessionId).toBe("");
    expect(await listPendingHostedInjections(db, { agentIds: [AGENT_ID] })).toEqual([]);
    const after = await app.inject({ method: "GET", url: "/api/sessions", headers: { cookie } });
    expect((after.json().items as Array<{ running: boolean; surface: string }>)[0]).toMatchObject({
      running: false,
      surface: "hosted",
    });
  });

  it("镜像会话在清单里 surface=mirror", async () => {
    await app.inject({
      method: "PUT",
      url: `/api/agents/${AGENT_ID}/conversation`,
      headers: writeHeaders("h11"),
      payload: { mirrorEnabled: true },
    });
    await upsertSessionConversation(db, {
      streamKey: `feishu:oc_1:ou_1`,
      agentId: AGENT_ID,
      platform: "feishu",
      scope: "oc_1",
      userId: "ou_1",
      chatId: "oc_1",
      origin: "feishu",
      now: 1,
    });
    const list = await app.inject({ method: "GET", url: "/api/sessions", headers: { cookie } });
    expect((list.json().items as Array<{ streamKey: string; surface: string }>)[0]).toMatchObject({
      streamKey: "feishu:oc_1:ou_1",
      surface: "mirror",
    });
  });
});
