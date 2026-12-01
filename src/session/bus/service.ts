/**
 * 会话事件总线：CWIP 入站事件 → AG-UI 事件 → 事件库 + 订阅通知。
 *
 * 轮次（run）的归属规则（arch/08 §4.4）：
 * - 控制台是 run 的所有者：注入即开轮，回注答复也开新轮（resume）。
 * - 轮次与上游的关联键是 `reply_ctx`（注入时生成并带上）。
 * - 收尾信号有两个：**权限待批**（buttons 带 `perm:` 前缀 → interrupt 结局）
 *   与 **typing_stop**（上游在一轮结束时停输入态）。
 * - 上游连接断开且该轮没有终态 → 判定为 **truncated**，**不补 RUN_FINISHED**。
 */
import { randomUUID } from "node:crypto";
import type { Event as AgUiEvent, ResumeEntry, RunAgentInput } from "@ag-ui/core";
import type { Db } from "../../store/database.js";
import {
  appendSessionEvents,
  listSessionEvents,
  listSessionRunEvents,
  type SessionEventRow,
} from "../../store/repositories/session-event.js";
import type { CwipEvent } from "../cwip/events.js";
import { frameKey } from "./frame-key.js";
import {
  checkResumeCoverage,
  derivePendingInterrupts,
  type PendingInterrupt,
} from "./interrupts.js";
import { allocateMessageId } from "./map-state.js";
import { mapCwipEvent } from "./map.js";
import {
  createStreamState,
  replyCtxOf,
  resolveRun,
  runFinishedEvent,
  runStartedEvent,
  type BusRun,
  type StreamState,
} from "./run.js";
import { EventSubscribers, type SubscriberLogger } from "./subscribers.js";

export interface SessionBusOptions {
  db: Db;
  now?: () => number;
  log?: SubscriberLogger;
}

export interface StartRunInput {
  /** 会话流键 = AG-UI 的 threadId */
  streamKey: string;
  /** 发起面 */
  origin: "web" | "feishu";
  /** 托管该会话的 Agent；用于上游断开时判定该轮的截断 */
  agentId?: string;
  /** 人的输入（注入给 Agent 的正文） */
  message?: string;
  /** 答复（resume）：必须覆盖全部未决 interrupt */
  resume?: ResumeEntry[];
  /** 与上游的关联键；省略则由总线生成 */
  replyCtx?: string;
  /** 发起人标识（Web 用户 / 飞书 open_id）；写进 metadata.aw 供审计 */
  actor?: string;
}

export type StartRunResult =
  | { ok: true; runId: string; replyCtx: string }
  | { ok: false; error: string; missing: string[] };

export class SessionBus {
  private readonly db: Db;
  private readonly now: () => number;
  private readonly streams = new Map<string, StreamState>();
  private readonly subscribers: EventSubscribers;
  /** 串行队列：落库顺序必须与上游帧顺序一致，否则流里的事件次序就乱了 */
  private tail: Promise<unknown> = Promise.resolve();

  constructor(options: SessionBusOptions) {
    this.db = options.db;
    this.now = options.now ?? Date.now;
    this.subscribers = new EventSubscribers(options.log ?? { warn: () => undefined });
  }

