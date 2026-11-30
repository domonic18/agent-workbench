/**
 * 会话历史：AG-UI 帧 → assistant-ui 的线程消息。
 *
 * 分工（arch/03 §4.11）：
 * - **线上的帧全部交给运行时归约**：推理段（过程行）与正文怎么归成一条消息，
 *   由 assistant-ui 的运行时决定，本目录不重复实现。
 * - **历史要自己归约**：运行时的事件解析会把 `RUN_STARTED` 的 `input` 丢掉
 *   （只留 runId），历史里的用户消息没人补——所以历史自己转成线程消息导入。
 * - **最后一轮不导入、只回放**：待批（`RUN_FINISHED` 的 interrupt 结局）只在
 *   最后一轮里，回放它运行时才认得。回放的那一轮由运行时自己归约，
 *   与线上的行为一致。
 * - **半截的最后一轮不参与回放**：客户端校验「轮次未结束时不得再来 RUN_STARTED」，
 *   回放半截轮会把线上的下一轮真帧挡掉。半截的一轮整段导入成消息，
 *   线上的新轮次从干净的通道起。
 *
 * 归约规则照运行时的那套来：**正文消息 id 变了就另起一条消息，紧跟其前的推理段
 * 归到新消息里**（AG-UI 的 run-aggregator 语义）。于是「过程行 + 正文」是一条
 * 消息，过程行在消息里可折叠。
 */
import type { ThreadAssistantMessagePart, ThreadMessageLike } from "@assistant-ui/react";
import { isRecord, isTypingActivity, readString, type AgUiFrame } from "./protocol.js";

export interface SessionHistory {
  /** 导入运行时的历史消息 */
  messages: ThreadMessageLike[];
  /** 最后一轮的帧：回放用 */
  tail: AgUiFrame[];
}

/** 最后一轮（最后一个 RUN_STARTED）起始的位置；没有轮次则没有尾巴 */
function lastRunStart(frames: readonly AgUiFrame[]): number {
  for (let index = frames.length - 1; index >= 0; index -= 1) {
    if (frames[index]?.type === "RUN_STARTED") {
      return index;
    }
  }
  return frames.length;
}

export function toSessionHistory(frames: readonly AgUiFrame[]): SessionHistory {
  const tailStart = lastRunStart(frames);
  const tail = frames.slice(tailStart);
  const complete = isCompleteRun(tail);
  const builder = new HistoryBuilder();
  if (complete) {
    // 完整的一轮：前面的导入，最后一轮回放
    for (const frame of frames.slice(0, tailStart)) {
      builder.accept(frame);
    }
    const head = tail[0];
    if (head !== undefined) {
      // 尾巴那一轮只补用户消息：它的正文由回放交给运行时归约
      builder.acceptRunStarted(head);
    }
  } else {
    // 半截的一轮不回放：客户端校验「轮次未结束时不得再来 RUN_STARTED」，
    // 回放半截轮会把线上的下一轮真帧挡掉。改成整段导入成消息，
    // 线上的新轮次从干净的通道起。
    for (const frame of frames) {
      builder.accept(frame);
    }
  }
  builder.finish();
  return { messages: builder.messages, tail: complete ? tail : [] };
}

/** 尾巴是不是一轮完整的轮次（有起有收） */
function isCompleteRun(tail: readonly AgUiFrame[]): boolean {
  if (tail.length === 0 || tail[0]?.type !== "RUN_STARTED") {
    return false;
  }
  return tail.some((frame) => frame.type === "RUN_FINISHED");
}

/** 归约过程中的消息段（可变；落进线程消息前再转成只读形状） */
type DraftPart =
  | { type: "text"; id: string; text: string }
  | { type: "reasoning"; id: string; text: string }
  | { type: "data"; name: string; data: unknown };

/** 历史归约器：把一轮轮的帧折成线程消息 */
class HistoryBuilder {
  readonly messages: ThreadMessageLike[] = [];
  /** 正在拼的助手消息 */
  private current: { id: string; parts: DraftPart[] } | undefined;
  /** 还没归入某条消息的推理段 */
  private pending: DraftPart[] = [];
  /** 推理段按 id 索引（内容增量按 id 追加） */
  private readonly reasoning = new Map<string, DraftPart>();
  /** 上一条正文消息的 id */
  private lastTextId: string | undefined;
  private counter = 0;

