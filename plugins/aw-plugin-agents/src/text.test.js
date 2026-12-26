import { describe, expect, it } from "vitest";
import { firstLine, summarize, truncate } from "./text.js";

describe("text helpers", () => {
  it("truncate appends an ellipsis only past the limit", () => {
    expect(truncate("hello", 5)).toBe("hello");
    expect(truncate("hello!", 5)).toBe("hello…");
    expect(truncate(null, 3)).toBe("");
  });

  it("firstLine picks the first non-empty line", () => {
    expect(firstLine("\n\n  first line  \nsecond", 50)).toBe("first line");
    expect(firstLine("x".repeat(20), 5)).toBe("xxxxx…");
    expect(firstLine("", 5)).toBe("");
  });

  it("summarize stringifies objects and handles cycles", () => {
    expect(summarize({ a: 1 })).toBe('{"a":1}');
    expect(summarize("plain")).toBe("plain");
    expect(summarize(undefined)).toBe("");
    const cyclic = {};
    cyclic.self = cyclic;
    expect(summarize(cyclic)).toBe("[object Object]");
  });
});
