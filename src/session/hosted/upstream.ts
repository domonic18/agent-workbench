/**
 * 宿主形态的会话上游适配器（arch/08 宿主形态）。
 *
 * 控制台不直连执行机：注入消息与待批回注都写进 `session_injection` 队列，
 * 由 Agent 所在机器的 aw-node 拉取后交给本机后端 CLI 进程。
 */
import type { Db } from "../../store/database.js";
import { createSessionInjection } from "../../store/repositories/session-injection.js";
import type { SessionInputHosted } from "../input/contracts.js";

export interface HostedUpstreamOptions {
  db: Db;
  now?: () => number;
}

export function createHostedUpstream(options: HostedUpstreamOptions): SessionInputHosted {
  const { db } = options;
  const now = options.now ?? Date.now;

  return {
    async enqueueMessage(input) {
      await createSessionInjection(db, {
        streamKey: input.streamKey,
        agentId: input.agentId,
        runId: input.runId,
        content: input.content,
        ccProject: input.ccProject,
        // 宿主会话的流键本身就是会话标识（控制台自造，不经 cc-connect）
        ccSessionKey: input.streamKey,
        kind: "message",
        replyCtx: input.replyCtx,
        now: now(),
      });
      return true;
    },

    async enqueueDecision(input) {
      await createSessionInjection(db, {
        streamKey: input.streamKey,
        agentId: input.agentId,
        runId: input.runId,
        content: "",
        ccProject: input.ccProject,
        ccSessionKey: input.streamKey,
        kind: "decision",
        replyCtx: input.replyCtx,
        interruptId: input.interruptId,
        decision: input.decision,
        now: now(),
      });
      return true;
    },
  };
}
