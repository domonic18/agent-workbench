/**
 * 自写 AbstractAgent 子类：把会话事件流接进 assistant-ui 的运行时。
 *
 * 分工（arch/03 §4.11）：
 * - **一轮 = 一条通道**：运行时同一时刻只认一条通道；通道从 `RUN_STARTED` 起、
 *   到 `RUN_FINISHED` 止。收到收尾后通道必须结束，否则运行时的 drain 不关，
 *   下一轮永远开不起来。
 * - **一轮 = 一个 run**：运行时的 run 在**该轮的帧到达时**才开，不是在页面加载时
 *   开一条空通道一直挂着。run 开的那一刻会记下当时的线程头，助手消息就挂在它
 *   下面——所以本地追加的用户消息必须在那之前落进线程，答复才会排在用户消息
 *   **后面**（挂在旧线程头下就会排到前面去）。
 * - **通道喂全部帧**：正文与过程行都经运行时归约（推理段与正文归一条消息）。
 *   运行时的事件解析会丢掉 `RUN_STARTED` 的 `input`，所以用户消息由客户端补：
 *   历史导入（history.ts）、本轮发送本地追加（runtime.tsx）。
 * - **首条通道回放历史里最后一轮**：待批是历史的一部分，刷新后仍要能看到那张卡。
 *   只回放**完整**的一轮——跑了一半的那轮不参与回放（history.ts 整段导入成消息），
 *   线上的新轮次从干净的通道起。**只回放一次**——回放会让通道收尾，运行时随即
 *   重开通道，再回放又收尾，自转不止。
 */
import { AbstractAgent, type BaseEvent, type RunAgentInput } from "@ag-ui/client";
import { Observable, Subject } from "rxjs";
import type { SessionDecision } from "../../api/sessions.js";
import { isRecord, isTypingActivity, type AgUiFrame } from "./protocol.js";

/** 没有通道时最多缓存多少帧 */
const BUFFER_LIMIT = 500;

export interface SessionAgentOptions {
  streamKey: string;
  /** 历史里最后一轮的帧（首条通道回放用） */
  replay: readonly AgUiFrame[];
  /** 回注上游的待批处置；"already" 表示服务端已处置过（幂等重放） */
  onDecision: (interruptId: string, decision: SessionDecision) => Promise<"accepted" | "already">;
  /** 该开一轮了：攒着的帧得有人接 */
  onNeedRun: () => void;
  /** 轮次状态变化（`RUN_STARTED` → `RUN_FINISHED`） */
  onRunState: (running: boolean) => void;
  onError: (error: Error) => void;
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
  /** 已见到 RUN_STARTED（没见到就不认后续帧） */
  started: boolean;
}

export class SessionAgent extends AbstractAgent {
  private readonly options: SessionAgentOptions;
  private channel: Channel | undefined;
  /** 没有通道时攒着的帧：按轮排队，一轮一段 */
  private buffer: AgUiFrame[] = [];
  /** 已经请运行时开轮了，别重复请 */
  private runRequested = false;
  /** 历史回放只做一次：重复回放会让运行时反复重开通道（自转） */
  private replayed = false;

  constructor(options: SessionAgentOptions) {
    super({ threadId: options.streamKey, agentId: "console" });
    this.options = options;
  }

  /** 传输层收到帧：投进当前通道；没有通道就先攒着 */
  pushFrame(frame: AgUiFrame): void {
    const channel = this.channel;
    if (channel === undefined) {
      this.buffer.push(frame);
      if (this.buffer.length > BUFFER_LIMIT) {
        this.buffer.splice(0, this.buffer.length - BUFFER_LIMIT);
      }
      this.requestRun();
      return;
    }
    this.feed(channel, frame);
  }

  /** 处置回注走这条通道：运行时在提交待批应答时调用 */
  override run(input: RunAgentInput): Observable<BaseEvent> {
    const resume = input.resume ?? [];
    // 新一轮的通道是干净的：攒着的帧属于别的轮，混进来会把这一轮顶掉
    return this.openChannel({ onOpen: () => {
      void this.submitDecision(resume);
    } });
  }

