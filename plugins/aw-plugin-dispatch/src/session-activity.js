// cwd → Claude Code 项目目录名：非字母数字一律替换为 '-'（与 host 项目目录命名一致）。
export function claudeProjectDir(cwd) {
  return String(cwd).replace(/[^a-zA-Z0-9]/g, "-");
}

function fileActive(prev, key, mtime, nowMs, windowMs) {
  const before = prev?.get(key);
  if (before !== undefined) return mtime > before;
  return nowMs - mtime < windowMs;
}

// 双采样求活跃判定：prev 上一轮采样，curr 本轮采样。首轮无基线时按窗口内新出现兜底。
export function resolveSessionActivity(prev, curr, nowMs, windowMs) {
  const activeDirs = new Set();
  const activeSessionIds = new Set();
  for (const [key, mtime] of curr) {
    if (!fileActive(prev, key, mtime, nowMs, windowMs)) continue;
    const slash = key.indexOf("/");
    activeDirs.add(key.slice(0, slash));
    const name = key.slice(slash + 1);
    activeSessionIds.add(name.endsWith(".jsonl") ? name.slice(0, -".jsonl".length) : name);
  }
  return {
    cwdActive: (cwd) => activeDirs.has(claudeProjectDir(cwd)),
    activeSessionIds,
  };
}
