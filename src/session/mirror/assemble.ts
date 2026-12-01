/**
 * 镜像装配：cc-connect 历史增量 + 飞书富媒体 → AG-UI 帧 → 会话总线。
 *
 * 轮次语义（arch/08 §4.4 的镜像形态）：
 * - **一条 user 条目开一轮**（cc-connect 历史里问答按 user 条目分界）；
 *   assistant 条目是该轮的正文，一段一条 TEXT 消息。
 * - **控制台注入的轮已经本地开过**（origin=web）：镜像看到它的 user 条目不重开，
 *   只把答复续写到那一轮上。
 * - **整轮到达后一次落库**（轮询可接受），收轮前留宽限窗口等富媒体补齐——
 *   AG-UI 校验「轮次未结束不得再来 RUN_STARTED」，收轮后就不能再补帧了。
 * - **注入后超时无答复按截断收口**：不补 RUN_FINISHED（与现网「截断流不补终态」
 *   同口径），前端表现为该轮没有答复。
 * - **镜像帧不带 rawEvent**：扇出按原帧类型投递，没有原帧就不会被投回飞书。
 * - **开轮帧与第一批正文同批落库、同一个去重键**：aw-node 丢游标整段重推时，
 *   重推的批次整批去重，不会留下没有 RUN_STARTED 的孤儿 RUN_FINISHED——
 *   所以镜像轮不用 `bus.startRun`（它有自己的去重键，重推会再开一轮）。
 */
import { randomUUID } from "node:crypto";
import { EventType, type Event as AgUiEvent, type RunAgentInput } from "@ag-ui/core";
import type { SessionBus } from "../bus/service.js";
import { runStartedEvent, type BusRun } from "../bus/run.js";

/** 附件在帧里的形状（前端 agui-activity/attachment 渲染器消费） */
export interface MirrorAttachmentContent {
  kind: "image" | "file" | "audio" | "media";
  fileName: string;
  mimeType: string;
  /** 控制台代理地址；字节已落盘 */
  url: string;
  size: number;
}

export interface MirrorAssemblerOptions {
  bus: SessionBus;
  now?: () => number;
  /** 收轮前等附件的宽限窗口 */
  attachmentGraceMs?: number;
  /** 控制台注入后无答复的收口时长 */
  injectionTimeoutMs?: number;
}

interface Turn {
  runId: string;
  /** assembler=镜像自己开的；external=控制台注入时本地开的 */
  source: "assembler" | "external";
  /** 已落过帧的 assistant 条目指纹 */
  emitted: Set<string>;
  /** 已落过帧的附件 message_id */
  attachments: Set<string>;
  /** 最近一次 assistant 内容到达时刻 */
  lastAssistantAt?: number;
  /** 控制台注入发起时刻（external 轮） */
  injectedAt?: number;
}

/** 等不到所属轮次的附件先攒着；下一轮开了再补进去 */
interface PendingAttachment {
  agentId: string;
  attachment: { messageId: string; createdAt: number; content: MirrorAttachmentContent };
  at: number;
}

export interface MirrorEntryInput {
  streamKey: string;
  agentId: string;
  /** 条目内容指纹（sessionKey|role|timestamp|content 的哈希） */
  fingerprint: string;
  entry: { role: "user" | "assistant"; content: string; timestamp: string };
}

export interface MirrorAttachmentInput {
  streamKey: string;
  agentId: string;
  attachment: { messageId: string; createdAt: number; content: MirrorAttachmentContent };
}

export class MirrorAssembler {
  private readonly bus: SessionBus;
  private readonly now: () => number;
  private readonly graceMs: number;
  private readonly injectionTimeoutMs: number;
  private readonly turns = new Map<string, Turn>();
  private readonly pending = new Map<string, PendingAttachment[]>();
  private counter = 0;

