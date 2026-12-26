import { describe, expect, it } from "vitest";
import { AGENT_KINDS, PERMISSION_MODES, WORKBUDDY_CLI_PATH, findAgent, normalizeAgents } from "./config.js";

describe("normalizeAgents", () => {
  it("returns builtin entries by default", () => {
    const entries = normalizeAgents(undefined);
    const ids = entries.map((entry) => entry.id);
    expect(ids).toEqual(["claude-code", "codex", "workbuddy", "acp-gemini", "acp-opencode"]);
    const workbuddy = entries.find((entry) => entry.id === "workbuddy");
    expect(workbuddy.command).toBe("node");
    expect(workbuddy.args).toEqual([WORKBUDDY_CLI_PATH]);
    expect(workbuddy.files).toEqual([WORKBUDDY_CLI_PATH]);
    expect(entries.find((entry) => entry.id === "acp-gemini").preset).toBe(true);
  });

  it("overrides a builtin entry by id and clears files for non-node commands", () => {
    const entries = normalizeAgents([
      { id: "claude-code", label: "CC 自定义", command: "/opt/claude", args: ["--x"] },
      { id: "workbuddy", command: "/opt/wb-cli" },
      { id: "acp-gemini", command: "/opt/gemini", args: ["--experimental-acp"] },
    ]);
    const claude = entries.find((entry) => entry.id === "claude-code");
    expect(claude).toMatchObject({ label: "CC 自定义", command: "/opt/claude", args: ["--x"], files: [], preset: false });
    const workbuddy = entries.find((entry) => entry.id === "workbuddy");
    expect(workbuddy).toMatchObject({ command: "/opt/wb-cli", args: [WORKBUDDY_CLI_PATH], files: [], preset: false });
    const gemini = entries.find((entry) => entry.id === "acp-gemini");
    expect(gemini.preset).toBe(false);
    expect(entries.filter((entry) => entry.id === "workbuddy")).toHaveLength(1);
  });

  it("keeps workbuddy file check when overriding with node", () => {
    const entries = normalizeAgents([{ id: "workbuddy", args: ["/custom/cli.mjs"] }]);
    const workbuddy = entries.find((entry) => entry.id === "workbuddy");
    expect(workbuddy.command).toBe("node");
    expect(workbuddy.args).toEqual(["/custom/cli.mjs"]);
    expect(workbuddy.files).toEqual([WORKBUDDY_CLI_PATH]);
  });

  it("appends custom entries and skips invalid ones", () => {
    const entries = normalizeAgents([
      { id: "my-acp", kind: "acp", label: "My ACP", command: "my-acp", args: ["serve"] },
      { id: "no-command", kind: "acp" },
      { id: "bad-kind", kind: "unknown", command: "x" },
      { id: "", kind: "acp", command: "x" },
      { kind: "acp", command: "x" },
      { id: "my-codex", kind: "codex" },
      { id: "my-cc", kind: "claude-code" },
      { id: "my-wb", kind: "workbuddy" },
    ]);
    const custom = entries.slice(5);
    expect(custom.map((entry) => entry.id)).toEqual(["my-acp", "my-codex", "my-cc", "my-wb"]);
    expect(custom[0]).toMatchObject({ kind: "acp", label: "My ACP", command: "my-acp", args: ["serve"], files: [], preset: false });
    expect(custom[1].command).toBe("codex");
    expect(custom[2].command).toBe("claude");
    expect(custom[3]).toMatchObject({ command: "node", args: [WORKBUDDY_CLI_PATH], files: [WORKBUDDY_CLI_PATH] });
  });

  it("exposes kinds and permission modes for every kind", () => {
    for (const kind of AGENT_KINDS) expect(PERMISSION_MODES[kind]).toBeInstanceOf(Array);
  });
});

describe("findAgent", () => {
  it("finds an entry from normalized config", () => {
    expect(findAgent(undefined, "claude-code")?.kind).toBe("claude-code");
    expect(findAgent([{ id: "custom", kind: "acp", command: "custom-acp" }], "custom")?.command).toBe("custom-acp");
    expect(findAgent(undefined, "missing")).toBeUndefined();
    expect(findAgent(undefined, "")).toBeUndefined();
  });
});
