/**
 * 轮次（run）的归属与事件构造（arch/08 §4.4）。
 *
 * 与总线分开：这里只管「哪个帧属于哪一轮」和「轮次事件长什么样」，
 * 落库与订阅在 service.ts。
 */
import { randomUUID } from "node:crypto";
import { EventType, type Event as AgUiEvent, type RunAgentInput } from "@ag-ui/core";
import type { CwipEvent } from "../cwip/events.js";
import { createMapState, type MapState, type Terminal } from "./map-state.js";

/** 一轮 */
export interface BusRun {
  runId: string;
  streamKey: string;
  /** 与上游帧的关联键（= 注入时带的 reply_ctx） */
  replyCtx: string;
  agentId?: string;
  /** 发起面;写进 metadata.aw 供审计 */
  origin?: "web" | "feishu";
  /** 发起人标识（Web 用户 / 飞书 open_id） */
  actor?: string;
  status: "open" | "finished" | "truncated";
}

/** 一条会话流的运行时状态 */
export interface StreamState {
  streamKey: string;
  map: MapState;
  runs: Map<string, BusRun>;
  /** reply_ctx → 轮次 id（同一 reply_ctx 的最新一轮） */
  latest: Map<string, string>;
}

export function createStreamState(streamKey: string): StreamState {
  return {
    streamKey,
    map: createMapState(),
    runs: new Map(),
    latest: new Map(),
  };
}

/** 帧所属轮次的关联键：有 reply_ctx 用它，预览类帧用句柄反查 */
export function replyCtxOf(
  state: StreamState,
  event: CwipEvent & { sessionKey: string },
): string | undefined {
  if ("replyCtx" in event && event.replyCtx !== undefined) {
    return event.replyCtx;
  }
  if (event.kind === "preview_updated" || event.kind === "message_deleted") {
    return state.map.previews[event.previewHandle]?.replyCtx;
  }
  return undefined;
}

/**
 * 找该帧所属的轮次。找不到开着的轮时：内容类帧另开一轮（懒开），
 * 纯收尾信号（typing_stop）没有轮可关就丢弃——不为收尾信号凭空造一轮。
 */
export function resolveRun(
  state: StreamState,
  event: CwipEvent & { sessionKey: string },
  replyCtx: string | undefined,
): { run: BusRun; justOpened: boolean } | undefined {
  const latestId = replyCtx === undefined ? undefined : state.latest.get(replyCtx);
  const latest = latestId === undefined ? undefined : state.runs.get(latestId);
  if (latest !== undefined && latest.status === "open") {
    return { run: latest, justOpened: false };
  }
  if (!canOpenRun(event)) {
    return latest === undefined ? undefined : { run: latest, justOpened: false };
  }
  const run: BusRun = {
    runId: `run_${randomUUID()}`,
    streamKey: state.streamKey,
    replyCtx: replyCtx ?? "",
    agentId: event.agentId,
    status: "open",
  };
  state.runs.set(run.runId, run);
  if (replyCtx !== undefined) {
    state.latest.set(replyCtx, run.runId);
  }
  return { run, justOpened: true };
}

/**
 * 该帧能否另开一轮。
 * `typing_stop` 只是收尾信号，不能凭空造一轮；其余帧（含 `typing_start`——
 * 它通常是一轮的第一帧）都能开一轮。
 */
export function canOpenRun(event: { kind: string; active?: boolean }): boolean {
  return !(event.kind === "typing" && event.active === false);
}

export function runStartedEvent(run: BusRun, input?: RunAgentInput): AgUiEvent {
  return {
    type: EventType.RUN_STARTED,
    threadId: run.streamKey,
    runId: run.runId,
    input:
      input ?? { threadId: run.streamKey, runId: run.runId, messages: [], tools: [], context: [] },
    metadata: {
      aw: {
        replyCtx: run.replyCtx,
        ...(run.origin === undefined ? {} : { origin: run.origin }),
        ...(run.actor === undefined ? {} : { actor: run.actor }),
      },
    },
  };
}

export function runFinishedEvent(run: BusRun, terminal: Terminal): AgUiEvent {
  return {
    type: EventType.RUN_FINISHED,
    threadId: run.streamKey,
    runId: run.runId,
    outcome:
      terminal.outcome === "interrupt"
        ? { type: "interrupt", interrupts: terminal.interrupts }
        : terminal.outcome === "cancelled"
          ? { type: "cancelled" }
          : { type: "success" },
    metadata: { aw: { replyCtx: run.replyCtx } },
  };
}