  constructor(options: MirrorAssemblerOptions) {
    this.bus = options.bus;
    this.now = options.now ?? Date.now;
    this.graceMs = options.attachmentGraceMs ?? 8_000;
    this.injectionTimeoutMs = options.injectionTimeoutMs ?? 60_000;
  }

  /**
   * 控制台注入后登记：这一轮已经本地开过（`bus.startRun` 落了 RUN_STARTED），
   * 镜像看到它的 user 条目不要再开。必须先开轮再登记——超时截断要落在真实轮次上。
   */
  beginInjectedTurn(streamKey: string, runId: string): void {
    this.turns.set(streamKey, {
      runId,
      source: "external",
      emitted: new Set(),
      attachments: new Set(),
      injectedAt: this.now(),
    });
  }

  /** 收一条历史条目（cc-connect 会话历史增量） */
  async acceptEntry(input: MirrorEntryInput): Promise<void> {
    if (input.entry.role === "user") {
      await this.acceptUser(input);
      return;
    }
    await this.acceptAssistant(input);
  }

  /** 收一条富媒体（飞书群里 bot 发出的图片/文件） */
  async acceptAttachment(input: MirrorAttachmentInput): Promise<void> {
    const turn = this.turns.get(input.streamKey);
    if (turn === undefined) {
      // 还没有所属的轮：攒着等下一轮开了再补（正文通常一两轮询内就到）
      const list = this.pending.get(input.streamKey) ?? [];
      list.push({ agentId: input.agentId, attachment: input.attachment, at: this.now() });
      this.pending.set(input.streamKey, list);
      return;
    }
    if (turn.attachments.has(input.attachment.messageId)) {
      return;
    }
    turn.attachments.add(input.attachment.messageId);
    await this.bus.appendFrames({
      streamKey: input.streamKey,
      runId: turn.runId,
      frames: [this.attachmentFrame(input.attachment)],
      dedupeKey: `mirror:att:${input.attachment.messageId}`,
      agentId: input.agentId,
    });
  }

  /**
   * 定时收口：宽限窗口过期的轮落 RUN_FINISHED；注入超时无答复的轮按截断收口。
   * 由镜像作业周期调用。
   */
  async tick(): Promise<void> {
    const now = this.now();
    for (const [streamKey, turn] of [...this.turns.entries()]) {
      if (
        turn.source === "external" &&
        turn.lastAssistantAt === undefined &&
        turn.injectedAt !== undefined &&
        now - turn.injectedAt > this.injectionTimeoutMs
      ) {
        this.bus.markTruncated(streamKey, turn.runId);
        this.turns.delete(streamKey);
        continue;
      }
      if (turn.lastAssistantAt !== undefined && now - turn.lastAssistantAt > this.graceMs) {
        await this.bus.closeRun(streamKey, turn.runId);
        this.turns.delete(streamKey);
      }
    }
    for (const [streamKey, list] of [...this.pending.entries()]) {
      const alive = list.filter((item) => now - item.at <= this.graceMs * 2);
      if (alive.length === 0) {
        this.pending.delete(streamKey);
      } else {
        this.pending.set(streamKey, alive);
      }
    }
  }

