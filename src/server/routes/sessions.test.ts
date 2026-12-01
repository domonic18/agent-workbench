import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { hashSecret } from "../../domain/security/secrets.js";
import { openDatabase, type Db } from "../../store/database.js";
import { upsertAgentConversation } from "../../store/repositories/agent-conversation.js";
import { buildApp } from "../app.js";
import { ensureConsoleCredential } from "../credential.js";

const PASSWORD = "secret1234567";
const AGENT_ID = "agt_a";
const SECRET = "agent-secret-1";
const REGISTER = {
  type: "register",
  platform: "console",
  client: "cc-connect",
  project: "proj",
  transport: "websocket",
  metadata: { protocol_version: 1 },
};

function cookieOf(response: LightMyRequestResponse): string {
  const raw = response.headers["set-cookie"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined) {
    throw new Error("响应没有 set-cookie");
  }
  return value.split(";")[0] as string;
}

function nextFrame(socket: WebSocket, timeoutMs = 2000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("等待帧超时")), timeoutMs);
    socket.once("message", (data) => {
      clearTimeout(timer);
      resolve(JSON.parse(data.toString()) as Record<string, unknown>);
    });
  });
}

describe("会话 HTTP 接口", () => {
  let db: Db;
  let app: FastifyInstance;
  let cookie: string;

  beforeEach(async () => {
    db = await openDatabase();
    await ensureConsoleCredential(db, PASSWORD);
    const secretHash = await hashSecret(SECRET);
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

  async function enableManaged(): Promise<void> {
    await upsertAgentConversation(db, {
      agentId: AGENT_ID,
      mode: "managed",
      ccProject: "proj",
      ccPlatformName: "console",
      enabledAt: 1,
    });
  }

  interface ListItem {
    streamKey: string;
    running: boolean;
    pendingInterrupts: number;
    connected: boolean;
  }

  async function listItem(streamKey: string): Promise<ListItem> {
    const response = await app.inject({
      method: "GET",
      url: "/api/sessions",
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const items = response.json().items as ListItem[];
    const found = items.find((row) => row.streamKey === streamKey);
    if (found === undefined) {
      throw new Error("会话清单里没有该会话");
    }
    return found;
  }

  /** 上游帧入库是异步的：轮询到状态变化为止 */
  async function waitForItem(
    streamKey: string,
    predicate: (item: ListItem) => boolean,
    timeoutMs = 3000,
  ): Promise<ListItem> {
    const deadline = Date.now() + timeoutMs;
    let latest = await listItem(streamKey);
    while (!predicate(latest)) {
      if (Date.now() > deadline) {
        throw new Error("等待会话状态变化超时");
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
      latest = await listItem(streamKey);
    }
    return latest;
  }

  it("未登录访问会话清单被拒", async () => {
    const response = await app.inject({ method: "GET", url: "/api/sessions" });
    expect(response.statusCode).toBe(401);
  });

  it("会话清单初始为空", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/api/sessions",
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().items).toEqual([]);
  });

  it("经典形态的 Agent 不能建会话", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/sessions",
      headers: writeHeaders("k1"),
      payload: { agentId: AGENT_ID },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe("NOT_MANAGED");
  });

  it("托管后建会话,流键由控制台生成", async () => {
    await enableManaged();
    const response = await app.inject({
      method: "POST",
      url: "/api/sessions",
      headers: writeHeaders("k2"),
      payload: { agentId: AGENT_ID },
    });
    expect(response.statusCode).toBe(201);
    expect(response.json().streamKey).toBe(`console:web-${AGENT_ID}:admin`);
  });

  it("Agent 未连入会话网关时发消息被拒", async () => {
    await enableManaged();
    const created = await app.inject({
      method: "POST",
      url: "/api/sessions",
      headers: writeHeaders("k3"),
      payload: { agentId: AGENT_ID },
    });
    const streamKey = created.json().streamKey as string;
    const response = await app.inject({
      method: "POST",
      url: `/api/sessions/${encodeURIComponent(streamKey)}/messages`,
      headers: writeHeaders("k4"),
      payload: { content: "在吗" },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe("AGENT_OFFLINE");
  });

  it("连入上游后发消息:上游收到 message 帧,事件流出现 RUN_STARTED", async () => {
    await enableManaged();
    const created = await app.inject({
      method: "POST",
      url: "/api/sessions",
      headers: writeHeaders("k5"),
      payload: { agentId: AGENT_ID },
    });
    const streamKey = created.json().streamKey as string;

    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const port = Number(new URL(address).port);
    const socket = new WebSocket(
      `ws://127.0.0.1:${port}/bridge/cwip?token=${encodeURIComponent(`${AGENT_ID}.${SECRET}`)}`,
    );
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once("open", () => resolve());
        socket.once("error", reject);
      });
      const ack = nextFrame(socket);
      socket.send(JSON.stringify(REGISTER));
      await ack;

      const injected = nextFrame(socket);
      const response = await app.inject({
        method: "POST",
        url: `/api/sessions/${encodeURIComponent(streamKey)}/messages`,
        headers: writeHeaders("k6"),
        payload: { content: "在吗" },
      });
      expect(response.statusCode).toBe(200);
      const frame = await injected;
      expect(frame.type).toBe("message");
      expect(frame.content).toBe("在吗");
      expect(frame.session_key).toBe(streamKey);
      expect(typeof frame.reply_ctx).toBe("string");

      const detail = await app.inject({
        method: "GET",
        url: `/api/sessions/${encodeURIComponent(streamKey)}`,
        headers: { cookie },
      });
      expect(detail.statusCode).toBe(200);
      const types = (detail.json().events as Array<{ type: string }>).map((row) => row.type);
      expect(types).toContain("RUN_STARTED");
    } finally {
      socket.close();
    }
  });

  it("同一 Idempotency-Key 重复提交只开一轮", async () => {
    await enableManaged();
    const created = await app.inject({
      method: "POST",
      url: "/api/sessions",
      headers: writeHeaders("k7"),
      payload: { agentId: AGENT_ID },
    });
    const streamKey = created.json().streamKey as string;

    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const port = Number(new URL(address).port);
    const socket = new WebSocket(
      `ws://127.0.0.1:${port}/bridge/cwip?token=${encodeURIComponent(`${AGENT_ID}.${SECRET}`)}`,
    );
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once("open", () => resolve());
        socket.once("error", reject);
      });
      const ack = nextFrame(socket);
      socket.send(JSON.stringify(REGISTER));
      await ack;

      const url = `/api/sessions/${encodeURIComponent(streamKey)}/messages`;
      const injected = nextFrame(socket);
      const first = await app.inject({
        method: "POST",
        url,
        headers: writeHeaders("same-key"),
        payload: { content: "在吗" },
      });
      expect(first.statusCode).toBe(200);
      await injected;

      const second = await app.inject({
        method: "POST",
        url,
        headers: writeHeaders("same-key"),
        payload: { content: "在吗" },
      });
      expect(second.statusCode).toBe(200);
      expect(second.json().replayed).toBe(true);
      expect(second.json().runId).toBe(first.json().runId);
    } finally {
      socket.close();
    }
  });

  it("会话清单带出连接状态、运行状态与待批数", async () => {
    await enableManaged();
    const created = await app.inject({
      method: "POST",
      url: "/api/sessions",
      headers: writeHeaders("k9"),
      payload: { agentId: AGENT_ID },
    });
    const streamKey = created.json().streamKey as string;

    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const port = Number(new URL(address).port);
    const socket = new WebSocket(
      `ws://127.0.0.1:${port}/bridge/cwip?token=${encodeURIComponent(`${AGENT_ID}.${SECRET}`)}`,
    );
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once("open", () => resolve());
        socket.once("error", reject);
      });
      const ack = nextFrame(socket);
      socket.send(JSON.stringify(REGISTER));
      await ack;

      const item = await listItem(streamKey);
      expect(item.connected).toBe(true);
      expect(item.running).toBe(false);
      expect(item.pendingInterrupts).toBe(0);

      const injected = nextFrame(socket);
      const sent = await app.inject({
        method: "POST",
        url: `/api/sessions/${encodeURIComponent(streamKey)}/messages`,
        headers: writeHeaders("k10"),
        payload: { content: "在吗" },
      });
      expect(sent.statusCode).toBe(200);
      const frame = await injected;
      const replyCtx = frame.reply_ctx as string;

      expect((await listItem(streamKey)).running).toBe(true);

      socket.send(
        JSON.stringify({
          type: "buttons",
          session_key: streamKey,
          reply_ctx: replyCtx,
          content: "要执行吗？",
          buttons: [[{ Text: "允许", Data: "perm:allow" }]],
        }),
      );

      const waiting = await waitForItem(streamKey, (row) => row.pendingInterrupts === 1);
      expect(waiting.running).toBe(false);
    } finally {
      socket.close();
    }
  });

  it("托管开关可读可写,写入后带出 cc-connect 指引", async () => {
    const before = await app.inject({
      method: "GET",
      url: `/api/agents/${AGENT_ID}/conversation`,
      headers: { cookie },
    });
    expect(before.statusCode).toBe(200);
    expect(before.json().conversation.mode).toBe("classic");

    const after = await app.inject({
      method: "PUT",
      url: `/api/agents/${AGENT_ID}/conversation`,
      headers: writeHeaders("k8"),
      payload: { mode: "managed" },
    });
    expect(after.statusCode).toBe(200);
    expect(after.json().conversation.mode).toBe("managed");
    expect(after.json().guide.platformName).toBe("console");
    expect(after.json().guide.gatewayPath).toBe("/bridge/cwip");
  });

  it("镜像开关只动 mirrorEnabled：缺省的 ccProject 等字段保留现值", async () => {
    await upsertAgentConversation(db, {
      agentId: AGENT_ID,
      mode: "classic",
      ccProject: "custom-proj",
      ccPlatformName: "custom-platform",
      mirrorEnabled: false,
      enabledAt: 1,
    });
    const toggled = await app.inject({
      method: "PUT",
      url: `/api/agents/${AGENT_ID}/conversation`,
      headers: writeHeaders("k9"),
      payload: { mirrorEnabled: true },
    });
    expect(toggled.statusCode).toBe(200);
    expect(toggled.json().conversation).toMatchObject({
      mode: "classic",
      ccProject: "custom-proj",
      ccPlatformName: "custom-platform",
      mirrorEnabled: true,
    });
  });
});