  /**
   * 被动通道：接上运行时。
   *
   * 第一次接上时回放历史里最后一轮（刷新后仍要看到那张待批卡）；此后不再回放——
   * 回放会让通道以 RUN_FINISHED 收尾，运行时随即重开通道，再回放又收尾……
   * 于是自转不止。后续的接上只接攒着的那一轮。
   */
  protected override connect(_input: RunAgentInput): Observable<BaseEvent> {
    const replay = this.replayed ? [] : this.options.replay;
    this.replayed = true;
    // 首条通道回放历史里最后一轮；之后的通道接攒着的那一轮
    const queued = replay.length === 0 ? this.takeRound() : [...replay];
    // 没有帧可接就立刻收掉：空通道一直挂着，这一轮的线程头就停在旧处，
    // 答复会挂到用户消息前面去（该轮该跟着帧走，帧到了才另开一轮）。
    return this.openChannel({ queued, closeIfEmpty: true });
  }

  /** 运行时 abort 时把通道收掉，否则这一轮永远等不到 drain */
  override abortRun(): void {
    const channel = this.channel;
    this.channel = undefined;
    this.options.onRunState(false);
    channel?.subject.complete();
  }

  /** 请运行时开一轮：帧到了却没通道接 */
  private requestRun(): void {
    if (this.runRequested || this.channel !== undefined) {
      return;
    }
    this.runRequested = true;
    // 延后一拍再开：运行时的落账是异步的（一条事件一个微任务），当场开轮会把
    // 上一轮顶掉——助手消息只剩一个空壳。宏任务里开才安全。
    setTimeout(() => {
      this.runRequested = false;
      if (this.channel !== undefined) {
        return;
      }
      this.options.onNeedRun();
    }, 0);
  }

  /** 取出一轮：到 RUN_FINISHED 为止；后面还有轮就留在缓冲区 */
  private takeRound(): AgUiFrame[] {
    const end = this.buffer.findIndex((frame) => frame.type === "RUN_FINISHED");
    if (end === -1) {
      return this.buffer.splice(0);
    }
    return this.buffer.splice(0, end + 1);
  }

  private openChannel(options: {
    /** 通道开起来就先投的帧 */
    queued?: readonly AgUiFrame[];
    /** 没有帧可接时立刻收掉这条通道 */
    closeIfEmpty?: boolean;
    /** 通道开好（没被回放收尾掉）后回调 */
    onOpen?: () => void;
  }): Observable<BaseEvent> {
    return new Observable<BaseEvent>((subscriber) => {
      const subject = new Subject<BaseEvent>();
      const subscription = subject.subscribe(subscriber);
      const queued = options.queued ?? [];
      if (queued.length === 0 && options.closeIfEmpty === true) {
        subject.complete();
        return () => {
          subscription.unsubscribe();
        };
      }
      const channel: Channel = { subject, started: false };
      this.channel = channel;
      let closed = false;
      for (const frame of queued) {
        this.feed(channel, frame);
        if (this.channel !== channel) {
          closed = true;
          break;
        }
      }
      if (!closed) {
        options.onOpen?.();
      }
      return () => {
        subscription.unsubscribe();
        if (this.channel === channel) {
          this.channel = undefined;
        }
      };
    });
  }

  /** 把一帧投进通道：没开轮不认后续帧，收到收尾就关通道 */
  private feed(channel: Channel, frame: AgUiFrame): void {
    if (isTypingActivity(frame)) {
      // 输入态只是状态，不是消息：落进消息流会多一个空壳
      return;
    }
    if (frame.type === "RUN_STARTED") {
      channel.started = true;
      channel.subject.next(frame as BaseEvent);
      this.options.onRunState(true);
      return;
    }
    if (!channel.started) {
      return;
    }
    channel.subject.next(frame as BaseEvent);
    if (frame.type !== "RUN_FINISHED") {
      return;
    }
    this.options.onRunState(false);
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
    // 下一轮的帧可能已经攒在缓冲区里：请运行时再开一轮。
    // **不主动开空轮**——空轮的线程头是旧的，答复会挂到用户消息前面去。
    if (this.buffer.length > 0) {
      this.requestRun();
    }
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
