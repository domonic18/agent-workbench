/**
 * 扇出到飞书（arch/08 §5）：会话事件 → 飞书消息 → 既有发件箱。
 *
 * 扇出是**一对多**且**不回滚事件**：事件已在库里，投递失败进发件箱 `retry_wait`，
 * 恢复后补投。两个面看到的 `seq` 序列来自同一张 `session_event` 表，必然一致。
 *
 * 只有绑定了飞书群的会话才投；Web 起源的会话没有群，跳过。
 *
 * **只投收尾与待批**（arch/08 §5.1）：过程行不进飞书。上游收尾会**撤预览再以
 * `reply` 重发全文**——预览是过程行（`preview_start` / `update_message` 帧），
 * 正文是 `reply` 帧。两者在事件流里靠**原帧类型**区分（arch/08 §4.5 ③：
 * 原帧存档供后补解析），不靠事件类型猜。
 *
 * 宿主形态（hosted）的帧没有原帧（`rawEvent` 缺席）：其文本消息都是后端 CLI
 * 的最终回答，按会话形态判定为正文。整条处理链串行，保证形态查询落定后
 * 才处理后续的 `TEXT_MESSAGE_CONTENT` / `TEXT_MESSAGE_END`。
 */
import { enqueuePush } from "../../reliability/outbox.js";
import type { Db } from "../../store/database.js";
import { findAgentConversation } from "../../store/repositories/agent-conversation.js";
import { findSessionConversation } from "../../store/repositories/session-conversation.js";
import type { SessionEventRow } from "../../store/repositories/session-event.js";
import type { SessionBus } from "../bus/service.js";
import { renderSessionInterrupt, renderSessionText } from "./render.js";

export interface FeishuFanoutLogger {
  info(payload: unknown, message?: string): void;
  warn(payload: unknown, message?: string): void;
  error(payload: unknown, message?: string): void;
}

export interface FeishuFanoutOptions {
  db: Db;
  bus: SessionBus;
  now?: () => number;
  log?: FeishuFanoutLogger;
}

export interface FeishuFanout {
  start(): void;
  stop(): void;
}

interface InterruptLike {
  id: string;
  reason: string;
  message?: string;
}

/** 一条流上的扇出中间态 */
interface StreamState {
  streamKey: string;
  /** 消息 id → 正文增量累积（AG-UI 的 `TEXT_MESSAGE_END` 不带正文） */
  accumulating: Map<string, string>;
  /** 正文消息 id：原帧是上游 `reply` 的消息。只有它们进飞书 */
  finalMessages: Set<string>;
}

