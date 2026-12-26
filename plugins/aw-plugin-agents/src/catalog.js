import { PERMISSION_MODES, normalizeAgents } from "./config.js";

export function isAvailable(entry, probe) {
  if (typeof entry.command !== "string" || entry.command.length === 0) return false;
  if (!entry.files.every((file) => probe.fileExists(file))) return false;
  return probe.commandExists(entry.command);
}

export function buildCatalog(configAgents, probe) {
  const items = [];
  for (const entry of normalizeAgents(configAgents)) {
    const available = isAvailable(entry, probe);
    if (entry.preset && !available) continue;
    items.push({
      id: entry.id,
      kind: entry.kind,
      label: entry.label,
      available,
      permissionModes: [...(PERMISSION_MODES[entry.kind] ?? [])],
    });
  }
  return items;
}
