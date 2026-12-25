import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildAttributionIndex } from "./attribution.js";
import type { CollectorConfig } from "./config.js";
import { createHeartbeatCycle } from "./cycles.js";
import { createDaemon } from "./daemon.js";
import { DispatchStatusTracker } from "./dispatch-status.js";
import { classifyStream, listSessionFiles } from "./sessions.js";
import type { BatchRequest, ConsoleClient } from "./http.js";
import { acquireLock, LockHeldError } from "./lock.js";
import { createLogger } from "./log.js";
import { Spool } from "./spool.js";
import { emptyState } from "./state.js";
import type {
  PullConfigResponse,
  SessionInjectionPullResponse,
} from "../../src/shared/aw-node-wire.js";

const UUID = "11111111-2222-3333-4444-555555555555";
const AT = "2026-10-29T06:20:06.481Z";

class FakeClient implements ConsoleClient {
  batches: BatchRequest[] = [];
  heartbeats: Record<string, unknown>[] = [];
  discoveryReports: unknown[] = [];
  acks: Array<Array<{ agent_id: string; config_version: number }>> = [];
  pull: PullConfigResponse = { config_status: "effective", agents: [] };

  async postBatch(request: BatchRequest): Promise<{ acked_seq: number }> {
    this.batches.push(request);
    return { acked_seq: request.batch.at(-1)?.seq ?? 0 };
  }

  async postHeartbeat(
    payload: Record<string, unknown>,
  ): Promise<{ ok: boolean; projects: string[] }> {
    this.heartbeats.push(payload);
    return { ok: true, projects: ["proj"] };
  }

  async postRunEnd(): Promise<{ run_id: string | null }> {
    return { run_id: null };
  }

  async getProjects(): Promise<string[]> {
    return ["proj"];
  }

  async healthz(): Promise<boolean> {
    return true;
  }

  async postDiscovery(report: unknown): Promise<{ ok: boolean; received_at: number }> {
    this.discoveryReports.push(report);
    return { ok: true, received_at: 0 };
  }

  async pullConfig(): Promise<PullConfigResponse> {
    return this.pull;
  }

  async ackConfig(acks: Array<{ agent_id: string; config_version: number }>) {
    this.acks.push(acks);
    return { ok: true, config_status: "effective", acked: acks.map((a) => a.agent_id) };
  }

  async postSessionMirror(): Promise<{ ok: boolean; sessions: number; backfill: string[] }> {
    return { ok: true, sessions: 0, backfill: [] };
  }

