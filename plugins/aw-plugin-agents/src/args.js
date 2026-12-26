function pushIf(args, flag, value) {
  if (typeof value === "string" && value.length > 0) args.push(flag, value);
}

export function buildDriverArgs(kind, entry, conversation = {}) {
  const base = Array.isArray(entry?.args) ? [...entry.args] : [];
  if (kind === "claude-code" || kind === "workbuddy") {
    const args = [...base, "-p", "--verbose", "--input-format", "stream-json", "--output-format", "stream-json", "--include-partial-messages"];
    if (kind === "claude-code") args.push("--permission-prompt-tool", "stdio");
    pushIf(args, "--permission-mode", conversation.permissionMode);
    pushIf(args, "--model", conversation.model);
    pushIf(args, "--resume", conversation.agentSessionRef);
    return args;
  }
  if (kind === "codex") return [...base, "app-server"];
  return base;
}