  /** 排队执行：保证同一批事件的落库顺序与调用顺序一致 */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task);
    this.tail = result.catch(() => undefined);
    return result;
  }

  /**
   * 开一轮。注入前调用，拿到 replyCtx 交给网关注入——轮次与上游帧靠它对齐。
   *
   * 线程上有未决 interrupt 时，resume 必须全部覆盖，否则拒绝开轮
   * （AG-UI：consumer 必须覆盖全部未决 interrupt）。
   */
  async startRun(input: StartRunInput): Promise<StartRunResult> {
    return this.enqueue(() => this.startRunNow(input));
  }

  private async startRunNow(input: StartRunInput): Promise<StartRunResult> {
    const pending = await this.pendingInterrupts(input.streamKey);
    if (pending.length > 0) {
      const coverage = checkResumeCoverage(pending, input.resume ?? []);
      if (!coverage.ok) {
        return {
          ok: false,
          error: "resume 未覆盖全部未决 interrupt",
          missing: coverage.missing,
        };
      }
    }

    const state = this.streamState(input.streamKey);
    const replyCtx = input.replyCtx ?? `rc_${randomUUID()}`;
    const runId = `run_${randomUUID()}`;
    const run: BusRun = {
      runId,
      streamKey: input.streamKey,
      replyCtx,
      status: "open",
      origin: input.origin,
      ...(input.agentId === undefined ? {} : { agentId: input.agentId }),
      ...(input.actor === undefined ? {} : { actor: input.actor }),
    };
    state.runs.set(runId, run);
    state.latest.set(replyCtx, runId);

    let messages: RunAgentInput["messages"] = [];
    if (input.message !== undefined) {
      const allocated = allocateMessageId(state.map);
      state.map = allocated.state;
      messages = [{ id: allocated.messageId, role: "user", content: input.message }];
    }

    const runInput: RunAgentInput = {
      threadId: input.streamKey,
      runId,
      messages,
      tools: [],
      context: [],
      ...(input.resume === undefined ? {} : { resume: input.resume }),
    };
    await this.append(state, `run:${runId}:started`, [runStartedEvent(run, runInput)]);
    return { ok: true, runId, replyCtx };
  }

  /** 收一条 CWIP 入站事件 */
  async ingest(event: CwipEvent): Promise<void> {
    return this.enqueue(() => this.ingestNow(event));
  }

  /**
   * 镜像装配的追加入口：把一组成型的 AG-UI 帧挂到某个轮次上，不走 CWIP 映射。
   *
   * dedupeKey 由调用方给（镜像按内容指纹），库层按它整批去重——aw-node 丢游标
   * 重推同一批帧时，这里落不进第二条；调用方据此决定要不要登记轮次状态。
   */
  async appendFrames(input: {
    streamKey: string;
    runId: string;
    frames: AgUiEvent[];
    dedupeKey: string;
    agentId?: string;
  }): Promise<{ duplicate: boolean }> {
    return this.enqueue(async () => {
      const state = this.streamState(input.streamKey);
      let run = state.runs.get(input.runId);
      if (run === undefined) {
        // 装配器重启后内存里没有这轮：登记一条占位，状态列与续传口径才对得上
        run = {
          runId: input.runId,
          streamKey: input.streamKey,
          replyCtx: "",
          status: "open",
          ...(input.agentId === undefined ? {} : { agentId: input.agentId }),
        };
        state.runs.set(run.runId, run);
      }
      const result = await this.append(state, input.dedupeKey, input.frames);
      return result;
    });
  }

  /** 关一轮（镜像装配用）：落 RUN_FINISHED(success) 并把轮次标记收尾 */
  async closeRun(streamKey: string, runId: string): Promise<void> {
    return this.enqueue(async () => {
      const state = this.streamState(streamKey);
      const run = state.runs.get(runId);
      if (run === undefined || run.status !== "open") {
        return;
      }
      run.status = "finished";
      await this.append(state, `mirror:close:${runId}`, [runFinishedEvent(run, { outcome: "success" })]);
    });
  }

  private async ingestNow(event: CwipEvent): Promise<void> {
    if (event.kind === "disconnected") {
      this.truncateRunsOfAgent(event.agentId);
      return;
    }
    if (event.kind === "registered" || event.kind === "capabilities_changed") {
      return;
    }
    if (!("sessionKey" in event)) {
      return;
    }
    const state = this.streamState(event.sessionKey);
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
    await this.append(state, frameKey(event), batch);
  }

  /** 订阅一条流的落库事件（传输层据此推帧） */
  subscribe(streamKey: string, listener: (row: SessionEventRow) => void): () => void {
    return this.subscribers.subscribe(streamKey, listener);
  }

  /** 订阅全部流的事件（扇出消费者用；不需要预先知道有哪些流） */
  subscribeAll(listener: (row: SessionEventRow) => void): () => void {
    return this.subscribers.subscribeAll(listener);
  }

  /** 续传：取流内 seq 大于 afterSeq 的事件 */
  async replay(streamKey: string, afterSeq?: number): Promise<SessionEventRow[]> {
    return listSessionEvents(
      this.db,
      afterSeq === undefined ? { streamKey } : { streamKey, afterSeq },
    );
  }

  /** 线程上未决的待批项 */
  async pendingInterrupts(streamKey: string): Promise<PendingInterrupt[]> {
    const rows = await listSessionEvents(this.db, { streamKey });
    return derivePendingInterrupts(
      rows.map((row) => ({ type: row.type, payload: row.payload })),
    );
  }

  /**
   * 多条会话的未决待批数（清单页用）。
   * 只取轮次级事件一次查完，不逐流扫全量。
   */
  async pendingInterruptCounts(streamKeys: readonly string[]): Promise<Map<string, number>> {
    const rows = await listSessionRunEvents(this.db, streamKeys);
    const byStream = new Map<string, { type: string; payload: Record<string, unknown> }[]>();
    for (const row of rows) {
      const list = byStream.get(row.streamKey) ?? [];
      list.push({ type: row.type, payload: row.payload });
      byStream.set(row.streamKey, list);
    }
    const counts = new Map<string, number>();
    for (const streamKey of streamKeys) {
      counts.set(streamKey, derivePendingInterrupts(byStream.get(streamKey) ?? []).length);
    }
    return counts;
  }

  /**
   * 某条会话当前有没有轮次在跑（清单页的状态列）。
   * 取**内存态**：轮次是运行时事实，控制台重启后一律空闲——
   * 上游续上帧会重新开轮，状态自愈。
   */
  latestRunStatus(streamKey: string): "running" | "idle" {
    const state = this.streams.get(streamKey);
    if (state === undefined) {
      return "idle";
    }
    const latest = [...state.runs.values()].at(-1);
    return latest?.status === "open" ? "running" : "idle";
  }

  /** 轮次状态；truncated 表示上游断开且没有终态 */
  runStatus(streamKey: string, runId: string): BusRun["status"] | undefined {
    return this.streams.get(streamKey)?.runs.get(runId)?.status;
  }

  /**
   * 标记一轮为截断：注入没发出去、或上游断了且该轮没有终态。
   * **不补终态事件**——consumer 不得为截断的 run 合成终态。
   */
  markTruncated(streamKey: string, runId: string): void {
    const run = this.streams.get(streamKey)?.runs.get(runId);
    if (run !== undefined && run.status === "open") {
      run.status = "truncated";
    }
  }

  private streamState(streamKey: string): StreamState {
    const existing = this.streams.get(streamKey);
    if (existing !== undefined) {
      return existing;
    }
    const state = createStreamState(streamKey);
    this.streams.set(streamKey, state);
    return state;
  }

  private async append(
    state: StreamState,
    dedupeKey: string,
    events: AgUiEvent[],
  ): Promise<{ duplicate: boolean }> {
    if (events.length === 0) {
      return { duplicate: false };
    }
    const createdAt = this.now();
    const result = await appendSessionEvents(this.db, {
      streamKey: state.streamKey,
      dedupeKey,
      events: events.map((event) => ({
        type: event.type,
        payload: event as unknown as Record<string, unknown>,
      })),
      createdAt,
    });
    if ("duplicate" in result) {
      return { duplicate: true };
    }
    const rows: SessionEventRow[] = [];
    for (const [index, event] of events.entries()) {
      const seq = result.seqs[index];
      if (seq === undefined) {
        continue;
      }
      rows.push({
        streamKey: state.streamKey,
        seq,
        type: event.type,
        payload: event as unknown as Record<string, unknown>,
        createdAt,
      });
    }
    this.subscribers.emit(state.streamKey, rows);
    return { duplicate: false };
  }

  /** 上游断开：该 Agent 名下没有终态的轮次判定为截断，不补终态事件 */
  private truncateRunsOfAgent(agentId: string): void {
    for (const state of this.streams.values()) {
      for (const run of state.runs.values()) {
        if (run.agentId === agentId && run.status === "open") {
          run.status = "truncated";
        }
      }
    }
  }
}
