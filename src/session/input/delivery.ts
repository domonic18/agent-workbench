/**
 * 会话输入的投递段（arch/08 §6）：开轮之后把注入落到对应形态的落点。
 *
 * 与 `service.ts` 分开：判定链负责准入与开轮，这里只管落点：
 * - 宿主形态：落 `session_injection`（aw-node 拉取后交给本机后端 CLI 进程）。
 * - 镜像形态：先登记注入轮再落 `session_injection`（aw-node 拉取后调本机
 *   cc-connect webhook；镜像看到这条 user 条目不重开一轮）。
 */
import type { SessionDecision } from "../../shared/constants.js";
import type { Db } from "../../store/database.js";
import { createSessionInjection } from "../../store/repositories/session-injection.js";
import { touchSessionConversation } from "../../store/repositories/session-conversation.js";
import type { SessionBus } from "../bus/service.js";
import type {
  SessionInputError,
  SessionInputErrorCode,
  SessionInputHosted,
  SessionInputMirror,
  SessionMessageResult,
} from "./contracts.js";

export interface DeliveryDeps {
  db: Db;
  bus: SessionBus;
  mirror: SessionInputMirror | undefined;
  hosted: SessionInputHosted | undefined;
  now: () => number;
}

export function rejection(
  error: string,
  code: SessionInputErrorCode,
  missing?: string[],
): SessionInputError {
  return { ok: false, error, code, ...(missing === undefined ? {} : { missing }) };
}

/** 宿主形态的注入：落注入队列，由 Agent 所在机器的 aw-node 拉取并起后端 CLI */
export async function injectViaHosted(
  deps: DeliveryDeps,
  streamKey: string,
  agentId: string,
  ccProject: string,
  runId: string,
  replyCtx: string,
  content: string,
): Promise<SessionMessageResult> {
  if (deps.hosted === undefined) {
    deps.bus.markTruncated(streamKey, runId);
    return rejection("宿主链路未装配", "UPSTREAM_REJECTED");
  }
  const accepted = await deps.hosted.enqueueMessage({
    streamKey,
    agentId,
    runId,
    replyCtx,
    content,
    ccProject,
  });
  if (!accepted) {
    deps.bus.markTruncated(streamKey, runId);
    return rejection("宿主队列未接受注入", "UPSTREAM_REJECTED");
  }
  await touchSessionConversation(deps.db, streamKey, deps.now());
  return { ok: true, runId, replyCtx, streamKey };
}

/** 镜像形态的注入：登记注入轮（镜像看到它的 user 条目不重开），再落注入队列 */
export async function injectViaMirror(
  deps: DeliveryDeps,
  streamKey: string,
  binding: { agentId: string; ccProject: string },
  runId: string,
  replyCtx: string,
  content: string,
): Promise<SessionMessageResult> {
  if (deps.mirror === undefined) {
    // 无镜像装配（测试/降级部署）：开轮后没有续写方，按未接受收口
    deps.bus.markTruncated(streamKey, runId);
    return rejection("镜像链路未装配", "UPSTREAM_REJECTED");
  }
  deps.mirror.beginInjectedTurn(streamKey, runId);
  await createSessionInjection(deps.db, {
    streamKey,
    agentId: binding.agentId,
    runId,
    content,
    ccProject: binding.ccProject,
    // 镜像会话的流键就是 cc-connect 的会话键（arch/08 镜像节）
    ccSessionKey: streamKey,
    now: deps.now(),
  });
  await touchSessionConversation(deps.db, streamKey, deps.now());
  return { ok: true, runId, replyCtx, streamKey };
}

/** 宿主形态的待批回注：落处置队列（kind=decision）并开 resume 轮 */
export async function injectDecisionViaHosted(
  deps: DeliveryDeps,
  input: {
    streamKey: string;
    agentId: string;
    runId: string;
    replyCtx: string;
    interruptId: string;
    decision: SessionDecision;
    ccProject: string;
  },
): Promise<SessionMessageResult> {
  if (deps.hosted === undefined) {
    deps.bus.markTruncated(input.streamKey, input.runId);
    return rejection("宿主链路未装配", "UPSTREAM_REJECTED");
  }
  const accepted = await deps.hosted.enqueueDecision(input);
  if (!accepted) {
    deps.bus.markTruncated(input.streamKey, input.runId);
    return rejection("宿主队列未接受处置回注", "UPSTREAM_REJECTED");
  }
  await touchSessionConversation(deps.db, input.streamKey, deps.now());
  return { ok: true, runId: input.runId, replyCtx: input.replyCtx, streamKey: input.streamKey };
}
