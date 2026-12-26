import { describe, expect, it } from "vitest";
import { createTimeline, projectEvents } from "./conversation.js";

describe("createTimeline", () => {
  it("projects user messages, assistant text deltas and finals in order", () => {
    const timeline = createTimeline();
    timeline.apply({ type: "user-message", text: "hi" });
    timeline.apply({ type: "turn-start" });
    timeline.apply({ type: "item-start", itemId: "a1", kind: "assistant" });
    timeline.apply({ type: "item-delta", itemId: "a1", field: "text", delta: "Hel" });
    timeline.apply({ type: "item-delta", itemId: "a1", field: "text", delta: "lo" });
    expect(timeline.turn).toBe("running");
    expect(timeline.entries[0]).toEqual({ type: "user", text: "hi" });
    const item = timeline.items.get("a1");
    expect(item).toMatchObject({ kind: "assistant", text: "Hello", status: "running" });
    expect(item.finished).toBeUndefined();
    timeline.apply({ type: "item-final", itemId: "a1", patch: { text: "Hello!" } });
    expect(item).toMatchObject({ text: "Hello!", status: "done", finished: true });
    timeline.apply({ type: "turn-end", status: "ok" });
    expect(timeline.turn).toBe("idle");
  });

  it("copies metadata keys on item-start and patches via item-update", () => {
    const timeline = createTimeline();
    timeline.apply({
      type: "item-start",
      itemId: "t1",
      kind: "tool",
      toolName: "Bash",
      title: "ls",
      status: "running",
      input: "{}",
    });
    timeline.apply({ type: "item-update", itemId: "t1", patch: { output: "out", title: "ls -la" } });
    expect(timeline.items.get("t1")).toMatchObject({ toolName: "Bash", title: "ls -la", input: "{}", output: "out", status: "running" });
    timeline.apply({ type: "item-final", itemId: "t1", patch: { status: "done", output: "out2" } });
    expect(timeline.items.get("t1")).toMatchObject({ status: "done", output: "out2", finished: true });
  });

  it("defaults item-final status to done and keeps approval/question metadata", () => {
    const timeline = createTimeline();
    timeline.apply({
      type: "item-start",
      itemId: "p1",
      kind: "approval",
      requestId: "req-1",
      title: "Run command",
      options: [{ id: "allow", label: "允许" }],
      status: "pending",
    });
    timeline.apply({ type: "item-final", itemId: "p1", patch: { status: "resolved", decision: { optionId: "allow" } } });
    expect(timeline.items.get("p1")).toMatchObject({
      kind: "approval",
      requestId: "req-1",
      title: "Run command",
      options: [{ id: "allow", label: "允许" }],
      status: "resolved",
      decision: { optionId: "allow" },
      finished: true,
    });
  });

  it("marks notice and error items finished on arrival", () => {
    const timeline = createTimeline();
    timeline.apply({ type: "item-start", itemId: "n1", kind: "notice", text: "hello" });
    timeline.apply({ type: "item-start", itemId: "e1", kind: "error", text: "boom", status: "failed" });
    expect(timeline.items.get("n1")).toMatchObject({ text: "hello", finished: true, status: "running" });
    expect(timeline.items.get("e1")).toMatchObject({ text: "boom", finished: true, status: "failed" });
  });

  it("accumulates input deltas and ignores unknown items/events", () => {
    const timeline = createTimeline();
    timeline.apply({ type: "item-start", itemId: "t1", kind: "tool", input: "" });
    timeline.apply({ type: "item-delta", itemId: "t1", field: "input", delta: '{"a":' });
    timeline.apply({ type: "item-delta", itemId: "t1", field: "input", delta: "1}" });
    timeline.apply({ type: "item-delta", itemId: "missing", field: "text", delta: "x" });
    timeline.apply({ type: "mystery" });
    timeline.apply(null);
    timeline.apply({ type: "item-update", itemId: "missing", patch: { status: "done" } });
    timeline.apply({ type: "item-final", itemId: "missing", patch: {} });
    expect(timeline.items.get("t1").input).toBe('{"a":1}');
    expect(timeline.entries).toHaveLength(1);
  });
});

describe("projectEvents", () => {
  it("marks unfinished items interrupted/cancelled and resets turn on finalize", () => {
    const result = projectEvents([
      { type: "user-message", text: "hello" },
      { type: "turn-start" },
      { type: "item-start", itemId: "a1", kind: "assistant" },
      { type: "item-delta", itemId: "a1", field: "text", delta: "partial" },
      { type: "item-start", itemId: "t1", kind: "tool", toolName: "Bash", status: "running" },
      { type: "item-start", itemId: "p1", kind: "approval", status: "pending" },
      { type: "item-start", itemId: "q1", kind: "question", status: "pending" },
      { type: "item-start", itemId: "d1", kind: "assistant" },
      { type: "item-final", itemId: "d1", patch: { text: "done" } },
    ]);
    expect(result.turn).toBe("idle");
    const byId = new Map(result.entries.filter((entry) => entry.type === "item").map((entry) => [entry.item.itemId, entry.item]));
    expect(byId.get("a1")).toMatchObject({ text: "partial", status: "interrupted", finished: true });
    expect(byId.get("t1")).toMatchObject({ status: "interrupted", finished: true });
    expect(byId.get("p1")).toMatchObject({ status: "cancelled", finished: true });
    expect(byId.get("q1")).toMatchObject({ status: "cancelled", finished: true });
    expect(byId.get("d1")).toMatchObject({ text: "done", status: "done", finished: true });
  });

  it("returns empty timeline for empty input", () => {
    expect(projectEvents([])).toEqual({ entries: [], turn: "idle" });
  });
});
