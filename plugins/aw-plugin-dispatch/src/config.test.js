import { describe, expect, it } from "vitest";
import { DISPATCH_DEFAULTS, normalizeConfig } from "./config.js";

describe("dispatch config", () => {
  it("fills defaults and filters session roots", () => {
    expect(normalizeConfig(undefined)).toEqual({
      tickMs: 15000,
      maxMachineSessions: 2,
      busySessionWindowMs: 15 * 60_000,
      backoffRounds: 5,
      backoffMs: 5 * 60_000,
      gitTimeoutMs: 10000,
      sessionRoots: [],
    });
    expect(normalizeConfig({ tickMs: 2000, sessionRoots: ["/a", "", 7, "/b"] })).toEqual({
      ...DISPATCH_DEFAULTS,
      tickMs: 2000,
      sessionRoots: ["/a", "/b"],
    });
  });

  it("falls back for non-positive or non-numeric numbers", () => {
    const normalized = normalizeConfig({ tickMs: 0, maxMachineSessions: -1, backoffRounds: "3", sessionRoots: "x" });
    expect(normalized.tickMs).toBe(DISPATCH_DEFAULTS.tickMs);
    expect(normalized.maxMachineSessions).toBe(DISPATCH_DEFAULTS.maxMachineSessions);
    expect(normalized.backoffRounds).toBe(DISPATCH_DEFAULTS.backoffRounds);
    expect(normalized.sessionRoots).toEqual([]);
  });
});