  private async acceptUser(input: MirrorEntryInput): Promise<void> {
    const turn = this.turns.get(input.streamKey);
    if (turn !== undefined) {
      // 上一轮已有正文：user 条目是分界，先收掉旧轮再开新轮；
      // 上一轮还没有正文（控制台刚注入、正文未到）：这条 user 就是注入的回显，跳过
      if (turn.lastAssistantAt !== undefined) {
        await this.bus.closeRun(input.streamKey, turn.runId);
        this.turns.delete(input.streamKey);
      } else {
        return;
      }
    }
    const runId = `run_${randomUUID()}`;
    const messageId = `mirror_u_${(this.counter += 1)}`;
    const run: BusRun = {
      runId,
      streamKey: input.streamKey,
      replyCtx: "",
      origin: "feishu",
      agentId: input.agentId,
      status: "open",
    };
    const runInput: RunAgentInput = {
      threadId: input.streamKey,
      runId,
      messages: [{ id: messageId, role: "user", content: input.entry.content }],
      tools: [],
      context: [],
    };
    const result = await this.bus.appendFrames({
      streamKey: input.streamKey,
      runId,
      frames: [runStartedEvent(run, runInput)],
      dedupeKey: `mirror:usr:${input.fingerprint}`,
      agentId: input.agentId,
    });
    if (result.duplicate) {
      // 重推的旧条目：轮已在库里，不登记内存态——否则会为它补一个孤儿收尾
      return;
    }
    this.turns.set(input.streamKey, {
      runId,
      source: "assembler",
      emitted: new Set(),
      attachments: new Set(),
    });
    await this.flushPending(input.streamKey);
  }

  private async acceptAssistant(input: MirrorEntryInput): Promise<void> {
    if (input.entry.content.trim() === "") {
      return;
    }
    const turn = this.turns.get(input.streamKey);
    if (turn === undefined) {
      // 镜像中途接入（没有 user 条目）：RUN_STARTED 与正文同批落库、同一去重键，
      // 重推时整批去重，不会留下开着的空轮
      const runId = `run_${randomUUID()}`;
      const messageId = `mirror_${(this.counter += 1)}`;
      const run: BusRun = {
        runId,
        streamKey: input.streamKey,
        replyCtx: "",
        origin: "feishu",
        agentId: input.agentId,
        status: "open",
      };
      const result = await this.bus.appendFrames({
        streamKey: input.streamKey,
        runId,
        frames: [
          runStartedEvent(run),
          { type: EventType.TEXT_MESSAGE_START, messageId, role: "assistant" },
          { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta: input.entry.content },
          { type: EventType.TEXT_MESSAGE_END, messageId },
        ],
        dedupeKey: `mirror:txt:${input.fingerprint}`,
        agentId: input.agentId,
      });
      if (result.duplicate) {
        return;
      }
      this.turns.set(input.streamKey, {
        runId,
        source: "assembler",
        emitted: new Set([input.fingerprint]),
        attachments: new Set(),
        lastAssistantAt: this.now(),
      });
      await this.flushPending(input.streamKey);
      return;
    }
    if (turn.emitted.has(input.fingerprint)) {
      return;
    }
    const messageId = `mirror_${(this.counter += 1)}`;
    const result = await this.bus.appendFrames({
      streamKey: input.streamKey,
      runId: turn.runId,
      frames: [
        { type: EventType.TEXT_MESSAGE_START, messageId, role: "assistant" },
        { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta: input.entry.content },
        { type: EventType.TEXT_MESSAGE_END, messageId },
      ],
      dedupeKey: `mirror:txt:${input.fingerprint}`,
      agentId: input.agentId,
    });
    if (result.duplicate) {
      return;
    }
    // 去重键在事件层命中（重推的旧条目）时不动轮次状态：不 bump 宽限计时
    turn.emitted.add(input.fingerprint);
    turn.lastAssistantAt = this.now();
    await this.flushPending(input.streamKey);
  }

  private async flushPending(streamKey: string): Promise<void> {
    const list = this.pending.get(streamKey);
    if (list === undefined || list.length === 0) {
      return;
    }
    this.pending.delete(streamKey);
    for (const item of list) {
      await this.acceptAttachment({
        streamKey,
        agentId: item.agentId,
        attachment: item.attachment,
      });
    }
  }

  private attachmentFrame(attachment: {
    messageId: string;
    createdAt: number;
    content: MirrorAttachmentContent;
  }): AgUiEvent {
    return {
      type: EventType.ACTIVITY_SNAPSHOT,
      messageId: `mirror_act_${(this.counter += 1)}`,
      activityType: "attachment",
      content: attachment.content,
    };
  }
}
