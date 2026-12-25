import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConsoleClient } from "./http.js";
import { createSessionMirrorCycle } from "./session-mirror.js";
import { createFeishuTokenProvider } from "./feishu-token.js";
import type { SessionMirrorRequestBody, SessionMirrorResponse } from "../../src/shared/aw-node-wire.js";

/**
 * 镜像周期用例：假 cc-connect 管理 API + 假飞书 API，断言增量的形状与游标推进。
 *
 * 关键断言：只报增量、无变化也报清单（带窗口条数供控制台对账）、附件按
 * messageId 去重、控制台回 backfill 时历史游标重置下轮整窗重推。
 */

const CONFIG_TOML = `
[management]
  enabled = true
  port = 9820
  token = "mgmt-token"

[webhook]
  enabled = true
  port = 9111
  token = "hook-token"

[[projects]]
  name = "invest"
  [projects.agent]
    type = "claudecode"
  [[projects.platforms]]
    type = "feishu"
    [projects.platforms.options]
      app_id = "cli_a"
      app_secret = "sec"
`;

interface Harness {
  client: FakeConsole;
  /** 每轮 mirror 后可改的历史（驱动「有新条目」用例） */
  history: { role: string; content: string; timestamp: string }[];
  historyCount: () => number;
  feishuMessages: unknown[];
  fetchImpl: typeof fetch;
  once(): Promise<void>;
}

class FakeConsole implements ConsoleClient {
  mirrors: SessionMirrorRequestBody[] = [];
  /** 控制台应答里要求重推全窗口的会话键 */
  backfill: string[] = [];

  async postBatch(): Promise<never> {
    throw new Error("unused");
  }
  async postHeartbeat(): Promise<{ ok: boolean; projects: string[] }> {
    return { ok: true, projects: [] };
  }
  async getProjects(): Promise<string[]> {
    return [];
  }
  async healthz(): Promise<boolean> {
    return true;
  }
  async postDiscovery(): Promise<{ ok: boolean; received_at: number }> {
    return { ok: true, received_at: 0 };
  }
  async pullConfig(): Promise<never> {
    throw new Error("unused");
  }
  async ackConfig(): Promise<never> {
    throw new Error("unused");
  }
  async postRunEnd(): Promise<{ run_id: string | null }> {
    return { run_id: null };
  }
  async postSessionMirror(request: SessionMirrorRequestBody): Promise<SessionMirrorResponse> {
    this.mirrors.push(request);
    return { ok: true, sessions: request.sessions.length, backfill: this.backfill };
  }
  async pullSessionInjections(): Promise<{ items: never[] }> {
    return { items: [] };
  }
  async ackSessionInjection(): Promise<{ ok: boolean }> {
    return { ok: true };
  }
  async pullHosted(): Promise<{ agents: never[]; items: never[] }> {
    return { agents: [], items: [] };
  }
  async ackHosted(): Promise<{ ok: boolean }> {
    return { ok: true };
  }
  async postHostedEvents(): Promise<{ ok: boolean; ingested: number; ignored: number }> {
    return { ok: true, ingested: 0, ignored: 0 };
  }
  async postHostedStatus(): Promise<{ ok: boolean }> {
    return { ok: true };
  }
  async abortHostedRuns(): Promise<{ ok: boolean }> {
    return { ok: true };
  }
  async postHostedCatalog(): Promise<{ ok: boolean }> {
    return { ok: true };
  }
}

