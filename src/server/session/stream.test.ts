import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { SessionBus } from "../../session/bus/service.js";
import type { CwipEvent } from "../../session/cwip/events.js";
import { openDatabase, type Db } from "../../store/database.js";
import { upsertSessionConversation } from "../../store/repositories/session-conversation.js";
import { buildApp } from "../app.js";
import { ensureConsoleCredential } from "../credential.js";

const PASSWORD = "secret1234567";
const STREAM_KEY = "console:oc_chat:ou_user";

function cookieOf(response: LightMyRequestResponse): string {
  const raw = response.headers["set-cookie"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined) {
    throw new Error("响应没有 set-cookie");
  }
  return value.split(";")[0] as string;
}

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

describe("会话事件流 WS 端点", () => {
  let db: Db;
  let app: FastifyInstance;
  let bus: SessionBus;
  let cookie: string;
  let port: number;

  beforeEach(async () => {
    db = await openDatabase();
    await ensureConsoleCredential(db, PASSWORD);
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
    app = buildApp({ logLevel: "silent", db });
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { password: PASSWORD },
    });
    cookie = cookieOf(login);
    bus = app.sessionBus!;
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    port = Number(new URL(address).port);
  });

  afterEach(async () => {
    await app.close();
    await db.close();
  });

  interface WireFrame {
    type: string;
    metadata?: { aw?: { seq?: number; streamKey?: string } };
  }

  function connect(query = ""): WebSocket {
    return new WebSocket(`ws://127.0.0.1:${port}/api/sessions/${encodeURIComponent(STREAM_KEY)}/stream${query}`, {
      headers: { cookie },
    });
  }

  async function nextFrame(socket: WebSocket, timeoutMs = 2000): Promise<WireFrame> {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("等待帧超时")), timeoutMs);
      socket.once("message", (data) => {
        clearTimeout(timer);
        resolve(JSON.parse(data.toString()) as WireFrame);
      });
    });
  }

  it("未带会话 Cookie 的升级被拒(401,不升级)", async () => {
    const socket = new WebSocket(
      `ws://127.0.0.1:${port}/api/sessions/${encodeURIComponent(STREAM_KEY)}/stream`,
    );
    const error = await new Promise<Error>((resolve) => {
      socket.once("error", resolve);
      socket.once("open", () => resolve(new Error("不该升级成功")));
    });
    expect(error.message).toMatch(/401/);
  });

  it("连上后补发历史事件,seq 严格递增且带 metadata.aw", async () => {
    await bus.ingest(replyEvent("答复正文"));
    const socket = connect();
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once("open", () => resolve());
        socket.once("error", reject);
      });
      const first = await nextFrame(socket);
      expect(first.type).toBe("RUN_STARTED");
      expect(first.metadata?.aw?.seq).toBe(1);
      expect(first.metadata?.aw?.streamKey).toBe(STREAM_KEY);
    } finally {
      socket.close();
    }
  });

  it("带 after 游标只补发缺口", async () => {
    await bus.ingest(replyEvent("答复正文"));
    const socket = connect("?after=3");
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once("open", () => resolve());
        socket.once("error", reject);
      });
      const first = await nextFrame(socket);
      expect(first.metadata?.aw?.seq).toBe(4);
      expect(first.type).toBe("TEXT_MESSAGE_END");
    } finally {
      socket.close();
    }
  });

  it("连上后新事件实时推来", async () => {
    const socket = connect();
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once("open", () => resolve());
        socket.once("error", reject);
      });
      const incoming = nextFrame(socket);
      await bus.ingest(replyEvent("答复正文"));
      const frame = await incoming;
      expect(frame.type).toBe("RUN_STARTED");
      expect(frame.metadata?.aw?.seq).toBe(1);
    } finally {
      socket.close();
    }
  });
});
