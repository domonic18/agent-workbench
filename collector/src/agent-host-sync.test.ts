import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mountHostCycle } from "./agent-host-sync.js";
import { waitFor } from "./agent-host/acp-backend.harness.js";
import {
  FakeConsole,
  agentInfo,
  configOf,
  makeCycle,
  messageItem,
  silentLogger,
} from "./agent-host-sync.harness.js";

describe("宿主会话同步轮次", () => {
  it("拉取 → 对齐清单 → 逐项执行并回执;失败项截断对应轮次;tick 上报帧批", async () => {
    const h = makeCycle();
    h.client.pulled = {
      agents: [agentInfo()],
      items: [
        messageItem(11, "run_1", "你好"),
        { ...messageItem(12, "run_x", "越界"), stream_key: "console:other:u" },
      ],
    };
    await h.cycle.once();

    expect(h.sent).toEqual(["你好"]);
    expect(h.attributed).toHaveLength(1);
    expect(h.attributed[0]!.project).toBe("proj");
    expect(h.client.statusPosts).toHaveLength(1);
    expect(h.client.ackCalls).toEqual([
      { id: 11, ok: true },
      { id: 12, ok: false, error: "本机未持有该宿主会话" },
    ]);
    expect(h.client.abortCalls).toEqual([
      { agent_id: "ag_1", stream_key: "console:other:u", run_ids: ["run_x"] },
    ]);
    expect(h.client.eventPosts).toHaveLength(1);
    expect(h.client.eventPosts[0]!.frames.map((f) => [f.run_id, f.seq, f.event.kind])).toEqual([
      ["run_1", 0, "text_delta"],
      ["run_1", 1, "turn_outcome"],
    ]);
    h.cycle.stop();
  });

  it("回执失败被重派:已执行项不重复执行,只补回执", async () => {
    const h = makeCycle();
    h.client.pulled = { agents: [agentInfo()], items: [messageItem(21, "run_1", "你好")] };
    h.client.ackError = "控制台不可达";
    await h.cycle.once();
    expect(h.sent).toEqual(["你好"]);

    h.client.ackError = null;
    await h.cycle.once();
    expect(h.sent).toEqual(["你好"]);
    expect(h.client.ackCalls).toEqual([
      { id: 21, ok: true },
      { id: 21, ok: true },
    ]);
    const textFrames = h.client.eventPosts
      .flatMap((post) => post.frames)
      .filter((frame) => frame.event.kind === "text_delta");
    expect(textFrames).toHaveLength(1);
  });

  it("失败项被重派:不重复宣判截断,回执仍为失败", async () => {
    const h = makeCycle();
    h.client.pulled = {
      agents: [agentInfo()],
      items: [{ ...messageItem(31, "run_x", "越界"), stream_key: "console:other:u" }],
    };
    h.client.ackError = "控制台不可达";
    await h.cycle.once();
    expect(h.client.abortCalls).toHaveLength(1);

    h.client.ackError = null;
    await h.cycle.once();
    expect(h.client.ackCalls).toEqual([
      { id: 31, ok: false, error: "本机未持有该宿主会话" },
      { id: 31, ok: false, error: "本机未持有该宿主会话" },
    ]);
    expect(h.client.abortCalls).toHaveLength(1);
  });

  it("帧批上报失败留缓冲重试;拉取失败仍 tick 送出缓冲,不产生回执", async () => {
    const h = makeCycle();
    h.client.pulled = { agents: [agentInfo()], items: [messageItem(41, "run_1", "第一轮")] };
    h.client.eventError = "上报失败";
    await h.cycle.once();
    expect(h.client.eventPosts).toHaveLength(0);
    expect(h.client.ackCalls).toEqual([{ id: 41, ok: true }]);

    h.client.eventError = null;
    h.client.pullError = "控制台不可达";
    await h.cycle.once();
    expect(h.client.eventPosts).toHaveLength(1);
    expect(h.client.eventPosts[0]!.frames.map((f) => f.event.kind)).toEqual([
      "text_delta",
      "turn_outcome",
    ]);
    expect(h.client.ackCalls).toHaveLength(1);
  });
});