function harness(options: { feishuError?: { code: number; msg: string } } = {}): Harness {
  const history: Harness["history"] = [
    { role: "user", content: "你好", timestamp: "2026-11-30T10:00:00+08:00" },
    { role: "assistant", content: "在的", timestamp: "2026-11-30T10:00:05+08:00" },
  ];
  const feishuMessages: unknown[] = [];
  const fetchImpl = (async (input: string | URL) => {
    const url = String(input);
    if (url.includes("/api/v1/projects")) {
      if (url.endsWith("/projects")) {
        return jsonResponse({ ok: true, data: { projects: [{ name: "invest" }] } });
      }
      if (url.endsWith("/sessions")) {
        return jsonResponse({
          ok: true,
          data: {
            sessions: [
              {
                id: "s1",
                session_key: "feishu:oc_chat1:ou_me",
                platform: "feishu",
                active: true,
                history_count: history.length,
                updated_at: "2026-11-30T10:00:05+08:00",
                last_message: history[history.length - 1],
              },
            ],
          },
        });
      }
      return jsonResponse({
        ok: true,
        data: { agent_session_id: "ag-1", history },
      });
    }
    if (url.includes("tenant_access_token")) {
      return jsonResponse({ code: 0, tenant_access_token: "t-1" });
    }
    if (url.includes("/im/v1/messages?")) {
      if (options.feishuError !== undefined) {
        return jsonResponse(options.feishuError);
      }
      return jsonResponse({ code: 0, data: { items: feishuMessages } });
    }
    if (url.includes("/resources/")) {
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: {
          "content-type": "image/png",
          "content-disposition": 'attachment; filename="shot.png"',
        },
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  }) as unknown as typeof fetch;

  const client = new FakeConsole();
  const tokens = createFeishuTokenProvider({ fetchImpl, ttlMs: 60_000 });
  const cycle = createSessionMirrorCycle({
    client,
    configs: [configPath()],
    stateDir: dir,
    tokens,
    fetchImpl,
    historyLimit: 50,
  });
  return {
    client,
    history,
    historyCount: () => history.length,
    feishuMessages,
    fetchImpl,
    once: () => cycle.once(),
  };
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

let dir: string;

function configPath(): string {
  return join(dir, "cc-connect.toml");
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aw-mirror-"));
  mkdirSync(join(dir, "state"), { recursive: true });
  writeFileSync(configPath(), CONFIG_TOML);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("会话镜像周期", () => {
  it("首轮上报全部历史，之后每轮报清单但只带增量", async () => {
    const h = harness();
    await h.once();
    expect(h.client.mirrors).toHaveLength(1);
    const mirror = h.client.mirrors[0]!;
    expect(mirror.agent_project).toBe("invest");
    expect(mirror.sessions).toHaveLength(1);
    expect(mirror.sessions[0]?.session_key).toBe("feishu:oc_chat1:ou_me");
    expect(mirror.sessions[0]?.agent_session_id).toBe("ag-1");
    expect(mirror.sessions[0]?.entries).toHaveLength(2);
    expect(mirror.sessions[0]?.history_count).toBe(2);
    expect(mirror.sessions[0]?.entries[0]).toEqual({
      role: "user",
      content: "你好",
      timestamp: "2026-11-30T10:00:00+08:00",
    });

    // 无变化：清单照报（窗口条数供控制台对账），但不再带条目
    await h.once();
    expect(h.client.mirrors).toHaveLength(2);
    const inventory = h.client.mirrors[1]!;
    expect(inventory.sessions[0]?.entries).toHaveLength(0);
    expect(inventory.sessions[0]?.history_count).toBe(2);
  });

  it("有新条目时只报增量", async () => {
    const h = harness();
    await h.once();
    expect(h.client.mirrors).toHaveLength(1);

    h.history.push({ role: "user", content: "再看看", timestamp: "2026-11-30T10:01:00+08:00" });
    await h.once();
    expect(h.client.mirrors).toHaveLength(2);
    const second = h.client.mirrors[1]!;
    expect(second.sessions[0]?.entries).toHaveLength(1);
    expect(second.sessions[0]?.entries[0]?.content).toBe("再看看");
  });

  it("丢游标重报：历史整段重报，不抛错（控制台按内容去重）", async () => {
    const h = harness();
    await h.once();
    expect(h.client.mirrors).toHaveLength(1);
    // 模拟游标文件丢失：删掉状态文件后重建周期
    rmSync(join(dir, "state", "session-mirror.json"), { force: true });
    const tokens = createFeishuTokenProvider({ fetchImpl: h.fetchImpl, ttlMs: 60_000 });
    const cycle = createSessionMirrorCycle({
      client: h.client,
      configs: [configPath()],
      stateDir: dir,
      tokens,
      fetchImpl: h.fetchImpl,
      historyLimit: 50,
    });
    await cycle.once();
    expect(h.client.mirrors).toHaveLength(2);
    // 重新报了整段历史
    expect(h.client.mirrors[1]!.sessions[0]?.entries).toHaveLength(2);
  });

  it("飞书群里的机器人图片被下载并上报，且按 messageId 去重", async () => {
    const h = harness();
    h.feishuMessages.push({
      message_id: "om_1",
      msg_type: "image",
      create_time: "1764470400000",
      sender: { id: "ou_bot", id_type: "open_id", sender_type: "app" },
      body: { content: JSON.stringify({ image_key: "img_v2_1" }) },
    });
    await h.once();
    expect(h.client.mirrors).toHaveLength(1);
    const attachments = h.client.mirrors[0]!.sessions[0]!.attachments;
    expect(attachments).toHaveLength(1);
    expect(attachments[0]?.message_id).toBe("om_1");
    expect(attachments[0]?.kind).toBe("image");
    expect(attachments[0]?.name).toBe("shot.png");
    expect(attachments[0]?.mime).toBe("image/png");
    expect(attachments[0]?.data_base64).toBe(Buffer.from([1, 2, 3]).toString("base64"));

    // 第二轮：同一消息不重报
    await h.once();
    expect(h.client.mirrors).toHaveLength(2);
    expect(h.client.mirrors[1]!.sessions[0]!.attachments).toHaveLength(0);
  });

  it("控制台回 backfill 时重置历史游标：下轮整窗重推，附件游标保留", async () => {
    const h = harness();
    h.feishuMessages.push({
      message_id: "om_bf",
      msg_type: "image",
      create_time: "1764470400000",
      sender: { id: "ou_bot", id_type: "open_id", sender_type: "app" },
      body: { content: JSON.stringify({ image_key: "img_v2_bf" }) },
    });
    await h.once();
    expect(h.client.mirrors).toHaveLength(1);
    // 控制台说自己缺头部历史：本轮仍是清单上报，应答到达后历史游标被重置
    h.client.backfill = ["feishu:oc_chat1:ou_me"];
    await h.once();
    expect(h.client.mirrors).toHaveLength(2);
    expect(h.client.mirrors[1]!.sessions[0]?.entries).toHaveLength(0);
    h.client.backfill = [];
    // 下轮：游标已重置，历史整窗重推（附件游标保留，不重下）
    await h.once();
    expect(h.client.mirrors).toHaveLength(3);
    const pushed = h.client.mirrors[2]!;
    expect(pushed.sessions[0]?.entries).toHaveLength(2);
    expect(pushed.sessions[0]?.history_count).toBe(2);
    expect(pushed.sessions[0]?.attachments).toHaveLength(0);
    // 再下一轮恢复只报清单
    await h.once();
    expect(h.client.mirrors).toHaveLength(4);
    expect(h.client.mirrors[3]!.sessions[0]?.entries).toHaveLength(0);
  });

  it("人在群里发的消息不算镜像内容", async () => {
    const h = harness();
    h.feishuMessages.push({
      message_id: "om_u",
      msg_type: "image",
      create_time: "1764470400000",
      sender: { id: "ou_me", id_type: "open_id", sender_type: "user" },
      body: { content: JSON.stringify({ image_key: "img_v2_u" }) },
    });
    await h.once();
    expect(h.client.mirrors[0]!.sessions[0]!.attachments).toHaveLength(0);
  });

  it("飞书权限不足时跳过富媒体，历史照常上报", async () => {
    const h = harness({ feishuError: { code: 99991672, msg: "no permission" } });
    await h.once();
    expect(h.client.mirrors).toHaveLength(1);
    expect(h.client.mirrors[0]!.sessions[0]!.entries).toHaveLength(2);
    expect(h.client.mirrors[0]!.sessions[0]!.attachments).toHaveLength(0);
  });

  it("本机没开 management 端口时整轮静默跳过", async () => {
    writeFileSync(configPath(), "[webhook]\n  port = 9111\n");
    const h = harness();
    await h.once();
    expect(h.client.mirrors).toHaveLength(0);
  });
});
