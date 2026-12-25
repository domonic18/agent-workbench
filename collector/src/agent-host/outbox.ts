/**
 * 宿主会话的出站缓冲：轮次归属的帧批、截断队列与空闲回收。
 *
 * 只读写 HostedSession 的缓冲字段，不碰后端进程生命周期（留在 host.ts）。
 */
import type {
  HostedEvent,
  HostedFrame,
  HostedQueueItem,
} from "../../../src/shared/hosted-wire.js";
import type { Logger } from "../log.js";
import type { HostedInstance, HostedSession } from "./session.js";

/** 单会话帧缓冲上限：控制台长时间不可达时的兜底，超出丢最旧 */
const MAX_BUFFERED_FRAMES = 2_000;
/** 单次上报批上限（服务端校验上限 500） */
const MAX_FRAMES_PER_FLUSH = 200;

export function queueAbort(session: HostedSession, runId: string): void {
  if (!session.aborts.includes(runId)) {
    session.aborts.push(runId);
  }
}

/** 开新一轮的帧归属；上一条没等到终态的轮先登记截断 */
export function beginTurn(session: HostedSession, item: HostedQueueItem, now: number): void {
  if (session.current !== null) {
    queueAbort(session, session.current.runId);
  }
  session.current = { runId: item.run_id, replyCtx: item.reply_ctx, seq: 0 };
  session.lastActiveAt = now;
}

/** 记一条归一化事件：挂到当前轮、推进轮内 seq；待批与终态收掉该轮 */
export function recordEvent(
  session: HostedSession,
  instance: HostedInstance,
  event: HostedEvent,
  raw: unknown,
  logger: Logger,
  now: number,
): void {
  if (session.instance !== instance) {
    return;
  }
  const current = session.current;
  if (current === null) {
    logger.debug("无归属轮次的宿主事件已丢弃", {
      agentId: session.agentId,
      streamKey: session.streamKey,
      kind: event.kind,
    });
    return;
  }
  const frame: HostedFrame = {
    run_id: current.runId,
    reply_ctx: current.replyCtx,
    seq: current.seq,
    event,
    ...(raw === undefined ? {} : { raw }),
  };
  current.seq += 1;
  session.lastActiveAt = now;
  if (session.frames.length >= MAX_BUFFERED_FRAMES) {
    session.frames.shift();
    logger.warn("宿主帧缓冲已满,丢弃最旧帧", {
      agentId: session.agentId,
      streamKey: session.streamKey,
    });
  }
  session.frames.push(frame);
  if (event.kind === "approval_request" || event.kind === "turn_outcome") {
    // 待批与终态都会收掉该轮：后续帧属于处置后的新轮
    session.current = null;
  }
}

/** 上报帧批；失败整批留在缓冲下轮重试（幂等键保证重发不重复落库） */
export async function flushFrames(
  sessions: Iterable<HostedSession>,
  onEvents: (agentId: string, streamKey: string, frames: HostedFrame[]) => Promise<void>,
  logger: Logger,
): Promise<void> {
  for (const session of sessions) {
    if (session.frames.length === 0) {
      continue;
    }
    const batch = session.frames.splice(0, MAX_FRAMES_PER_FLUSH);
    try {
      await onEvents(session.agentId, session.streamKey, batch);
    } catch (error) {
      session.frames.unshift(...batch);
      if (session.frames.length > MAX_BUFFERED_FRAMES) {
        session.frames.splice(0, session.frames.length - MAX_BUFFERED_FRAMES);
      }
      const message = error instanceof Error ? error.message : String(error);
      logger.warn("宿主流帧上报失败,下轮重试", {
        agentId: session.agentId,
        streamKey: session.streamKey,
        frames: batch.length,
        error: message,
      });
      return;
    }
  }
}

export async function flushAborts(
  sessions: Iterable<HostedSession>,
  onAbort:
    | ((agentId: string, streamKey: string, runIds: string[]) => Promise<void>)
    | undefined,
  logger: Logger,
): Promise<void> {
  for (const session of sessions) {
    if (session.aborts.length === 0) {
      continue;
    }
    const runIds = session.aborts.splice(0, session.aborts.length);
    try {
      await onAbort?.(session.agentId, session.streamKey, runIds);
    } catch (error) {
      session.aborts.unshift(...runIds);
      const message = error instanceof Error ? error.message : String(error);
      logger.warn("宿主截断宣判上报失败,下轮重试", {
        agentId: session.agentId,
        streamKey: session.streamKey,
        error: message,
      });
      return;
    }
  }
}

/** 空闲回收：后端不在处理回头、缓冲已清空且静默超阈值，才只 detach（下一次输入可 resume） */
export function reapIdle(
  sessions: Iterable<HostedSession>,
  idleMs: number,
  now: number,
  logger: Logger,
): void {
  for (const session of sessions) {
    const instance = session.instance;
    if (instance === null) {
      continue;
    }
    if (
      instance.proc.busy() ||
      session.current !== null ||
      session.frames.length > 0 ||
      session.aborts.length > 0 ||
      now - session.lastActiveAt < idleMs
    ) {
      continue;
    }
    session.instance = null;
    instance.proc.kill();
    logger.info("宿主后端空闲回收", {
      agentId: session.agentId,
      streamKey: session.streamKey,
    });
  }
}