  accept(frame: AgUiFrame): void {
    switch (frame.type) {
      case "RUN_STARTED":
        this.acceptRunStarted(frame);
        break;
      case "REASONING_MESSAGE_START":
        this.openReasoning(frame);
        break;
      case "REASONING_MESSAGE_CONTENT":
        this.appendReasoning(frame);
        break;
      case "TEXT_MESSAGE_START":
        this.startText(frame);
        break;
      case "TEXT_MESSAGE_CONTENT":
        this.appendText(frame);
        break;
      case "ACTIVITY_SNAPSHOT":
        this.addActivity(frame);
        break;
      case "RUN_FINISHED":
        this.flush();
        break;
      default:
        break;
    }
  }

  /** 一轮开始：收掉上一轮的助手消息，再补这一轮的用户消息 */
  acceptRunStarted(frame: AgUiFrame): void {
    this.flush();
    const input = isRecord(frame.input) ? frame.input : undefined;
    const raw = input !== undefined && Array.isArray(input.messages) ? input.messages : [];
    for (const item of raw) {
      if (!isRecord(item)) {
        continue;
      }
      const content = readString(item.content);
      if (content === undefined) {
        continue;
      }
      this.messages.push({
        id: readString(item.id) ?? `hist_user_${this.counter++}`,
        role: "user",
        content,
      });
    }
  }

  finish(): void {
    this.flush();
  }

  private openReasoning(frame: AgUiFrame): void {
    const id = readString(frame.messageId);
    if (id === undefined || this.reasoning.has(id)) {
      return;
    }
    const part: DraftPart = { type: "reasoning", id, text: "" };
    this.reasoning.set(id, part);
    this.pending.push(part);
  }

  private appendReasoning(frame: AgUiFrame): void {
    const id = readString(frame.messageId);
    const delta = readString(frame.delta);
    if (id === undefined || delta === undefined) {
      return;
    }
    const part = this.reasoning.get(id);
    if (part !== undefined && part.type === "reasoning") {
      part.text += delta;
    }
  }

  private startText(frame: AgUiFrame): void {
    const id = readString(frame.messageId);
    if (id === undefined) {
      return;
    }
    if (this.lastTextId !== undefined && this.lastTextId !== id) {
      // 新的正文消息：另起一条，紧跟其前的推理段跟过去
      this.flush();
      this.openMessage(id);
    } else if (this.current === undefined) {
      this.openMessage(id);
    }
    const current = this.current;
    if (current !== undefined && !current.parts.some((part) => part.type === "text" && part.id === id)) {
      current.parts.push({ type: "text", id, text: "" });
    }
    this.lastTextId = id;
  }

  private appendText(frame: AgUiFrame): void {
    const id = readString(frame.messageId);
    const delta = readString(frame.delta);
    if (id === undefined || delta === undefined || this.current === undefined) {
      return;
    }
    for (const part of this.current.parts) {
      if (part.type === "text" && part.id === id) {
        part.text += delta;
        return;
      }
    }
  }

  /** 活动快照：上游的提问与附件落成消息里的数据段 */
  private addActivity(frame: AgUiFrame): void {
    if (isTypingActivity(frame)) {
      return;
    }
    const activityType = readString(frame.activityType);
    if (activityType === undefined) {
      return;
    }
    if (this.current === undefined) {
      this.current = { id: `hist_activity_${this.counter++}`, parts: [] };
    }
    this.current.parts.push({
      type: "data",
      name: `agui-activity/${activityType}`,
      data: frame.content,
    });
  }

  private openMessage(id: string): void {
    this.current = { id, parts: this.pending };
    this.pending = [];
  }

  private flush(): void {
    const current = this.current;
    this.current = undefined;
    if (current === undefined) {
      return;
    }
    const parts = current.parts
      .filter((part) => {
        if (part.type === "text" || part.type === "reasoning") {
          return part.text.trim() !== "";
        }
        return true;
      })
      .map((part): ThreadAssistantMessagePart => {
        if (part.type === "data") {
          return { type: "data", name: part.name, data: part.data };
        }
        return { type: part.type, id: part.id, text: part.text };
      });
    if (parts.length === 0) {
      return;
    }
    this.messages.push({
      id: current.id,
      role: "assistant",
      content: parts,
      status: { type: "complete", reason: "stop" },
    });
  }
}
