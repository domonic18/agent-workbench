import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionTransport, streamUrl } from "./transport.js";

class FakeSocket {
  static instances: FakeSocket[] = [];
  static reset(): void {
    FakeSocket.instances = [];
  }

  readonly url: string;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;

  constructor(url: string) {
    this.url = url;
    FakeSocket.instances.push(this);
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.onclose?.();
  }

  open(): void {
    this.onopen?.();
  }

  emit(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
}

describe("会话事件流传输", () => {
  beforeEach(() => {
    FakeSocket.reset();
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("连上后按 after 游标取帧", () => {
    const transport = new SessionTransport({
      streamKey: "cloud_web:scope:u1",
      onFrame: vi.fn(),
      onState: vi.fn(),
    });
    transport.start(7);
    expect(FakeSocket.instances[0]?.url).toContain("after=7");
    expect(FakeSocket.instances[0]?.url).toContain(
      encodeURIComponent("cloud_web:scope:u1"),
    );
    transport.stop();
  });

  it("按 seq 去重，重复帧不再投递给上层", () => {
    const frames: unknown[] = [];
    const transport = new SessionTransport({
      streamKey: "k",
      onFrame: (frame) => frames.push(frame),
      onState: vi.fn(),
    });
    transport.start(0);
    const socket = FakeSocket.instances[0];
    socket?.open();
    socket?.emit({ type: "TEXT_MESSAGE_CONTENT", metadata: { aw: { seq: 3 } } });
    socket?.emit({ type: "TEXT_MESSAGE_CONTENT", metadata: { aw: { seq: 3 } } });
    socket?.emit({ type: "TEXT_MESSAGE_CONTENT", metadata: { aw: { seq: 4 } } });
    expect(frames).toHaveLength(2);
    expect(transport.lastSeq).toBe(4);
    transport.stop();
  });

  it("断线后按退避重连，并带上已收到的游标", () => {
    const states: string[] = [];
    const transport = new SessionTransport({
      streamKey: "k",
      onFrame: vi.fn(),
      onState: (state) => states.push(state),
    });
    transport.start(0);
    const socket = FakeSocket.instances[0];
    socket?.open();
    socket?.emit({ type: "TEXT_MESSAGE_CONTENT", metadata: { aw: { seq: 5 } } });
    socket?.close();

    expect(states).toContain("reconnecting");
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.instances).toHaveLength(2);
    expect(FakeSocket.instances[1]?.url).toContain("after=5");
    transport.stop();
  });

  it("URL 按页面协议选 ws 或 wss", () => {
    expect(streamUrl("k", 0)).toMatch(/^ws:\/\//);
  });
});