  async pullSessionInjections(): Promise<SessionInjectionPullResponse> {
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

function configOf(stateDir: string, claudeDir: string, ccConnectDir: string): CollectorConfig {
  return {
    ingestUrl: "http://127.0.0.1:8787/api/ingest",
    baseUrl: "http://127.0.0.1:8787",
    collectorId: "macmini-01",
    secret: "secret",
    registeredProjects: ["proj"],
    stateDir,
    claudeDir,
    ccConnectDir,
    // 测试不读真机 cc-connect 配置;发现扫描指向不存在的路径返回空报告
    ccConnectConfigs: [join(stateDir, "cc-connect-none.toml")],
    claudeJsonPath: join(stateDir, "claude.json"),
    extraProjects: [],
    pollMs: 1_000,
    heartbeatMs: 60_000,
    discoveryMs: 300_000,
    configSyncMs: 60_000,
    dispatchMs: 0,
    hostMs: 0,
    hostIdleMs: 30 * 60_000,
    hostClaude: null,
    hostCodex: null,
    hostAcp: [],
    mirrorMs: 0,
    sessionTimeoutMs: 30 * 60_000,
    dispatchModel: null,
    dispatchClaude: null,
    busySessionWindowMs: 15 * 60_000,
    maxMachineSessions: 2,
    dispatchBackoffRounds: 5,
    batchMaxItems: 8,
    batchMax: 500,
    backfill: "all",
    spoolMaxBytes: 512 * 1024 * 1024,
    requestTimeoutMs: 5_000,
    collectorVersion: "0.3.1",
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("waitFor 超时");
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("采集循环", () => {
  let root: string;
  let config: CollectorConfig;
  let client: FakeClient;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "aw-daemon-"));
    const claudeDir = join(root, "claude");
    const ccConnectDir = join(root, "cc");
    mkdirSync(join(claudeDir, "projects", "-tmp-project"), { recursive: true });
    mkdirSync(join(ccConnectDir, "sessions"), { recursive: true });
    writeFileSync(
      join(ccConnectDir, "sessions", "proj_1234abcd.json"),
      JSON.stringify({ sessions: { s1: { agent_session_id: UUID } } }),
    );
    writeFileSync(
      join(claudeDir, "projects", "-tmp-project", `${UUID}.jsonl`),
      `${JSON.stringify({
        type: "user",
        timestamp: AT,
        message: { role: "user", content: "做一下" },
      })}\n${JSON.stringify({
        type: "assistant",
        timestamp: AT,
        message: {
          model: "claude-sonnet-4-6",
          content: [{ type: "text", text: "好的" }],
          usage: {
            input_tokens: 10,
            output_tokens: 2,
            cache_read_input_tokens: 3,
            cache_creation_input_tokens: 4,
          },
        },
      })}\n`,
    );
    config = configOf(join(root, "state"), claudeDir, ccConnectDir);
    client = new FakeClient();
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("归因成功的流按批次推送并在 ACK 后清空 spool", async () => {
    const daemon = createDaemon({
      config,
      client,
      logger: createLogger({ level: "error", sink: () => {} }),
    });
    await daemon.runOnce();

    expect(client.batches).toHaveLength(1);
    const batch = client.batches[0]!;
    expect(batch.collector_id).toBe("macmini-01");
    expect(batch.agent_project).toBe("proj");
    expect(batch.stream_id).toBe(`claude-session:${UUID}`);
    expect(batch.batch.map((item) => item.kind)).toEqual([
      "user_message",
      "assistant_message",
      "token_usage",
    ]);
    expect(batch.batch[2]?.payload).toMatchObject({
      model: "claude-sonnet-4-6",
      input_tokens: 10,
      cache_read_tokens: 3,
      cache_creation_tokens: 4,
    });

    await daemon.runOnce();
    expect(client.batches).toHaveLength(1);
  });

  it("未登记项目只落 spool,不推送", async () => {
    config = { ...config, registeredProjects: ["other"] };
    const daemon = createDaemon({
      config,
      client,
      logger: createLogger({ level: "error", sink: () => {} }),
    });
    await daemon.runOnce();
    await daemon.runOnce();
    expect(client.batches).toHaveLength(0);
  });

  it("会话文件按 uuid 枚举,忽略子目录与非 uuid 文件", () => {
    const files = listSessionFiles(config.claudeDir);
    expect(files.map((file) => file.sessionId)).toEqual([UUID]);
  });

  it("归因档位:未命中 / 多项目 / 未登记 / 正常", () => {
    const index = buildAttributionIndex(
      new Map([
        ["hit", new Set(["proj"])],
        ["multi", new Set(["proj", "other"])],
        ["unregistered", new Set(["unknown"])],
      ]),
    );
    const registered = new Set(["proj"]);
    expect(classifyStream(index, "none", registered)).toEqual({
      status: "unattributed",
      project: null,
    });
    expect(classifyStream(index, "multi", registered)).toEqual({
      status: "ambiguous",
      project: null,
    });
    expect(classifyStream(index, "unregistered", registered)).toEqual({
      status: "unregistered",
      project: "unknown",
    });
    expect(classifyStream(index, "hit", registered)).toEqual({
      status: "ok",
      project: "proj",
    });
  });

  it("调度默认关闭(AW_DISPATCH_MS=0)时不挂载", async () => {
    const logs: string[] = [];
    const daemon = createDaemon({
      config,
      client,
      logger: createLogger({ level: "info", sink: (line) => logs.push(line) }),
    });
    const started = daemon.start();
    await new Promise((resolve) => setTimeout(resolve, 50));
    daemon.stop();
    await started;

    expect(logs.some((line) => line.includes("调度模块已挂载"))).toBe(false);
  });

  it("调度开启且 claude 路径可解析时挂载调度模块", async () => {
    const claude = join(root, "claude-bin");
    writeFileSync(claude, "#!/bin/sh\n");
    const logs: string[] = [];
    const daemon = createDaemon({
      config: { ...config, dispatchMs: 60_000, dispatchClaude: claude },
      client,
      logger: createLogger({ level: "info", sink: (line) => logs.push(line) }),
    });
    const started = daemon.start();
    await new Promise((resolve) => setTimeout(resolve, 50));
    daemon.stop();
    await started;

    expect(logs.some((line) => line.includes("调度模块已挂载"))).toBe(true);
  });

  it("心跳活跃流:扫描读到新字节的流在下一跳上报,无新字节后回落为空", async () => {
    const daemon = createDaemon({
      config: { ...config, pollMs: 5, heartbeatMs: 10 },
      client,
      logger: createLogger({ level: "error", sink: () => {} }),
    });
    const started = daemon.start();
    try {
      const active = (beat: Record<string, unknown>): string[] =>
        Array.isArray(beat.active_streams) ? (beat.active_streams as string[]) : [];
      const sawActive = () =>
        client.heartbeats.some((beat) => active(beat).includes(`claude-session:${UUID}`));
      const drained = () =>
        client.heartbeats.length > 0 && active(client.heartbeats.at(-1)!).length === 0;
      // 等确定性状态:先有某一跳携带活跃流,之后又一跳回落为空。
      // 不依赖固定 sleep 与「最后一跳」的墙钟时序,规避负载下定时器堆积导致的偶发失败。
      await waitFor(() => sawActive() && drained());

      // 首批扫描读到两行新字节 → 后续某一跳携带该活跃流
      expect(sawActive()).toBe(true);
      // 之后没有新字节,活跃流已排水回落为空
      expect(active(client.heartbeats.at(-1)!)).toEqual([]);
      // 心跳回报采集器版本,控制台据此展示运行版本与升级提示
      expect(
        client.heartbeats.every((beat) => beat.collector_version === config.collectorVersion),
      ).toBe(true);
    } finally {
      daemon.stop();
      await started;
    }
  });
});

describe("发现与配置同步周期", () => {
  let root: string;
  let config: CollectorConfig;
  let client: FakeClient;
  const logger = createLogger({ level: "error", sink: () => {} });

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "aw-node-cycle-"));
    config = configOf(join(root, "state"), join(root, "claude"), join(root, "cc"));
    client = new FakeClient();
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("发现结果有变化才上报,内容不变不重复发;配置轮换写入 claude.json 并 ACK", async () => {
    // 发现扫描指向真实结构的 TOML
    const tomlPath = join(root, "cc-connect.toml");
    writeFileSync(
      tomlPath,
      '[[projects]]\nname = "proj"\n[projects.agent.options]\nwork_dir = "/w/proj"\n',
    );
    config = { ...config, ccConnectConfigs: [tomlPath] };
    client.pull = {
      config_status: "delivered",
      agents: [
        {
          agent_id: "agt_1",
          key: "proj",
          project: "proj",
          config_version: 1,
          rotated: true,
          secret: "sec-1",
          mcp: { endpoint: "/mcp" },
        },
      ],
    };

    const daemon = createDaemon({ config, client, logger });
    // start 常驻不返回:先让一轮启动周期跑完(心跳/发现/配置同步都是微任务),
    // 再 stop 解除 start 内部的 stopped 等待
    const started = daemon.start();
    await new Promise((resolve) => setTimeout(resolve, 50));
    daemon.stop();
    await started;

    // start 内 discoveryOnce + configSyncCycle 各执行过一轮:
    // 第二轮周期不 start,只验证已发生的一轮效果
    expect(client.discoveryReports).toHaveLength(1);
    expect(client.discoveryReports[0]).toMatchObject({
      projects: [{ name: "proj", cwd: "/w/proj" }],
    });
    expect(client.acks).toEqual([[{ agent_id: "agt_1", config_version: 1 }]]);
    const doc = JSON.parse(readFileSync(join(root, "state", "claude.json"), "utf8"));
    expect(doc.projects["/w/proj"].mcpServers["aw-console"].headers.authorization).toBe(
      "Bearer agt_1.sec-1",
    );
  });

  it("第二个实例拿不到锁:start 直接失败,不产生任何推送", async () => {
    // 用真实存活且非自身的 pid 占锁(daemon 侧探测走 process.kill,pid 1 返回 EPERM 判活)
    const held = acquireLock(config.stateDir, { pid: 1 });
    try {
      const daemon = createDaemon({ config, client, logger });
      await expect(daemon.start()).rejects.toThrow(LockHeldError);
      expect(client.batches).toHaveLength(0);
    } finally {
      held.release();
    }
  });
});

describe("心跳派发状态快照(M3.12)", () => {
  it("被挡项目随心跳携带 dispatch 数组,空快照省略字段", async () => {
    const root = mkdtempSync(join(tmpdir(), "aw-heartbeat-"));
    try {
      mkdirSync(join(root, "spool"), { recursive: true });
      const status = new DispatchStatusTracker(() => 1_700_000_000_000);
      status.recordHold("proj-a", "cwd_missing", 2);
      const client = new FakeClient();
      const cycle = createHeartbeatCycle({
        client,
        spool: new Spool(join(root, "spool"), 1024 * 1024),
        state: emptyState(),
        registered: new Set(),
        startedAt: 0,
        logger: createLogger({ level: "error", sink: () => {} }),
        now: () => 60_000,
        activeStreams: () => [],
        collectorVersion: "0.4.0",
        dispatchStatus: status,
      });

      await cycle.once();
      expect(client.heartbeats.at(-1)!.dispatch).toEqual([
        { project: "proj-a", pending: 2, hold: "cwd_missing", since_ts: 1_700_000_000_000 },
      ]);

      status.clear("proj-a");
      await cycle.once();
      expect(client.heartbeats.at(-1)!.dispatch).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
