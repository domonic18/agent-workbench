export const AGENT_KINDS = ["claude-code", "codex", "workbuddy", "acp"];

export const WORKBUDDY_CLI_PATH =
  "/Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/dist/codebuddy-lite-wb.mjs";

export const PERMISSION_MODES = {
  "claude-code": ["default", "acceptEdits", "plan", "bypassPermissions"],
  workbuddy: ["default", "acceptEdits", "plan", "bypassPermissions"],
  codex: ["read-only", "auto", "full-access"],
  acp: [],
};

const BUILTIN_ENTRIES = [
  { id: "claude-code", kind: "claude-code", label: "Claude Code", command: "claude", args: [], files: [], preset: false },
  { id: "codex", kind: "codex", label: "Codex", command: "codex", args: [], files: [], preset: false },
  {
    id: "workbuddy",
    kind: "workbuddy",
    label: "WorkBuddy",
    command: "node",
    args: [WORKBUDDY_CLI_PATH],
    files: [WORKBUDDY_CLI_PATH],
    preset: false,
  },
  {
    id: "acp-gemini",
    kind: "acp",
    label: "Gemini CLI (ACP)",
    command: "gemini",
    args: ["--experimental-acp"],
    files: [],
    preset: true,
  },
  {
    id: "acp-opencode",
    kind: "acp",
    label: "OpenCode (ACP)",
    command: "opencode",
    args: ["acp"],
    files: [],
    preset: true,
  },
];

const DEFAULT_COMMAND = { "claude-code": "claude", codex: "codex", workbuddy: "node" };
const DEFAULT_ARGS = { workbuddy: [WORKBUDDY_CLI_PATH] };

function nonEmpty(value) {
  return typeof value === "string" && value.length > 0;
}

function stringList(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string") : undefined;
}

function workbuddyFiles(kind, command) {
  return kind === "workbuddy" && command === "node" ? [WORKBUDDY_CLI_PATH] : [];
}

export function normalizeAgents(configAgents) {
  const entries = BUILTIN_ENTRIES.map((entry) => ({ ...entry, args: [...entry.args], files: [...entry.files] }));
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  if (!Array.isArray(configAgents)) return entries;
  for (const raw of configAgents) {
    if (raw === null || typeof raw !== "object" || !nonEmpty(raw.id)) continue;
    const existing = byId.get(raw.id);
    if (existing !== undefined) {
      if (nonEmpty(raw.label)) existing.label = raw.label;
      if (nonEmpty(raw.command)) existing.command = raw.command;
      const args = stringList(raw.args);
      if (args !== undefined) existing.args = args;
      existing.preset = false;
      existing.files = workbuddyFiles(existing.kind, existing.command);
      continue;
    }
    if (!AGENT_KINDS.includes(raw.kind)) continue;
    const command = nonEmpty(raw.command) ? raw.command : DEFAULT_COMMAND[raw.kind];
    if (command === undefined) continue;
    const args = stringList(raw.args) ?? [...(DEFAULT_ARGS[raw.kind] ?? [])];
    const files = workbuddyFiles(raw.kind, command);
    const entry = {
      id: raw.id,
      kind: raw.kind,
      label: nonEmpty(raw.label) ? raw.label : raw.id,
      command,
      args,
      files,
      preset: false,
    };
    entries.push(entry);
    byId.set(entry.id, entry);
  }
  return entries;
}

export function findAgent(configAgents, agentId) {
  if (typeof agentId !== "string" || agentId.length === 0) return undefined;
  return normalizeAgents(configAgents).find((entry) => entry.id === agentId);
}
