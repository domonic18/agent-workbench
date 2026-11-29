/**
 * 事件订阅扇出：按流订阅 + 全流订阅。
 *
 * 与总线的职责分开：总线负责轮次与落库，这里只管「谁在听、怎么通知」。
 * 回调抛异常不许打断落库与其它订阅者——记日志后继续。
 */
import type { SessionEventRow } from "../../store/repositories/session-event.js";

export type SessionEventListener = (row: SessionEventRow) => void;

export interface SubscriberLogger {
  warn(payload: unknown, message?: string): void;
}

export class EventSubscribers {
  private readonly byStream = new Map<string, Set<SessionEventListener>>();
  /** 全流订阅者：扇出到飞书这类「不知道有哪些流」的消费者用它 */
  private readonly global = new Set<SessionEventListener>();
  private readonly log: SubscriberLogger;

  constructor(log: SubscriberLogger) {
    this.log = log;
  }

  /** 订阅一条流的落库事件（传输层据此推帧） */
  subscribe(streamKey: string, listener: SessionEventListener): () => void {
    const set = this.byStream.get(streamKey) ?? new Set();
    set.add(listener);
    this.byStream.set(streamKey, set);
    return () => {
      set.delete(listener);
    };
  }

  /** 订阅全部流的事件（扇出消费者用；不需要预先知道有哪些流） */
  subscribeAll(listener: SessionEventListener): () => void {
    this.global.add(listener);
    return () => {
      this.global.delete(listener);
    };
  }

  /** 通知：先本流的订阅者，再全流订阅者 */
  emit(streamKey: string, rows: readonly SessionEventRow[]): void {
    const set = this.byStream.get(streamKey);
    for (const row of rows) {
      if (set !== undefined) {
        for (const listener of set) {
          this.call(listener, row, streamKey);
        }
      }
      for (const listener of this.global) {
        this.call(listener, row, streamKey);
      }
    }
  }

  private call(listener: SessionEventListener, row: SessionEventRow, streamKey: string): void {
    try {
      listener(row);
    } catch (error) {
      this.log.warn({ error, streamKey, seq: row.seq }, "事件订阅回调异常");
    }
  }
}
