import { describe, expect, it, vi } from "vitest";
import { evaluateGates, machineActiveCount } from "./gates.js";

function activity({ cwd = false, ids = [] } = {}) {
  return {
    cwdActive: () => cwd,
    activeSessionIds: new Set(ids),
  };
}

function deps(overrides = {}) {
  return {
    runningConversations: [],
    activity: activity(),
    probeDirty: vi.fn(async () => false),
    maxMachineSessions: 2,
    timeoutMs: 1000,
    warn: vi.fn(),
    ...overrides,
  };
}

describe("dispatch gates", () => {
  it("G1 skips when the same agent has a running conversation", async () => {
    const d = deps({
      runningConversations: [{ id: "c1", agentId: "claude-code", workspaceId: "w2", status: "running" }],
      activity: activity({ cwd: true }),
    });
    expect(await evaluateGates(d, { agentId: "claude-code", workspaceId: "w1", cwd: "/work/one" })).toBe("busy");
    expect(d.probeDirty).not.toHaveBeenCalled();
  });

  it("G2 holds when the workspace has a running conversation or an active cwd session", async () => {
    const running = deps({
      runningConversations: [{ id: "c1", agentId: "codex", workspaceId: "w1", status: "running" }],
    });
    expect(await evaluateGates(running, { agentId: "claude-code", workspaceId: "w1", cwd: "/work/one" })).toBe(
      "cwd_session_active",
    );
    const active = deps({ activity: activity({ cwd: true }) });
    expect(await evaluateGates(active, { agentId: "claude-code", workspaceId: "w1", cwd: "/work/one" })).toBe(
      "cwd_session_active",
    );
    expect(active.probeDirty).not.toHaveBeenCalled();
  });

  it("G3 holds a dirty worktree and warns but passes unknown probes", async () => {
    const dirty = deps({ probeDirty: vi.fn(async () => true) });
    expect(await evaluateGates(dirty, { agentId: "a", workspaceId: "w1", cwd: "/work/one" })).toBe("dirty_worktree");
    const unknown = deps({ probeDirty: vi.fn(async () => "unknown") });
    expect(await evaluateGates(unknown, { agentId: "a", workspaceId: "w1", cwd: "/work/one" })).toBe("pass");
    expect(unknown.warn).toHaveBeenCalledWith("脏工作区探测失败，本轮放行", { cwd: "/work/one" });
  });

  it("G4 soft-blocks at maxMachineSessions and dedupes session files by session ref", async () => {
    expect(
      machineActiveCount(
        [{ id: "c1", agentSessionRef: "s1" }, { id: "c2" }],
        activity({ ids: ["s1", "s3"] }),
      ),
    ).toBe(3);
    const limited = deps({ activity: activity({ ids: ["s1", "s3"] }), maxMachineSessions: 2 });
    expect(await evaluateGates(limited, { agentId: "a", workspaceId: "w1", cwd: "/work/one" })).toBe("machine_limit");
    const below = deps({
      runningConversations: [{ id: "c1", agentSessionRef: "s1" }],
      activity: activity({ ids: ["s1"] }),
      maxMachineSessions: 2,
    });
    expect(await evaluateGates(below, { agentId: "a", workspaceId: "w1", cwd: "/work/one" })).toBe("pass");
  });
});
