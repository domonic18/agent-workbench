/**
 * 自写 AbstractAgent 子类：把会话事件流接进 assistant-ui 的运行时。
 *
 * 分工（arch/03 §4.11）：
 * - **一轮 = 一条通道**：运行时同一时刻只认一条通道；通道从 `RUN_STARTED` 起、
 *   到 `RUN_FINISHED` 止。收到收尾后通道必须结束，否则运行时的 drain 不关，
 *   下一轮永远开不起来。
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
  /** 通道空转：该重开被动通道接下一轮了 */
  onIdle: () => void;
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
  private buffer: AgUiFrame[] = [];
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
      return;
    }
    this.feed(channel, frame);
  }

  /** 处置回注走这条通道：运行时在提交待批应答时调用 */
  override run(input: RunAgentInput): Observable<BaseEvent> {
    const resume = input.resume ?? [];
    // 新一轮的通道是干净的：攒着的帧属于上一轮，混进来会把这一轮顶掉
    return this.openChannel({ onOpen: () => {
      void this.submitDecision(resume);
    } });
  }

  /**
   * 被动通道：接上运行时。
   *
   * 第一次接上时回放历史里最后一轮（刷新后仍要看到那张待批卡）；此后不再回放——
   * 回放会让通道以 RUN_FINISHED 收尾，运行时随即重开通道，再回放又收尾……
   * 于是自转不止。后续的接上只开一条空通道，等线上的下一轮。
   */
  protected override connect(_input: RunAgentInput): Observable<BaseEvent> {
    const replay = this.replayed ? [] : this.options.replay;
    this.replayed = true;
    // 回放的那一轮收尾时通道就关了，攒着的线上帧留给下一条通道
    return this.openChannel({ replay, takeBuffered: replay.length === 0 });
  }

  /** 运行时 abort 时把通道收掉，否则这一轮永远等不到 drain */
  override abortRun(): void {
    const channel = this.channel;
    this.channel = undefined;
    this.options.onRunState(false);
    channel?.subject.complete();
  }

  private openChannel(options: {
    /** 首条通道回放的帧 */
    replay?: readonly AgUiFrame[];
    /** 攒着的线上帧要不要投进这条通道 */
    takeBuffered?: boolean;
    /** 通道开好（没被回放收尾掉）后回调 */
    onOpen?: () => void;
  }): Observable<BaseEvent> {
    return new Observable<BaseEvent>((subscriber) => {
      const subject = new Subject<BaseEvent>();
      const subscription = subject.subscribe(subscriber);
      const channel: Channel = { subject, started: false };
      this.channel = channel;
      const queued = options.takeBuffered === true ? this.buffer.splice(0) : [...(options.replay ?? [])];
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
    // 延后一拍再重开：通道是在运行时自己的调用栈里收的，同步重开会重入运行时。
    // 必须等到**宏任务**再重开：运行时的事件是异步落账的（一条事件一个微任务），
    // 微任务里重开会把还没落账的这一轮顶掉——运行时会中止当前轮，后续事件全丢，
    // 助手消息只剩一个空壳。
    setTimeout(() => {
      this.options.onIdle();
    }, 0);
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
