import { describe, expect, it } from "vitest";
import { buildCatalog, isAvailable } from "./catalog.js";

function probe({ commands = ["claude"], files = [] } = {}) {
  const commandSet = new Set(commands);
  const fileSet = new Set(files);
  return {
    commandExists: (command) => commandSet.has(command),
    fileExists: (path) => fileSet.has(path),
  };
}

describe("isAvailable", () => {
  it("requires command and every declared file", () => {
    expect(isAvailable({ command: "claude", files: [] }, probe())).toBe(true);
    expect(isAvailable({ command: "codex", files: [] }, probe())).toBe(false);
    expect(isAvailable({ command: "", files: [] }, probe())).toBe(false);
    expect(isAvailable({ command: "node", files: ["/missing.mjs"] }, probe({ commands: ["node"] }))).toBe(false);
    expect(isAvailable({ command: "node", files: ["/cli.mjs"] }, probe({ commands: ["node"], files: ["/cli.mjs"] }))).toBe(true);
  });
});

describe("buildCatalog", () => {
  it("lists builtin entries with availability and hides unavailable presets", () => {
    const items = buildCatalog(undefined, probe());
    expect(items.map((item) => item.id)).toEqual(["claude-code", "codex", "workbuddy"]);
    expect(items[0]).toEqual({
      id: "claude-code",
      kind: "claude-code",
      label: "Claude Code",
      available: true,
      permissionModes: ["default", "acceptEdits", "plan", "bypassPermissions"],
    });
    expect(items[1].available).toBe(false);
    expect(items[2].available).toBe(false);
  });

  it("shows presets once their command exists and includes custom entries", () => {
    const items = buildCatalog(
      [{ id: "my-acp", kind: "acp", label: "My ACP", command: "my-acp", args: [] }],
      probe({ commands: ["gemini", "my-acp"] }),
    );
    expect(items.map((item) => item.id)).toEqual(["claude-code", "codex", "workbuddy", "acp-gemini", "my-acp"]);
    const gemini = items.find((item) => item.id === "acp-gemini");
    expect(gemini.available).toBe(true);
    expect(gemini.permissionModes).toEqual([]);
    expect(items.find((item) => item.id === "acp-opencode")).toBeUndefined();
  });
});
