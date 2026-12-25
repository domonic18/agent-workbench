import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionInjectionAckRequest, SessionInjectionItem } from "../../src/shared/aw-node-wire.js";
import type { ConsoleClient } from "./http.js";
import { createSessionInjectCycle } from "./session-inject.js";

/**
 * 注入周期用例：假控制台队列 + 假 webhook，断言投递与回执的对应关系。
 *
 * 关键断言：silent=true 不进飞书群、失败按条回执不连带、ack 失败不改判成功投递。
 */

const CONFIG_TOML = `
[webhook]
  enabled = true
  port = 9111
  token = "hook-token"
  path = "/hook"
`;

const PLAIN_TOML = `
[management]
  enabled = true
  port = 9820
  token = "mgmt-token"
`;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

class FakeConsole implements ConsoleClient {
  projects: string[] = ["invest"];
  pending: SessionInjectionItem[] = [];
  acks: SessionInjectionAckRequest[] = [];
  /** ack 抛错时置为错误消息 */
  ackError: string | null = null;

  async postBatch(): Promise<never> {
    throw new Error("unused");
  }
  async postHeartbeat(): Promise<{ ok: boolean; projects: string[] }> {
    return { ok: true, projects: [] };
  }
  async getProjects(): Promise<string[]> {
    return this.projects;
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
  async postSessionMirror(): Promise<{ ok: boolean; sessions: number; backfill: string[] }> {
    return { ok: true, sessions: 0, backfill: [] };
  }
  async pullSessionInjections(projects: string[]): Promise<{ items: SessionInjectionItem[] }> {
    this.pulledWith = projects;
    return { items: this.pending };
  }
  async ackSessionInjection(request: SessionInjectionAckRequest): Promise<{ ok: boolean }> {
    if (this.ackError !== null) {
      throw new Error(this.ackError);
    }
    this.acks.push(request);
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
  pulledWith: string[] | null = null;
}

interface Hook {
  url: string;
  token: string | null;
  body: unknown;
}

function harness(options: { toml?: string; /** 前 N 次 hook 调用返回失败 */ hookFailures?: number } = {}): {
  client: FakeConsole;
  hooks: Hook[];
  once(): Promise<void>;
} {
  const dir = mkdtempSync(join(tmpdir(), "aw-inject-"));
  const configPath = join(dir, "config.toml");
  writeFileSync(configPath, options.toml ?? CONFIG_TOML);

  const hooks: Hook[] = [];
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "http://127.0.0.1:9111/hook") {
      const auth = init?.headers && typeof init.headers === "object"
        ? (init.headers as Record<string, string>).authorization
        : undefined;
      hooks.push({
        url,
        token: auth?.startsWith("Bearer ") ? auth.slice(7) : null,
        body: JSON.parse(String(init?.body)),
      });
      if (hooks.length <= (options.hookFailures ?? 0)) {
        return jsonResponse({ error: "boom" }, 500);
      }
      return jsonResponse({ status: "accepted", event: "webhook" });
    }
    throw new Error(`unexpected fetch: ${url}`);
  }) as unknown as typeof fetch;

  const client = new FakeConsole();
  const cycle = createSessionInjectCycle({
    client,
    configs: [configPath],
    fetchImpl,
  });
  return {
    client,
    hooks,
    once: () => cycle.once(),
  };
}

describe("控制台注入执行周期", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "aw-inject-case-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("拉取待注入并调本机 webhook,回执 sent", async () => {
    const h = harness();
    h.client.pending = [
      {
        id: 7,
        stream_key: "feishu:oc_1:ou_1",
        project: "invest",
        session_key: "feishu:oc_1:ou_1",
        content: "控制台问一句",
      },
    ];
    await h.once();

    // 拉取带上本机项目清单（控制台按归属过滤,多报不冒领）
    expect(h.client.pulledWith).toEqual(["invest"]);
    expect(h.hooks).toHaveLength(1);
    expect(h.hooks[0]).toMatchObject({ token: "hook-token" });
    expect(h.hooks[0]!.body).toEqual({
      project: "invest",
      session_key: "feishu:oc_1:ou_1",
      prompt: "控制台问一句",
      silent: true,
    });
    expect(h.client.acks).toEqual([{ id: 7, ok: true }]);
  });

  it("webhook 失败按条回执 failed,不影响其余投递", async () => {
    const h = harness({ hookFailures: 1 });
    h.client.pending = [
      {
        id: 1,
        stream_key: "feishu:oc_1:ou_1",
        project: "invest",
        session_key: "feishu:oc_1:ou_1",
        content: "第一条",
      },
      {
        id: 2,
        stream_key: "feishu:oc_2:ou_2",
        project: "invest",
        session_key: "feishu:oc_2:ou_2",
        content: "第二条",
      },
    ];
    await h.once();

    expect(h.client.acks).toHaveLength(2);
    expect(h.client.acks[0]).toMatchObject({ id: 1, ok: false });
    expect(String(h.client.acks[0]?.error)).toContain("HTTP 500");
    expect(h.client.acks[1]).toEqual({ id: 2, ok: true });
  });

  it("投递成功但回执失败:不改判,控制台重派由镜像去重", async () => {
    const h = harness();
    h.client.ackError = "控制台不可达";
    h.client.pending = [
      {
        id: 3,
        stream_key: "feishu:oc_1:ou_1",
        project: "invest",
        session_key: "feishu:oc_1:ou_1",
        content: "在吗",
      },
    ];
    await h.once();

    expect(h.hooks).toHaveLength(1);
    expect(h.client.acks).toHaveLength(0);
  });

  it("未开 webhook 端点时不拉取", async () => {
    const h = harness({ toml: PLAIN_TOML });
    await h.once();
    expect(h.client.pulledWith).toBeNull();
  });

  it("本机没有登记项目时不拉取", async () => {
    const h = harness();
    h.client.projects = [];
    await h.once();
    expect(h.client.pulledWith).toBeNull();
  });
});
