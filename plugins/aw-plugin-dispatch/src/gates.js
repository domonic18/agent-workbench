// G1→G2→G3→G4 串行短路链：
// G1 同 Agent 有运行中对话 → busy（跳过，不挂起不出原因）
// G2 同工作区有运行中对话或 cwd 会话文件活跃 → cwd_session_active（挂起）
// G3 工作树脏 → dirty_worktree（挂起）；探测失败 WARN 放行
// G4 机级活跃会话（运行中对话 + 活跃会话文件按 SessionRef 去重）达上限 → machine_limit（软挡，不落原因）
export function machineActiveCount(runningConversations, activity) {
  const ids = new Set();
  for (const conversation of runningConversations) {
    const ref =
      typeof conversation.agentSessionRef === "string" && conversation.agentSessionRef.length > 0
        ? conversation.agentSessionRef
        : `conversation:${conversation.id}`;
    ids.add(ref);
  }
  for (const sessionId of activity.activeSessionIds) ids.add(sessionId);
  return ids.size;
}

export async function evaluateGates(deps, input) {
  const running = deps.runningConversations ?? [];
  if (running.some((conversation) => conversation.agentId === input.agentId)) return "busy";
  if (
    running.some((conversation) => conversation.workspaceId === input.workspaceId) ||
    deps.activity.cwdActive(input.cwd)
  ) {
    return "cwd_session_active";
  }
  const dirty = await deps.probeDirty(input.cwd, deps.timeoutMs);
  if (dirty === true) return "dirty_worktree";
  if (dirty === "unknown") deps.warn?.("脏工作区探测失败，本轮放行", { cwd: input.cwd });
  if (machineActiveCount(running, deps.activity) >= deps.maxMachineSessions) return "machine_limit";
  return "pass";
}
