/**
 * 会话事件流的 WebSocket 传输（arch/08 §4.5 的自定义绑定）。
 *
 * AG-UI 官方只有 SSE、没有续传，本项目自写 WS：一帧一个 AG-UI 事件对象，
 * 断线重连带 `after=<seq>` 补齐缺口。游标由传输层持有——只有它知道断线时该从哪续。
 */
import { frameSeq, type AgUiFrame } from "./protocol.js";

export type ConnectionState = "connecting" | "connected" | "reconnecting";

export interface SessionTransportOptions {
  streamKey: string;
  onFrame: (frame: AgUiFrame) => void;
  onState: (state: ConnectionState) => void;
}

/** 重连退避：1s → 2s → 4s → 8s → 30s */
const BACKOFF_MS = [1000, 2000, 4000, 8000, 30000];

export function streamUrl(streamKey: string, afterSeq: number): string {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  const key = encodeURIComponent(streamKey);
  return `${protocol}//${window.location.host}/api/sessions/${key}/stream?after=${afterSeq}`;
}

export class SessionTransport {
  private readonly options: SessionTransportOptions;
  private socket: WebSocket | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private attempt = 0;
  private stopped = true;
  private cursor = 0;

  constructor(options: SessionTransportOptions) {
    this.options = options;
  }

  /** 已消费的最大 seq */
  get lastSeq(): number {
    return this.cursor;
  }

  /** 从指定游标续传 */
  start(fromSeq: number): void {
    this.cursor = fromSeq;
    this.stopped = false;
    this.open();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.socket?.close();
    this.socket = undefined;
  }

  private open(): void {
    if (this.stopped) {
      return;
    }
    this.options.onState(this.attempt === 0 ? "connecting" : "reconnecting");
    const socket = new WebSocket(streamUrl(this.options.streamKey, this.cursor));
    this.socket = socket;
    socket.onopen = () => {
      this.attempt = 0;
      this.options.onState("connected");
    };
    socket.onmessage = (event: MessageEvent) => {
      this.handle(event);
    };
    socket.onclose = () => {
      if (this.socket === socket) {
        this.socket = undefined;
      }
      this.scheduleReconnect();
    };
    socket.onerror = () => {
      socket.close();
    };
  }

  private handle(event: MessageEvent): void {
    if (typeof event.data !== "string") {
      return;
    }
    let frame: AgUiFrame;
    try {
      frame = JSON.parse(event.data) as AgUiFrame;
    } catch {
      return;
    }
    if (typeof frame.type !== "string") {
      return;
    }
    const seq = frameSeq(frame);
    if (seq !== undefined) {
      // 补齐时可能重发；游标只进不退
      if (seq <= this.cursor) {
        return;
      }
      this.cursor = seq;
    }
    this.options.onFrame(frame);
  }

  private scheduleReconnect(): void {
    if (this.stopped) {
      return;
    }
    this.options.onState("reconnecting");
    const delay = BACKOFF_MS[Math.min(this.attempt, BACKOFF_MS.length - 1)];
    this.attempt += 1;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.open();
    }, delay);
  }
}
