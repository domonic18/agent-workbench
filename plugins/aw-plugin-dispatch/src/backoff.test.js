import { describe, expect, it } from "vitest";
import { createBackoff } from "./backoff.js";

describe("dispatch backoff", () => {
  it("cools down the agent after consecutive blocked rounds and recovers by time", () => {
    const backoff = createBackoff({ rounds: 2, backoffMs: 5 * 60_000 });
    expect(backoff.eligible("a", 1000)).toBe(true);
    expect(backoff.recordBlocked("a", 1000)).toBe(false);
    expect(backoff.eligible("a", 1001)).toBe(true);
    expect(backoff.recordBlocked("a", 1001)).toBe(true);
    expect(backoff.eligible("a", 1001 + 5 * 60_000 - 1)).toBe(false);
    expect(backoff.eligible("a", 1001 + 5 * 60_000)).toBe(true);
    expect(backoff.eligible("other", 1001)).toBe(true);
  });

  it("clears the streak on idle or pass without lifting an active cooldown", () => {
    const backoff = createBackoff({ rounds: 2, backoffMs: 60_000 });
    backoff.recordBlocked("a", 0);
    backoff.recordIdle("a");
    expect(backoff.recordBlocked("a", 1)).toBe(false);
    expect(backoff.recordBlocked("a", 2)).toBe(true);
    backoff.recordIdle("a");
    expect(backoff.eligible("a", 2)).toBe(false);
    expect(backoff.eligible("a", 60_002)).toBe(true);
  });
});
