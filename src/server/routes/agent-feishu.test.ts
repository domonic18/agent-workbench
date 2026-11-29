/**
 * 托管 Agent 的飞书凭据接口（arch/08 §5.1）。
 *
 * 密钥只写不读：GET 只回 appId 与「配没配」。
 */
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hashSecret } from "../../domain/security/secrets.js";
import { openDatabase, type Db } from "../../store/database.js";
import { readAgentFeishuCredential } from "../../store/repositories/agent-feishu-credential.js";
import { buildApp } from "../app.js";
import { ensureConsoleCredential } from "../credential.js";

const PASSWORD = "secret1234567";
const AGENT_ID = "agt_a";

function cookieOf(response: LightMyRequestResponse): string {
  const raw = response.headers["set-cookie"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined) {
    throw new Error("响应没有 set-cookie");
  }
  return value.split(";")[0] as string;
}

describe("托管 Agent 的飞书凭据接口", () => {
  let db: Db;
  let app: FastifyInstance;
  let cookie: string;

  beforeEach(async () => {
    db = await openDatabase();
    await ensureConsoleCredential(db, PASSWORD);
    const secretHash = await hashSecret("agent-secret-1");
    await db.run(
      `INSERT INTO agent (id, machine_id, runtime, project, display_name, secret_hash, status, allowed_targets_json, created_at, updated_at, bootstrap_status)
       VALUES (?, NULL, 'claude_code', 'proj', '机器人A', ?, 'active', '[]', 0, 0, 'registered')`,
      AGENT_ID,
      secretHash,
    );
    app = buildApp({ logLevel: "silent", db });
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { password: PASSWORD },
    });
    cookie = cookieOf(login);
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

  it("未登录访问被拒", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/api/agents/${AGENT_ID}/feishu-credential`,
    });
    expect(response.statusCode).toBe(401);
  });

  it("Agent 不存在时 404", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/api/agents/agt_missing/feishu-credential",
      headers: { cookie },
    });
    expect(response.statusCode).toBe(404);
  });

  it("未配置时只回 configured=false", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/api/agents/${AGENT_ID}/feishu-credential`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ agentId: AGENT_ID, configured: false, appId: null });
  });

  it("写入后能读回 appId,但读不到 secret", async () => {
    const put = await app.inject({
      method: "PUT",
      url: `/api/agents/${AGENT_ID}/feishu-credential`,
      headers: writeHeaders("k1"),
      payload: { appId: "cli_a", appSecret: "secret-a" },
    });
    expect(put.statusCode).toBe(200);

    const get = await app.inject({
      method: "GET",
      url: `/api/agents/${AGENT_ID}/feishu-credential`,
      headers: { cookie },
    });
    expect(get.json()).toEqual({ agentId: AGENT_ID, configured: true, appId: "cli_a" });
    expect(JSON.stringify(get.json())).not.toContain("secret-a");
    expect(await readAgentFeishuCredential(db, AGENT_ID)).toMatchObject({
      appId: "cli_a",
      appSecret: "secret-a",
    });
  });

  it("缺字段时 422", async () => {
    const response = await app.inject({
      method: "PUT",
      url: `/api/agents/${AGENT_ID}/feishu-credential`,
      headers: writeHeaders("k2"),
      payload: { appId: "cli_a" },
    });
    expect(response.statusCode).toBe(422);
  });

  it("删除后回到未配置", async () => {
    await app.inject({
      method: "PUT",
      url: `/api/agents/${AGENT_ID}/feishu-credential`,
      headers: writeHeaders("k3"),
      payload: { appId: "cli_a", appSecret: "secret-a" },
    });
    const response = await app.inject({
      method: "DELETE",
      url: `/api/agents/${AGENT_ID}/feishu-credential`,
      headers: writeHeaders("k4"),
    });
    expect(response.statusCode).toBe(200);
    expect(await readAgentFeishuCredential(db, AGENT_ID)).toBeUndefined();
  });
});
