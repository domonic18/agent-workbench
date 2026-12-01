import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, type Db } from "../../store/database.js";
import { upsertSessionConversation } from "../../store/repositories/session-conversation.js";
import { createAttachmentStore } from "../../session/mirror/attachments.js";
import { buildApp } from "../app.js";
import { ensureConsoleCredential } from "../credential.js";

const PASSWORD = "simple-123456";
const STREAM = "feishu:oc_chat1:ou_me";

function cookieOf(response: LightMyRequestResponse): string {
  const raw = response.headers["set-cookie"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined) {
    throw new Error("响应没有 set-cookie");
  }
  return value.split(";")[0] as string;
}

describe("GET /api/sessions/:key/attachments/:id", () => {
  let db: Db;
  let app: FastifyInstance;
  let cookie: string;
  let dir: string;

  beforeEach(async () => {
    db = await openDatabase();
    await ensureConsoleCredential(db, PASSWORD);
    dir = mkdtempSync(join(tmpdir(), "aw-att-route-"));
    await db.run(
      `INSERT INTO agent (id, machine_id, runtime, project, display_name, secret_hash, status, allowed_targets_json, created_at, updated_at, bootstrap_status)
       VALUES ('ag-1', NULL, 'claude_code', 'proj', '镜像Agent', 'hash', 'active', '[]', 0, 0, 'registered')`,
    );
    await upsertSessionConversation(db, {
      streamKey: STREAM,
      agentId: "ag-1",
      platform: "feishu",
      scope: "oc_chat1",
      userId: "ou_me",
      chatId: "oc_chat1",
      origin: "feishu",
      now: 1,
    });
    createAttachmentStore(dir).save({
      streamKey: STREAM,
      messageId: "om_img1",
      bytes: Buffer.from("png-bytes").toString("base64"),
      mime: "image/png",
      name: "a.png",
    });
    app = buildApp({ db, logLevel: "silent", sessionAttachmentDir: dir });
    await app.ready();
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { password: PASSWORD },
    });
    cookie = cookieOf(login);
  });

  afterEach(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
    await db.close();
  });

  it("登录态取回字节,MIME 用落盘记录的原值", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/api/sessions/${encodeURIComponent(STREAM)}/attachments/om_img1`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("image/png");
    expect(response.body).toBe("png-bytes");
  });

  it("未登录 401;未知附件或未知会话 404;路径穿越 id 拒收", async () => {
    const unauth = await app.inject({
      method: "GET",
      url: `/api/sessions/${encodeURIComponent(STREAM)}/attachments/om_img1`,
    });
    expect(unauth.statusCode).toBe(401);

    const headers = { cookie };
    const missing = await app.inject({
      method: "GET",
      url: `/api/sessions/${encodeURIComponent(STREAM)}/attachments/om_none`,
      headers,
    });
    expect(missing.statusCode).toBe(404);

    const unknownSession = await app.inject({
      method: "GET",
      url: "/api/sessions/feishu:oc_none:ou_x/attachments/om_img1",
      headers,
    });
    expect(unknownSession.statusCode).toBe(404);

    const traversal = await app.inject({
      method: "GET",
      url: `/api/sessions/${encodeURIComponent(STREAM)}/attachments/..%2Fsecret`,
      headers,
    });
    expect(traversal.statusCode).toBe(404);
  });
});
