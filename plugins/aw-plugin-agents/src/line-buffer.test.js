import { describe, expect, it } from "vitest";
import { createLineBuffer } from "./line-buffer.js";

describe("createLineBuffer", () => {
  it("reassembles lines split across chunks and strips CR", () => {
    const lines = [];
    const buffer = createLineBuffer((line) => lines.push(line));
    buffer.push('{"a":');
    buffer.push("1}\r\n\n  \nsecond");
    expect(lines).toEqual(['{"a":1}']);
    buffer.push(" line\n");
    expect(lines).toEqual(['{"a":1}', "second line"]);
  });

  it("flush emits the trailing partial line once", () => {
    const lines = [];
    const buffer = createLineBuffer((line) => lines.push(line));
    buffer.push("tail");
    buffer.flush();
    buffer.flush();
    expect(lines).toEqual(["tail"]);
  });

  it("handles multiple lines in one chunk", () => {
    const lines = [];
    const buffer = createLineBuffer((line) => lines.push(line));
    buffer.push("one\ntwo\nthree\n");
    expect(lines).toEqual(["one", "two", "three"]);
  });
});
