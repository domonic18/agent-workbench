/**
 * 总线入站：CWIP 帧与宿主帧 → AG-UI 事件 → 事件库（arch/08 §4 / §4.5）。
 *
 * 与 `service.ts` 分开：这里只做「取流态 → 映射 → 组装批 → 落库」，
 * 排队串行、订阅与轮次生命周期在总线本体。
 */
import type { Event as AgUiEvent } from "@ag-ui/core";
import type { HostedFrame } from "../../shared/hosted-wire.js";
import type { CwipEvent } from "../cwip/events.js";
import {
  createHostedRunState,
  mapHostedEvent,
  type HostedRunState,
} from "../hosted/map.js";
import { frameKey } from "./frame-key.js";
import { mapCwipEvent } from "./map.js";
import {
  replyCtxOf,
  resolveRun,
  runFinishedEvent,
  runStartedEvent,
  type StreamState,
} from "./run.js";
import type { SubscriberLogger } from "./subscribers.js";

/** 一批宿主帧（同一流） */
export interface HostedBatchInput {
  agentId: string;
  streamKey: string;
  frames: readonly HostedFrame[];
}

/** 入站处理所需的流态与落库回调（由总线本体提供） */
export interface BusIngestContext {
  streams: Map<string, StreamState>;
  /** 宿主形态每轮还开着的映射段（按 runId 索引） */
  hostedStates: Map<string, HostedRunState>;
  getState(streamKey: string): StreamState;
  append(state: StreamState, dedupeKey: string, events: AgUiEvent[]): Promise<{ duplicate: boolean }>;
  log: SubscriberLogger;
}

/**
 * 宿主形态的帧批：逐帧幂等落库（`host:<run_id>:<seq>`）。
 * 重复帧不回滚映射状态也不重复落库。
 */
export async function ingestHostedBatch(
  ctx: BusIngestContext,
  state: StreamState,
  agentId: string,
  frames: readonly HostedFrame[],
): Promise<{ ingested: number; ignored: number }> {
  let ingested = 0;
  let ignored = 0;
  for (const frame of frames) {
    if (await ingestHostedFrame(ctx, state, agentId, frame)) {
      ingested += 1;
    } else {
      ignored += 1;
    }
  }
  return { ingested, ignored };
}

/**
 * 一帧宿主帧（aw-node 上报的归一化事件 → AG-UI 落库）。
 *
 * 控制台重启后内存里没有该轮：登记占位轮次（RUN_STARTED 早已在事件表里），
 * 帧照常续写；已收尾（finished / truncated）的轮次再来的帧一律忽略。
 */
async function ingestHostedFrame(
  ctx: BusIngestContext,
  state: StreamState,
  agentId: string,
  frame: HostedFrame,
): Promise<boolean> {
  let run = state.runs.get(frame.run_id);
  if (run === undefined) {
    run = {
      runId: frame.run_id,
      streamKey: state.streamKey,
      replyCtx: frame.reply_ctx,
      agentId,
      status: "open",
    };
    state.runs.set(run.runId, run);
    if (frame.reply_ctx !== "") {
      state.latest.set(frame.reply_ctx, run.runId);
    }
  }
  if (run.status !== "open") {
    return false;
  }
  const hostState = ctx.hostedStates.get(run.runId) ?? createHostedRunState();
  const mapped = mapHostedEvent(hostState, state.map, frame.event, {
    streamKey: state.streamKey,
    runId: run.runId,
  });
  const batch: AgUiEvent[] = [...mapped.events];
  if (mapped.terminal !== undefined) {
    batch.push(runFinishedEvent(run, mapped.terminal));
  }
  const events =
    frame.raw === undefined || batch.length === 0
      ? batch
      : [{ ...batch[0], rawEvent: frame.raw } as AgUiEvent, ...batch.slice(1)];
  const result = await ctx.append(state, `host:${frame.run_id}:${frame.seq}`, events);
  if (result.duplicate) {
    return false;
  }
  // 落库成功才提交映射状态：重复帧丢弃后内存状态与库内事件保持一致
  state.map = mapped.map;
  ctx.hostedStates.set(run.runId, mapped.state);
  if (mapped.error !== undefined) {
    ctx.log.warn(
      { streamKey: state.streamKey, runId: run.runId, error: mapped.error },
      "宿主后端轮次失败",
    );
  }
  if (mapped.terminal !== undefined) {
    run.status = "finished";
    ctx.hostedStates.delete(run.runId);
  }
  return true;
}

/** 一条 CWIP 入站事件：断开判截断；其余按轮归属映射落库 */
export async function ingestCwipEvent(ctx: BusIngestContext, event: CwipEvent): Promise<void> {
  if (event.kind === "disconnected") {
    truncateRunsOfAgent(ctx, event.agentId);
    return;
  }
  if (event.kind === "registered" || event.kind === "capabilities_changed") {
    return;
  }
  if (!("sessionKey" in event)) {
    return;
  }
  const state = ctx.getState(event.sessionKey);
  const replyCtx = replyCtxOf(state, event);
  const resolved = resolveRun(state, event, replyCtx);
  if (resolved === undefined) {
    return;
  }
  const { run, justOpened } = resolved;

  const mapped = mapCwipEvent(state.map, event, {
    streamKey: state.streamKey,
    runId: run.runId,
  });
  state.map = mapped.state;

  const batch: AgUiEvent[] = [];
  if (justOpened) {
    batch.push(runStartedEvent(run));
  }
  batch.push(...mapped.events);
  if (mapped.terminal !== undefined && run.status === "open") {
    run.status = "finished";
    batch.push(runFinishedEvent(run, mapped.terminal));
  }
  await ctx.append(state, frameKey(event), batch);
}

/** 镜像装配：把一组成型的 AG-UI 帧挂到某个轮次上；装配器重启后登记占位轮续写 */
export async function appendFramesToRun(
  ctx: BusIngestContext,
  state: StreamState,
  input: { runId: string; frames: AgUiEvent[]; dedupeKey: string; agentId?: string },
): Promise<{ duplicate: boolean }> {
  let run = state.runs.get(input.runId);
  if (run === undefined) {
    // 装配器重启后内存里没有这轮：登记一条占位，状态列与续传口径才对得上
    run = {
      runId: input.runId,
      streamKey: state.streamKey,
      replyCtx: "",
      status: "open",
      ...(input.agentId === undefined ? {} : { agentId: input.agentId }),
    };
    state.runs.set(run.runId, run);
  }
  return ctx.append(state, input.dedupeKey, input.frames);
}

/** 关一轮（镜像装配用）：落 RUN_FINISHED(success) 并把轮次标记收尾 */
export async function closeRunOnState(
  ctx: BusIngestContext,
  state: StreamState,
  runId: string,
): Promise<void> {
  const run = state.runs.get(runId);
  if (run === undefined || run.status !== "open") {
    return;
  }
  run.status = "finished";
  ctx.hostedStates.delete(runId);
  await ctx.append(state, `mirror:close:${runId}`, [runFinishedEvent(run, { outcome: "success" })]);
}

/** 上游断开：该 Agent 名下没有终态的轮次判定为截断，不补终态事件 */
export function truncateRunsOfAgent(ctx: BusIngestContext, agentId: string): void {
  for (const state of ctx.streams.values()) {
    for (const run of state.runs.values()) {
      if (run.agentId === agentId && run.status === "open") {
        run.status = "truncated";
        ctx.hostedStates.delete(run.runId);
      }
    }
  }
}
