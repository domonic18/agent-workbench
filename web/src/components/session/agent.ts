/**
 * 自写 AbstractAgent 子类：把会话事件流接进 assistant-ui 的运行时。
 *
 * 分工（arch/03 §4.11）：
 * - 运行时**只吃轮次级事件**（RUN_STARTED / RUN_FINISHED）。它负责待批协议，
 *   正文与过程行由本目录的视图模型从原始帧自己归约——assistant-ui 的消息层
 *   不认 user 角色、快照不删消息、原帧类型也拿不到（protocol.ts 头注）。
 * - 通道模型（实测约束见 arch/03 §4.11）：
 *   运行时同一时刻只认一条通道；**一轮 = 一条通道**（RUN_STARTED 起、
 *   RUN_FINISHED 止）。收到收尾后通道必须结束，否则运行时的 drain 不关，
 *   下一轮永远开不起来。
 * - 首条通道回放历史里**最后一轮**的轮次级事件：待批是历史的一部分，
 *   刷新后仍要能看到那张卡。**只回放一次**——回放会让通道收尾，运行时随即
 *   重开通道，再回放又收尾，自转不止。
 */
import { AbstractAgent, type BaseEvent, type RunAgentInput } from "@ag-ui/client";
import { Observable, Subject } from "rxjs";
import type { SessionDecision } from "../../api/sessions.js";
import { isRunLevelFrame, lastRunFrames, type AgUiFrame } from "./protocol.js";

/** 没有通道时最多缓存多少帧 */
const BUFFER_LIMIT = 500;

export interface SessionAgentOptions {
  streamKey: string;
  /** 全量历史（首条通道只回放最后一轮的轮次级事件） */
  history: readonly AgUiFrame[];
  /** 回注上游的待批处置；"already" 表示服务端已处置过（幂等重放） */
  onDecision: (interruptId: string, decision: SessionDecision) => Promise<"accepted" | "already">;
  /** 通道空转：该重开被动通道接下一轮了 */
  onIdle: () => void;
  onError: (error: Error) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInterruptOutcome(frame: AgUiFrame): boolean {
  return isRecord(frame.outcome) && frame.outcome.type === "interrupt";
}

function readDecision(payload: unknown): SessionDecision | undefined {
  if (!isRecord(payload)) {
    return undefined;
  }
  const decision = payload.decision;
  return decision === "allow" ||
    decision === "deny" ||
    decision === "allow_all" ||
    decision === "cancel"
    ? decision
    : undefined;
}

/** 一条通道：绑定一轮，收到该轮的 RUN_FINISHED 就收掉 */
interface Channel {
  subject: Subject<BaseEvent>;
  /** 已见到 RUN_STARTED（没见到就不认 RUN_FINISHED） */
  started: boolean;
}

export class SessionAgent extends AbstractAgent {
  private readonly options: SessionAgentOptions;
  private readonly listeners = new Set<(frame: AgUiFrame) => void>();
  private channel: Channel | undefined;
  private buffer: AgUiFrame[] = [];
  /** 历史回放只做一次：重复回放会让运行时反复重开通道（自转） */
  private replayed = false;

  constructor(options: SessionAgentOptions) {
    super({ threadId: options.streamKey, agentId: "console" });
    this.options = options;
  }

  /** 订阅原始帧（显示层用；assistant-ui 的消息层拿不到原帧类型） */
  onFrame(listener: (frame: AgUiFrame) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 传输层收到帧：先给显示层，再投进当前通道 */
  pushFrame(frame: AgUiFrame): void {
    for (const listener of this.listeners) {
      try {
        listener(frame);
      } catch (error) {
        this.options.onError(error instanceof Error ? error : new Error(String(error)));
      }
    }
    if (!isRunLevelFrame(frame)) {
      return;
    }
    const channel = this.channel;
    if (channel === undefined) {
      this.buffer.push(frame);
      if (this.buffer.length > BUFFER_LIMIT) {
        this.buffer.splice(0, this.buffer.length - BUFFER_LIMIT);
      }
      return;
    }
    this.feed(channel, frame);
  }

  /** 处置回注走这条通道：运行时在提交待批应答时调用 */
  override run(input: RunAgentInput): Observable<BaseEvent> {
    const resume = input.resume ?? [];
    return this.openChannel([], () => {
      void this.submitDecision(resume);
    });
  }

  /**
   * 被动通道：接上运行时。
   *
   * 第一次接上时回放历史里最后一轮（刷新后仍要看到那张待批卡）；此后不再回放——
   * 回放会让通道以 RUN_FINISHED 收尾，运行时随即重开通道，再回放又收尾……
   * 于是自转不止。后续的接上只开一条空通道，等线上的下一轮。
   */
  protected override connect(_input: RunAgentInput): Observable<BaseEvent> {
    const replay = this.replayed ? [] : lastRunFrames(this.options.history);
    this.replayed = true;
    return this.openChannel(replay);
  }

  /** 运行时 abort 时把通道收掉，否则这一轮永远等不到 drain */
  override abortRun(): void {
    const channel = this.channel;
    this.channel = undefined;
    channel?.subject.complete();
  }

  private openChannel(replay: readonly AgUiFrame[], onOpen?: () => void): Observable<BaseEvent> {
    return new Observable<BaseEvent>((subscriber) => {
      const subject = new Subject<BaseEvent>();
      const subscription = subject.subscribe(subscriber);
      const channel: Channel = { subject, started: false };
      this.channel = channel;
      const queued = [...replay, ...this.buffer.splice(0)];
      let closed = false;
      for (const frame of queued) {
        this.feed(channel, frame);
        if (this.channel !== channel) {
          closed = true;
          break;
        }
      }
      if (!closed) {
        onOpen?.();
      }
      return () => {
        subscription.unsubscribe();
        if (this.channel === channel) {
          this.channel = undefined;
        }
      };
    });
  }

  /** 把一帧投进通道：没开轮不认收尾，收到收尾就关通道 */
  private feed(channel: Channel, frame: AgUiFrame): void {
    if (frame.type === "RUN_STARTED") {
      channel.started = true;
      channel.subject.next(frame as BaseEvent);
      return;
    }
    if (!channel.started) {
      return;
    }
    channel.subject.next(frame as BaseEvent);
    this.closeChannel(channel, frame);
  }

  private closeChannel(channel: Channel, frame: AgUiFrame): void {
    if (this.channel === channel) {
      this.channel = undefined;
    }
    channel.subject.complete();
    if (isInterruptOutcome(frame)) {
      // 待批未处置：不能再开新轮（运行时也会拒），等处置后由 resume 通道接手
      return;
    }
    // 延后一拍再重开：通道是在运行时自己的调用栈里收的，同步重开会重入运行时
    queueMicrotask(() => {
      this.options.onIdle();
    });
  }

  private async submitDecision(resume: readonly { interruptId: string; status: string; payload?: unknown }[]): Promise<void> {
    const entry = resume.find((item) => item.status === "resolved");
    if (entry === undefined) {
      return;
    }
    const decision = readDecision(entry.payload);
    if (decision === undefined) {
      return;
    }
    try {
      await this.options.onDecision(entry.interruptId, decision);
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      this.options.onError(failure);
      this.channel?.subject.error(failure);
    }
  }
}
