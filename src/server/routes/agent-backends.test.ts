/**
 * 宿主后端可用性聚合接口：按机器上报的发现结果汇总内置与 acp 后端。
 */
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createIdentityService } from "../../domain/identity/service.js";
import { openDatabase, type Db } from "../../store/database.js";
import { buildApp } from "../app.js";
import { ensureConsoleCredential } from "../credential.js";
import type { HostedBackendAvailability } from "./agent-backends.js";

const PASSWORD = "secret1234567";

interface Fixture {
  db: Db;
  app: FastifyInstance;
  cookie: string;
  auth1: Record<string, string>;
  auth2: Record<string, string>;
}

describe("GET /api/agent-backends", () => {
  let f: Fixture;

  beforeEach(async () => {
    const db = await openDatabase();
    await ensureConsoleCredential(db, PASSWORD);
    const service = createIdentityService({ db });
    const m1 = await service.registerMachine({
      id: "m-1",
      hostname: "mac-1",
      os: "darwin",
      collectorVersion: "0.8.0",
    });
    const m2 = await service.registerMachine({
      id: "m-2",
      hostname: "mac-2",
      os: "darwin",
      collectorVersion: "0.8.0",
    });
    const app = buildApp({ db, logLevel: "silent" });
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { password: PASSWORD },
    });
    const raw = login.headers["set-cookie"];
    const value = Array.isArray(raw) ? raw[0] : raw;
    f = {
      db,
      app,
      cookie: (value ?? "").split(";")[0] as string,
      auth1: { authorization: `Bearer ${m1.machine.id}.${m1.secret}` },
      auth2: { authorization: `Bearer ${m2.machine.id}.${m2.secret}` },
    };

    const r1 = await app.inject({
      method: "POST",
      url: "/api/aw-node/discovery",
      headers: { ...f.auth1, "idempotency-key": "d-1" },
      payload: {
        projects: [{ name: "proj-a" }],
        backends: ["claude", "codex", "acp:review", "acp:review", "not-a-backend"],
      },
    });
    expect(r1.statusCode).toBe(200);
    const r2 = await app.inject({
      method: "POST",
      url: "/api/aw-node/discovery",
      headers: { ...f.auth2, "idempotency-key": "d-2" },
      payload: { projects: [], backends: ["claude", "acp:ops"] },
    });
    expect(r2.statusCode).toBe(200);
  });

  afterEach(async () => {
    await f.app.close();
    await f.db.close();
  });

  it("未登录 401;聚合内置后端与 acp 扩展,过滤非法标识并去重", async () => {
    const denied = await f.app.inject({ method: "GET", url: "/api/agent-backends" });
    expect(denied.statusCode).toBe(401);

    const response = await f.app.inject({
      method: "GET",
      url: "/api/agent-backends",
      headers: { cookie: f.cookie },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().items).toEqual([
      { id: "claude", available: true, machines: ["m-1", "m-2"] },
      { id: "codex", available: true, machines: ["m-1"] },
      { id: "acp:ops", available: true, machines: ["m-2"] },
      { id: "acp:review", available: true, machines: ["m-1"] },
    ] satisfies HostedBackendAvailability[]);
  });

  it("?machineId= 只看该机;未知机器 404", async () => {
    const scoped = await f.app.inject({
      method: "GET",
      url: "/api/agent-backends?machineId=m-1",
      headers: { cookie: f.cookie },
    });
    expect(scoped.statusCode).toBe(200);
    expect(scoped.json().items).toEqual([
      { id: "claude", available: true, machines: ["m-1"] },
      { id: "codex", available: true, machines: ["m-1"] },
      { id: "acp:review", available: true, machines: ["m-1"] },
    ]);

    const unknown = await f.app.inject({
      method: "GET",
      url: "/api/agent-backends?machineId=m-missing",
      headers: { cookie: f.cookie },
    });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().error.code).toBe("NOT_FOUND");
  });

  it("上传非法发现结构 422", async () => {
    const bad = await f.app.inject({
      method: "POST",
      url: "/api/aw-node/discovery",
      headers: { ...f.auth1, "idempotency-key": "d-3" },
      payload: { projects: [], backends: [123] },
    });
    expect(bad.statusCode).toBe(422);
  });
});