describe("宿主原生会话目录请求", () => {
  it("按 request_id 列举并回传目录;列举失败/缺目录/缺列举器均回执 error", async () => {
    const calls: Array<{ requestId: string; backend: string; cwd: string }> = [];
    const h = makeCycle({
      listCatalog: async (request, cwd) => {
        calls.push({ requestId: request.request_id, backend: request.backend, cwd });
        if (request.request_id === "bad") {
          throw new Error("列举超时");
        }
        return [{ session_id: "s1", title: "旧会话", cwd, updated_at: 1 }];
      },
    });
    h.client.pulled = {
      agents: [agentInfo()],
      items: [],
      catalog_requests: [
        { request_id: "ok", agent_id: "ag_1", backend: "acp:gemini" },
        { request_id: "bad", agent_id: "ag_1", backend: "acp:gemini" },
        { request_id: "noproj", agent_id: "ag_x", backend: "acp:gemini" },
      ],
    };
    await h.cycle.once();
    await waitFor(() => h.client.catalogPosts.length >= 3, "目录回传");
    const byId = new Map(h.client.catalogPosts.map((post) => [post.request_id, post]));
    expect(byId.get("ok")).toEqual({
      request_id: "ok",
      backend: "acp:gemini",
      entries: [{ session_id: "s1", title: "旧会话", cwd: "/work/proj", updated_at: 1 }],
    });
    expect(byId.get("bad")).toEqual({
      request_id: "bad",
      backend: "acp:gemini",
      entries: [],
      error: "列举超时",
    });
    expect(byId.get("noproj")).toEqual({
      request_id: "noproj",
      backend: "acp:gemini",
      entries: [],
      error: "无法解析该 Agent 的本机工作目录",
    });
    expect(calls).toEqual([
      { requestId: "ok", backend: "acp:gemini", cwd: "/work/proj" },
      { requestId: "bad", backend: "acp:gemini", cwd: "/work/proj" },
    ]);

    const noLister = makeCycle();
    noLister.client.pulled = {
      agents: [agentInfo()],
      items: [],
      catalog_requests: [{ request_id: "none", agent_id: "ag_1", backend: "acp:gemini" }],
    };
    await noLister.cycle.once();
    await waitFor(() => noLister.client.catalogPosts.length >= 1, "缺列举器回执");
    expect(noLister.client.catalogPosts[0]).toEqual({
      request_id: "none",
      backend: "acp:gemini",
      entries: [],
      error: "本机未挂载原生会话列举",
    });
  });

  it("目录回传失败被重派:命中缓存只补发,不重起后端列举", async () => {
    let calls = 0;
    const h = makeCycle({
      listCatalog: async (_request, cwd) => {
        calls += 1;
        return [{ session_id: "s1", title: "", cwd, updated_at: 2 }];
      },
    });
    h.client.pulled = {
      agents: [agentInfo()],
      items: [],
      catalog_requests: [{ request_id: "r1", agent_id: "ag_1", backend: "acp:pi" }],
    };
    h.client.catalogError = "控制台不可达";
    await h.cycle.once();
    await waitFor(() => calls === 1, "首次列举");
    expect(h.client.catalogPosts).toHaveLength(0);

    h.client.catalogError = null;
    await h.cycle.once();
    await waitFor(() => h.client.catalogPosts.length >= 1, "补发目录");
    expect(calls).toBe(1);
    expect(h.client.catalogPosts).toEqual([
      {
        request_id: "r1",
        backend: "acp:pi",
        entries: [{ session_id: "s1", title: "", cwd: "/work/proj", updated_at: 2 }],
      },
    ]);
  });
});

describe("宿主模块挂载门控", () => {
  it("AW_HOST_MS=0 或找不到任何后端不挂载;正常返回周期与已解析后端路径", () => {
    const dir = mkdtempSync(join(tmpdir(), "aw-host-mount-"));
    try {
      const claudePath = join(dir, "claude");
      const codexPath = join(dir, "codex");
      writeFileSync(claudePath, "#!/bin/sh\n", "utf8");
      chmodSync(claudePath, 0o755);
      writeFileSync(codexPath, "#!/bin/sh\n", "utf8");
      chmodSync(codexPath, 0o755);
      const base = {
        client: new FakeConsole(),
        cwdOf: () => "/work/proj",
        attributeSession: () => undefined,
        logger: silentLogger,
        now: () => 1,
      };
      expect(
        mountHostCycle({ ...base, config: configOf({ hostMs: 0, hostClaude: claudePath }) }),
      ).toBeNull();
      expect(
        mountHostCycle({
          ...base,
          config: configOf({ hostMs: 2_000, hostClaude: join(dir, "missing") }),
        }),
      ).toBeNull();

      const mounted = mountHostCycle({
        ...base,
        config: configOf({ hostMs: 2_000, hostClaude: claudePath }),
      });
      expect(mounted?.backends).toEqual({ claude: claudePath });
      expect(typeof mounted?.cycle.once).toBe("function");
      mounted?.cycle.stop();

      const codexOnly = mountHostCycle({
        ...base,
        config: configOf({
          hostMs: 2_000,
          hostClaude: join(dir, "missing"),
          hostCodex: codexPath,
        }),
      });
      expect(codexOnly?.backends).toEqual({ codex: codexPath });
      codexOnly?.cycle.stop();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
