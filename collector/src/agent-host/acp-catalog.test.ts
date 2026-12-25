import { chmodSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createAcpBackendHarness,
  type AcpBackendHarness,
} from "./acp-backend.harness.js";
import { listAcpSessions } from "./acp-catalog.js";
import { createHostCatalogLister } from "./registry.js";

const LIST_CAPS = JSON.stringify({ sessionCapabilities: { list: {} } });

describe("ACP 原生会话目录列举", () => {
  let h: AcpBackendHarness;

  beforeEach(() => {
    h = createAcpBackendHarness();
  });

  afterEach(() => {
    h.cleanup();
  });

  function list(options: { timeoutMs?: number } = {}) {
    return listAcpSessions({
      command: h.scriptPath,
      args: ["--acp"],
      cwd: h.dir,
      ...options,
    });
  }

  it("按页列举并归一化:去重会话 id,带 cursor 翻页直到收口", async () => {
    h.setEnv({
      FAKE_ACP_CAPS: LIST_CAPS,
      FAKE_ACP_LIST: JSON.stringify([
        {
          sessions: [
            {
              sessionId: "s1",
              title: " 修 bug ",
              cwd: h.dir,
              updatedAt: "2026-12-25T00:00:00.000Z",
            },
            { sessionId: "s1", title: "重复" },
            { title: "缺 id" },
          ],
          nextCursor: "c2",
        },
        {
          sessions: [{ sessionId: "s2", updatedAt: 1234 }],
        },
      ]),
    });
    const entries = await list();
    expect(entries).toEqual([
      {
        session_id: "s1",
        title: "修 bug",
        cwd: h.dir,
        updated_at: Date.parse("2026-12-25T00:00:00.000Z"),
      },
      { session_id: "s2", title: "", cwd: "", updated_at: 1234 },
    ]);
    expect(h.logEntries()[0]).toMatchObject({
      argv: ["--acp"],
      cwd: realpathSync(h.dir),
    });
    const lists = h.stdinLines().filter((line) => line.method === "session/list");
    expect(lists).toEqual([
      { jsonrpc: "2.0", id: 2, method: "session/list", params: { cwd: h.dir } },
      { jsonrpc: "2.0", id: 3, method: "session/list", params: { cwd: h.dir, cursor: "c2" } },
    ]);
  });

  it("cursor 原地打转时停止翻页,不无限请求", async () => {
    h.setEnv({
      FAKE_ACP_CAPS: LIST_CAPS,
      FAKE_ACP_LIST: JSON.stringify([
        { sessions: [{ sessionId: "s1" }], nextCursor: "c1" },
        { sessions: [], nextCursor: "c1" },
      ]),
    });
    const entries = await list();
    expect(entries.map((entry) => entry.session_id)).toEqual(["s1"]);
  });

  it("后端不宣告 sessionCapabilities.list 时拒绝列举", async () => {
    h.setEnv({ FAKE_ACP_CAPS: "{}" });
    await expect(list()).rejects.toThrow("该后端不支持列出原生会话");
  });

  it("session/list 报错与 initialize 报错原样上抛", async () => {
    h.setEnv({ FAKE_ACP_CAPS: LIST_CAPS, FAKE_ACP_LIST_ERROR: "列举被拒" });
    await expect(list()).rejects.toThrow("列举被拒");

    h.setEnv({ FAKE_ACP_CAPS: "{}", FAKE_ACP_LIST_ERROR: undefined, FAKE_ACP_INIT_ERROR: "初始化被拒" });
    await expect(list()).rejects.toThrow("初始化被拒");
  });

  it("超时与无法启动给出明确错误", async () => {
    const slow = join(h.dir, "slow-acp");
    writeFileSync(slow, "#!/bin/sh\nexec sleep 5\n", "utf8");
    chmodSync(slow, 0o755);
    await expect(
      listAcpSessions({ command: slow, args: [], cwd: h.dir, timeoutMs: 80 }),
    ).rejects.toThrow("列举原生会话超时");

    await expect(
      listAcpSessions({ command: join(h.dir, "missing-acp"), args: [], cwd: h.dir }),
    ).rejects.toThrow("无法启动 ACP 后端");
  });

  it("注册表列举器:仅 ACP 预设可列举,未配置的命令报错", async () => {
    h.setEnv({ FAKE_ACP_CAPS: LIST_CAPS });
    const lister = createHostCatalogLister({
      acp: { gemini: { command: h.scriptPath, args: ["--acp"] } },
    });
    const entries = await lister(
      { request_id: "r1", agent_id: "ag_1", backend: "acp:gemini" },
      h.dir,
    );
    expect(entries).toEqual([]);

    await expect(
      lister({ request_id: "r2", agent_id: "ag_1", backend: "claude" }, h.dir),
    ).rejects.toThrow("该后端不支持列出原生会话");
    await expect(
      lister({ request_id: "r3", agent_id: "ag_1", backend: "acp:qwen" }, h.dir),
    ).rejects.toThrow("本机未配置后端 acp:qwen");
  });
});
