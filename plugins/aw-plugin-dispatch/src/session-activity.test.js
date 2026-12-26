import { describe, expect, it } from "vitest";
import { claudeProjectDir, resolveSessionActivity } from "./session-activity.js";

describe("session activity sampling", () => {
  it("derives the Claude project directory name from cwd", () => {
    expect(claudeProjectDir("/Users/me/Code/app")).toBe("-Users-me-Code-app");
    expect(claudeProjectDir("/a_b.c")).toBe("-a-b-c");
  });

  it("uses mtime advance against the previous sample", () => {
    const prev = new Map([
      ["-work-one/11111111-1111-1111-1111-111111111111.jsonl", 100],
      ["-work-two/22222222-2222-2222-2222-222222222222.jsonl", 100],
    ]);
    const curr = new Map([
      ["-work-one/11111111-1111-1111-1111-111111111111.jsonl", 150],
      ["-work-two/22222222-2222-2222-2222-222222222222.jsonl", 100],
    ]);
    const activity = resolveSessionActivity(prev, curr, 10_000, 60_000);
    expect(activity.cwdActive("/work/one")).toBe(true);
    expect(activity.cwdActive("/work/two")).toBe(false);
    expect([...activity.activeSessionIds]).toEqual(["11111111-1111-1111-1111-111111111111"]);
  });

  it("falls back to the window when there is no baseline", () => {
    const curr = new Map([
      ["-work-one/recent.jsonl", 9_000],
      ["-work-two/old.jsonl", 1_000],
    ]);
    const activity = resolveSessionActivity(undefined, curr, 10_000, 5_000);
    expect(activity.cwdActive("/work/one")).toBe(true);
    expect(activity.cwdActive("/work/two")).toBe(false);
    expect([...activity.activeSessionIds]).toEqual(["recent"]);
  });
});
