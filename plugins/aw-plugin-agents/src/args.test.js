import { describe, expect, it } from "vitest";
import { buildDriverArgs } from "./args.js";

describe("buildDriverArgs", () => {
  it("builds Claude Code stream-json args with permission prompt tool", () => {
    const args = buildDriverArgs("claude-code", { command: "claude", args: [] }, {
      permissionMode: "acceptEdits",
      model: "sonnet",
      agentSessionRef: "sess-1",
    });
    expect(args).toEqual([
      "-p",
      "--verbose",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--include-partial-messages",
      "--permission-prompt-tool",
      "stdio",
      "--permission-mode",
      "acceptEdits",
      "--model",
      "sonnet",
      "--resume",
      "sess-1",
    ]);
  });

  it("omits optional flags when unset", () => {
    expect(buildDriverArgs("claude-code", { args: [] }, {})).not.toContain("--model");
    expect(buildDriverArgs("claude-code", { args: [] }, { model: "" })).not.toContain("--model");
  });

  it("keeps WorkBuddy args after entry args and drops claude-only flag", () => {
    const args = buildDriverArgs("workbuddy", { args: ["/path/cli.mjs"] }, { model: "m1" });
    expect(args.slice(0, 1)).toEqual(["/path/cli.mjs"]);
    expect(args).not.toContain("--permission-prompt-tool");
    expect(args).toContain("--include-partial-messages");
    expect(args.slice(-2)).toEqual(["--model", "m1"]);
  });

  it("appends app-server for codex and keeps acp args as-is", () => {
    expect(buildDriverArgs("codex", { args: [] }, { model: "m", agentSessionRef: "t" })).toEqual(["app-server"]);
    expect(buildDriverArgs("codex", { args: ["--extra"] }, {})).toEqual(["--extra", "app-server"]);
    expect(buildDriverArgs("acp", { args: ["--experimental-acp"] }, { model: "m" })).toEqual(["--experimental-acp"]);
    expect(buildDriverArgs("acp", undefined, {})).toEqual([]);
  });
});
