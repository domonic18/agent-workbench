import type { FastifyInstance } from "fastify";
import { createIdentityService } from "../../domain/identity/service.js";
import { openDatabase, type Db } from "../../store/database.js";
import { upsertAgentConversation } from "../../store/repositories/agent-conversation.js";
import { createSessionInjection } from "../../store/repositories/session-injection.js";
import { upsertSessionConversation } from "../../store/repositories/session-conversation.js";
import { buildApp } from "../app.js";
import { ensureConsoleCredential } from "../credential.js";

/** aw-node 宿主端点用例夹具：一台机器 + 一个 hosted Agent + 一个经典 Agent */
const CONSOLE_PASSWORD = "simple-123456";

export interface HostFixture {
  db: Db;
  secret: string;
  agentId: string;
  classicAgentId: string;
  streamKey: string;
}

export interface QueueOverrides {
  agentId?: string;
  runId?: string;
  content?: string;
  kind?: "message" | "decision";
  replyCtx?: string;
  interruptId?: string;
  decision?: "allow" | "deny" | "allow_all" | "cancel";
  now?: number;
}

export interface HostRouteHarness {
  fixture: HostFixture;
  app: FastifyInstance;
  /** 控制台会话 Cookie（只读请求用） */
  cookie: string;
  headers(secret?: string): Record<string, string>;
  /** 控制台会话写操作头：Cookie + CSRF + 幂等键 */
  writeHeaders(key: string): Record<string, string>;
  queue(overrides?: QueueOverrides): ReturnType<typeof createSessionInjection>;
  close(): Promise<void>;
}

async function prepare(): Promise<HostFixture> {
  const db = await openDatabase();
  await ensureConsoleCredential(db, CONSOLE_PASSWORD);
  const identity = createIdentityService({ db, newSecret: () => "secret-m1" });
  const machine = await identity.registerMachine({
    id: "m1",
    hostname: "h",
    os: "linux",
    collectorVersion: "1",
  });
  const hostedAgent = await identity.registerAgent({
    machineId: "m1",
    project: "ph",
    displayName: "宿主",
  });
  const classicAgent = await identity.registerAgent({
    machineId: "m1",
    project: "pc",
    displayName: "经典",
  });
  const agentId = hostedAgent.agent.id;
  const streamKey = `console:web-${agentId}:admin`;
  await upsertAgentConversation(db, {
    agentId,
    mode: "hosted",
    ccProject: "ph",
    ccPlatformName: "console",
    backend: "claude",
    backendSessionId: "sess-0",
    enabledAt: 1,
  });
  await upsertSessionConversation(db, {
    streamKey,
    agentId,
    platform: "console",
    scope: `web-${agentId}`,
    userId: "admin",
    chatId: null,
    origin: "web",
    now: 1,
  });
  return { db, secret: machine.secret, agentId, classicAgentId: classicAgent.agent.id, streamKey };
}

export async function createHostRouteHarness(): Promise<HostRouteHarness> {
  const fixture = await prepare();
  const app = buildApp({ logLevel: "silent", db: fixture.db });
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { password: CONSOLE_PASSWORD },
  });
  const raw = login.headers["set-cookie"];
  const cookie = (Array.isArray(raw) ? raw[0] : raw)?.split(";")[0] ?? "";
  return {
    fixture,
    app,
    cookie,
    headers(secret = fixture.secret) {
      return {
        authorization: `Bearer m1.${secret}`,
        "content-type": "application/json",
      };
    },
    writeHeaders(key: string) {
      return {
        cookie,
        "x-requested-with": "XMLHttpRequest",
        "idempotency-key": key,
        "content-type": "application/json",
      };
    },
    queue(overrides = {}) {
      return createSessionInjection(fixture.db, {
        streamKey: fixture.streamKey,
        agentId: overrides.agentId ?? fixture.agentId,
        runId: overrides.runId ?? "run_1",
        content: overrides.content ?? "你好",
        ccProject: "ph",
        ccSessionKey: fixture.streamKey,
        kind: overrides.kind ?? "message",
        replyCtx: overrides.replyCtx ?? "rc_1",
        interruptId: overrides.interruptId,
        decision: overrides.decision,
        now: overrides.now ?? 10,
      });
    },
    async close() {
      await app.close();
      await fixture.db.close();
    },
  };
}
