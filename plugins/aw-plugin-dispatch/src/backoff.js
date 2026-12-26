// 连续被挡退避：同一 Agent 连续 rounds 轮被挡后冷却 backoffMs；空闲或放行清零计数，退避时刻不受清零影响。
export function createBackoff({ rounds, backoffMs }) {
  const streak = new Map();
  const nextEligibleAt = new Map();

  return {
    eligible(agentId, nowMs) {
      return (nextEligibleAt.get(agentId) ?? 0) <= nowMs;
    },
    recordBlocked(agentId, nowMs) {
      const current = (streak.get(agentId) ?? 0) + 1;
      if (current >= rounds) {
        streak.set(agentId, 0);
        nextEligibleAt.set(agentId, nowMs + backoffMs);
        return true;
      }
      streak.set(agentId, current);
      return false;
    },
    recordIdle(agentId) {
      streak.set(agentId, 0);
    },
  };
}