export function createFeishuFanout(options: FeishuFanoutOptions): FeishuFanout {
  const now = options.now ?? Date.now;
  const log = options.log ?? { info: () => undefined, warn: () => undefined, error: () => undefined };
  const streams = new Map<string, StreamState>();
  let tail: Promise<unknown> = Promise.resolve();
  let unsubscribe: (() => void) | undefined;

  function enqueue(task: () => Promise<void>): void {
    tail = tail.then(task).catch((error: unknown) => {
      log.error({ error }, "飞书扇出失败");
    });
  }

  function stateOf(streamKey: string): StreamState {
    const existing = streams.get(streamKey);
    if (existing !== undefined) {
      return existing;
    }
    const created: StreamState = {
      streamKey,
      accumulating: new Map(),
      finalMessages: new Set(),
    };
    streams.set(streamKey, created);
    return created;
  }

  function readInterrupts(payload: Record<string, unknown>): InterruptLike[] {
    const outcome = payload.outcome;
    if (typeof outcome !== "object" || outcome === null) {
      return [];
    }
    const interrupts = (outcome as Record<string, unknown>).interrupts;
    if (!Array.isArray(interrupts)) {
      return [];
    }
    return interrupts.filter((item): item is InterruptLike => {
      if (typeof item !== "object" || item === null) {
        return false;
      }
      const candidate = item as Record<string, unknown>;
      return typeof candidate.id === "string" && typeof candidate.reason === "string";
    });
  }

  /** 事件存档里的上游原帧类型；没有原帧（内部事件）返回 undefined */
  function rawFrameType(payload: Record<string, unknown>): string | undefined {
    const raw = payload.rawEvent;
    if (typeof raw !== "object" || raw === null) {
      return undefined;
    }
    const type = (raw as Record<string, unknown>).type;
    return typeof type === "string" ? type : undefined;
  }

  async function deliver(
    streamKey: string,
    seq: number,
    message: ReturnType<typeof renderSessionText> | ReturnType<typeof renderSessionInterrupt>,
  ): Promise<void> {
    const binding = await findSessionConversation(options.db, streamKey);
    if (binding === undefined || binding.chatId === null) {
      return;
    }
    // 镜像形态不扇出：控制台看到的飞书内容本来就是 cc-connect 自己发进群里的，
    // 再投一遍等于把 Agent 的答复复读给全群。宿主形态由控制台自己的后端 CLI 产出，
    // 正是要投回群里的内容，不因残留的镜像开关被拦。
    const conversation = await findAgentConversation(options.db, binding.agentId);
    if (conversation?.mode !== "hosted" && conversation?.mirrorEnabled === true) {
      return;
    }
    await enqueuePush(options.db, {
      idempotencyKey: `session:${streamKey}:${seq}`,
      kind: "session_event",
      chatId: binding.chatId,
      // 投递身份：该 Agent 自己的 bot（托管形态）——群里回话的是 Agent，不是控制台
      agentId: binding.agentId,
      ...(message.kind === "text" ? { text: message.text } : { card: message.card }),
      uuid: `${streamKey}:${seq}`,
      now: now(),
    });
  }

  /** 宿主形态的帧没有原帧可判：按会话形态认正文 */
  async function isHostedStream(streamKey: string): Promise<boolean> {
    const binding = await findSessionConversation(options.db, streamKey);
    if (binding === undefined) {
      return false;
    }
    const conversation = await findAgentConversation(options.db, binding.agentId);
    return conversation?.mode === "hosted";
  }

  async function handle(row: SessionEventRow): Promise<void> {
    const payload = row.payload;
    const type = payload.type;
    const state = stateOf(row.streamKey);

    if (type === "TEXT_MESSAGE_START") {
      const messageId = payload.messageId;
      if (typeof messageId !== "string") {
        return;
      }
      // 原帧是 `reply` 的才是正文；预览帧（preview_start / update_message）不投。
      // 宿主形态没有原帧，文本消息都是最终回答
      if (rawFrameType(payload) === "reply" || (await isHostedStream(row.streamKey))) {
        state.finalMessages.add(messageId);
      }
      return;
    }

    if (type === "TEXT_MESSAGE_CONTENT") {
      const messageId = payload.messageId;
      const delta = payload.delta;
      if (typeof messageId !== "string" || typeof delta !== "string") {
        return;
      }
      if (!state.finalMessages.has(messageId)) {
        return;
      }
      state.accumulating.set(messageId, (state.accumulating.get(messageId) ?? "") + delta);
      return;
    }

    if (type === "TEXT_MESSAGE_END") {
      const messageId = payload.messageId;
      if (typeof messageId !== "string") {
        return;
      }
      const isFinal = state.finalMessages.delete(messageId);
      const text = state.accumulating.get(messageId) ?? "";
      state.accumulating.delete(messageId);
      if (!isFinal || text === "") {
        return;
      }
      await deliver(row.streamKey, row.seq, renderSessionText(text));
      return;
    }

    if (type === "RUN_FINISHED") {
      const interrupts = readInterrupts(payload);
      if (interrupts.length === 0) {
        return;
      }
      await deliver(row.streamKey, row.seq, renderSessionInterrupt(interrupts, row.streamKey));
    }
  }

  return {
    start() {
      if (unsubscribe !== undefined) {
        return;
      }
      // 逐条串行：TEXT_MESSAGE_START 可能要查形态，后续增量必须排在它后面
      unsubscribe = options.bus.subscribeAll((row) => {
        enqueue(() => handle(row));
      });
    },
    stop() {
      unsubscribe?.();
      unsubscribe = undefined;
    },
  };
}
