import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  COLLECTOR_VERSION,
  loadConfig,
  normalizeIngestUrl,
  parseBackfill,
  parseExtraProjects,
  parseHostedAcpConfig,
} from "./config.js";

describe("采集器配置", () => {
  it("版本号与 collector/package.json 一致,避免发布产物自报旧版本", () => {
    const pkg = JSON.parse(
      readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8"),
    ) as { version: string };
    expect(COLLECTOR_VERSION).toBe(pkg.version);
  });

  it("接受 base url 或完整 ingest url", () => {
    expect(normalizeIngestUrl("https://aw.example.com")).toEqual({
      ingestUrl: "https://aw.example.com/api/ingest",
      baseUrl: "https://aw.example.com",
    });
    expect(normalizeIngestUrl("https://aw.example.com/api/ingest/")).toEqual({
      ingestUrl: "https://aw.example.com/api/ingest",
      baseUrl: "https://aw.example.com",
    });
  });

  it("默认从文件末尾开始,显式开启才回读历史", () => {
    expect(parseBackfill(undefined)).toBe("none");
    expect(parseBackfill("1")).toBe("all");
    expect(() => parseBackfill("partial")).toThrow();
  });

  it("缺采集器身份时拒绝启动", () => {
    expect(() => loadConfig({ env: {} })).toThrow(/AW_COLLECTOR_ID/);
    expect(() => loadConfig({ env: { AW_COLLECTOR_ID: "m1" } })).toThrow(/AW_COLLECTOR_SECRET/);
  });

  it("解析项目列表与数值边界", () => {
    const config = loadConfig({
      env: {
        AW_COLLECTOR_ID: "m1",
        AW_COLLECTOR_SECRET: "s",
        AW_AGENT_PROJECTS: " a, b ,, ",
        AW_POLL_MS: "2000",
        AW_BATCH_MAX: "500",
        AW_BACKFILL: "all",
      },
    });
    expect(config.registeredProjects).toEqual(["a", "b"]);
    expect(config.pollMs).toBe(2_000);
    expect(config.batchMax).toBe(500);
    expect(config.backfill).toBe("all");
    expect(config.ingestUrl).toBe("http://127.0.0.1:8787/api/ingest");
  });

  it("非法数值直接报错", () => {
    expect(() =>
      loadConfig({
        env: { AW_COLLECTOR_ID: "m1", AW_COLLECTOR_SECRET: "s", AW_POLL_MS: "0" },
      }),
    ).toThrow(/AW_POLL_MS/);
    expect(() =>
      loadConfig({
        env: { AW_COLLECTOR_ID: "m1", AW_COLLECTOR_SECRET: "s", AW_BATCH_MAX: "501" },
      }),
    ).toThrow(/AW_BATCH_MAX/);
  });

  it("调度参数:默认开启 30s 轮询,AW_DISPATCH_MS=0 关闭", () => {
    const base = { AW_COLLECTOR_ID: "m1", AW_COLLECTOR_SECRET: "s" };
    const defaults = loadConfig({ env: base });
    expect(defaults.dispatchMs).toBe(30_000);
    expect(defaults.sessionTimeoutMs).toBe(30 * 60_000);
    expect(defaults.dispatchModel).toBeNull();
    expect(defaults.dispatchClaude).toBeNull();
    expect(defaults.hostCodex).toBeNull();

    const off = loadConfig({ env: { ...base, AW_DISPATCH_MS: "0" } });
    expect(off.dispatchMs).toBe(0);

    const tuned = loadConfig({
      env: {
        ...base,
        AW_DISPATCH_MS: "5000",
        AW_SESSION_TIMEOUT_MS: "600000",
        AW_DISPATCH_MODEL: "claude-sonnet-4-6",
        AW_DISPATCH_CLAUDE: "/opt/homebrew/bin/claude",
        AW_HOST_CODEX: "/opt/homebrew/bin/codex",
      },
    });
    expect(tuned.dispatchMs).toBe(5_000);
    expect(tuned.sessionTimeoutMs).toBe(600_000);
    expect(tuned.dispatchModel).toBe("claude-sonnet-4-6");
    expect(tuned.dispatchClaude).toBe("/opt/homebrew/bin/claude");
    expect(tuned.hostCodex).toBe("/opt/homebrew/bin/codex");
  });

  it("调度数值越界报错", () => {
    const base = { AW_COLLECTOR_ID: "m1", AW_COLLECTOR_SECRET: "s" };
    expect(() => loadConfig({ env: { ...base, AW_DISPATCH_MS: "-1" } })).toThrow(/AW_DISPATCH_MS/);
    expect(() =>
      loadConfig({ env: { ...base, AW_SESSION_TIMEOUT_MS: "1000" } }),
    ).toThrow(/AW_SESSION_TIMEOUT_MS/);
  });

  it("AW_HOST_ACP:合法数组归一化,非数组/坏 JSON 直接报错", () => {
    expect(parseHostedAcpConfig(undefined)).toEqual([]);
    expect(parseHostedAcpConfig("  ")).toEqual([]);
    expect(
      parseHostedAcpConfig(
        JSON.stringify([
          { key: "gemini", command: " /opt/bin/gemini ", args: ["--experimental-acp"] },
          { key: "custom", label: "自定义", command: "my-acp" },
          { key: "Bad Key", command: "x" },
          { key: "nocmd" },
        ]),
      ),
    ).toEqual([
      {
        key: "gemini",
        label: "gemini (ACP)",
        command: "/opt/bin/gemini",
        args: ["--experimental-acp"],
      },
      { key: "custom", label: "自定义", command: "my-acp", args: [] },
    ]);
    expect(() => parseHostedAcpConfig("{bad")).toThrow(/AW_HOST_ACP/);
    expect(() => parseHostedAcpConfig('{"key":"x"}')).toThrow(/AW_HOST_ACP/);
    const config = loadConfig({
      env: {
        AW_COLLECTOR_ID: "m1",
        AW_COLLECTOR_SECRET: "s",
        AW_HOST_ACP: JSON.stringify([{ key: "pi", command: "/opt/bin/pi-acp" }]),
      },
    });
    expect(config.hostAcp).toEqual([
      { key: "pi", label: "pi (ACP)", command: "/opt/bin/pi-acp", args: [] },
    ]);
  });

  it("AW_EXTRA_PROJECTS:逗号分隔 name=/绝对路径,未设置默认空", () => {
    expect(parseExtraProjects(undefined)).toEqual([]);
    expect(parseExtraProjects("  ")).toEqual([]);
    expect(
      parseExtraProjects(" acore-portal=/Users/x/Code/acore-portal , second=/w/s ,"),
    ).toEqual([
      { name: "acore-portal", cwd: "/Users/x/Code/acore-portal" },
      { name: "second", cwd: "/w/s" },
    ]);
  });

  it("AW_EXTRA_PROJECTS 格式非法直接报错,不静默丢弃", () => {
    expect(() => parseExtraProjects("no-equal-sign")).toThrow(/AW_EXTRA_PROJECTS/);
    expect(() => parseExtraProjects("p=relative/path")).toThrow(/AW_EXTRA_PROJECTS/);
    expect(() => parseExtraProjects("=/abs")).toThrow(/AW_EXTRA_PROJECTS/);
    expect(() => parseExtraProjects("p=")).toThrow(/AW_EXTRA_PROJECTS/);
  });
});
