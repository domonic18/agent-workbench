export const DISPATCH_DEFAULTS = {
  tickMs: 15000,
  maxMachineSessions: 2,
  busySessionWindowMs: 15 * 60_000,
  backoffRounds: 5,
  backoffMs: 5 * 60_000,
  gitTimeoutMs: 10_000,
};

function positive(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

function stringList(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string" && item.length > 0) : [];
}

export function normalizeConfig(config = {}) {
  const raw = config !== null && typeof config === "object" ? config : {};
  const normalized = {};
  for (const [key, fallback] of Object.entries(DISPATCH_DEFAULTS)) {
    normalized[key] = positive(raw[key], fallback);
  }
  normalized.sessionRoots = stringList(raw.sessionRoots);
  return normalized;
}
