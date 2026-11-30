import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { getSession, sendSessionAction, sendSessionMessage } from "../../api/sessions.js";
import { SessionAgent } from "./agent.js";
import { SessionRuntimeProvider } from "./runtime.js";
import { SessionThread } from "./SessionThread.js";

vi.mock("../../api/sessions.js", async () => {
  const actual = await vi.importActual<typeof import("../../api/sessions.js")>(
    "../../api/sessions.js",
  );
  return {
    ...actual,
    getSession: vi.fn(),
    sendSessionAction: vi.fn(),
    sendSessionMessage: vi.fn(),
  };
});

class FakeSocket {
  static instances: FakeSocket[] = [];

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

const session = {
  streamKey: "cloud_web:scope:u1",
  agentId: "agent-1",
  origin: "web" as const,
  chatId: null,
  updatedAt: 1,
};

const runStarted = {
  type: "RUN_STARTED",
  threadId: session.streamKey,
  runId: "r1",
  input: {
    threadId: session.streamKey,
    runId: "r1",
    messages: [{ id: "msg_1", role: "user", content: "在吗" }],
    tools: [],
    context: [],
  },
};

/** 过程行：上游预览落在 AG-UI 的推理段 */
const reasoningStart = { type: "REASONING_START", messageId: "rsn_1" };
const reasoningMessageStart = {
  type: "REASONING_MESSAGE_START",
  messageId: "rsn_1",
  role: "reasoning",
};
const reasoningContent = {
  type: "REASONING_MESSAGE_CONTENT",
  messageId: "rsn_1",
  delta: "正在看…",
};
const reasoningEnd = { type: "REASONING_MESSAGE_END", messageId: "rsn_1" };
/** 推理段的外层跨度：客户端校验 RUN_FINISHED 时不得有开着的推理段 */
const reasoningSpanEnd = { type: "REASONING_END", messageId: "rsn_1" };

const textStart = { type: "TEXT_MESSAGE_START", messageId: "msg_2", role: "assistant" };
const textContent = { type: "TEXT_MESSAGE_CONTENT", messageId: "msg_2", delta: "答复" };
const textEnd = { type: "TEXT_MESSAGE_END", messageId: "msg_2" };

const interruptFinish = {
  type: "RUN_FINISHED",
  threadId: session.streamKey,
  runId: "r1",
  outcome: {
    type: "interrupt",
    interrupts: [{ id: "i1", reason: "permission_request", message: "要执行删除吗" }],
  },
};

const successFinish = {
  type: "RUN_FINISHED",
  threadId: session.streamKey,
  runId: "r1",
  outcome: { type: "success" },
};

function rows(frames: unknown[]): { seq: number; payload: unknown }[] {
  return frames.map((payload, index) => ({ seq: index + 1, payload }));
}

function renderSession(children: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <SessionRuntimeProvider streamKey={session.streamKey}>
        {children}
      </SessionRuntimeProvider>
    </QueryClientProvider>,
  );
}

describe("会话屏运行时", () => {
  beforeEach(() => {
    FakeSocket.instances = [];
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.mocked(getSession).mockReset();
    vi.mocked(sendSessionAction).mockReset();
    vi.mocked(sendSessionMessage).mockReset();
    vi.mocked(sendSessionAction).mockResolvedValue({});
  });

  afterEach(() => {
    cleanup();
  });

  it("历史里的待批在刷新后仍然可见，处置走 resume", async () => {
    vi.mocked(getSession).mockResolvedValue({
      session,
      events: rows([
        runStarted,
        reasoningStart,
        reasoningMessageStart,
        reasoningContent,
        reasoningEnd,
        reasoningSpanEnd,
        textStart,
        textContent,
        textEnd,
        interruptFinish,
      ]),
    } as never);

    renderSession(<SessionThread />);

    expect(await screen.findByText("在吗")).toBeDefined();
    expect(await screen.findByText("要执行删除吗")).toBeDefined();

    const allow = screen.getByRole("button", { name: "允许" });
    await act(async () => {
      allow.click();
    });

    await waitFor(() => {
      expect(sendSessionAction).toHaveBeenCalledWith(session.streamKey, "i1", "allow");
    });
  });

  it("过程行落成推理段，与正文同属一条助手消息", async () => {
    vi.mocked(getSession).mockResolvedValue({
      session,
      events: rows([
        runStarted,
        reasoningStart,
        reasoningMessageStart,
        reasoningContent,
        reasoningEnd,
        reasoningSpanEnd,
        textStart,
        textContent,
        textEnd,
      ]),
    } as never);

    renderSession(<SessionThread />);

    expect(await screen.findByText("在吗")).toBeDefined();
    expect(await screen.findByText("答复")).toBeDefined();
    // 过程行收在折叠组里
    expect(screen.getByText(/过程 1 行/)).toBeDefined();
    expect(screen.queryByText("正在看…")).toBeNull();
  });

  it("断线后状态显示连接中断而不是就绪", async () => {
    vi.mocked(getSession).mockResolvedValue({
      session,
      events: rows([
        runStarted,
        reasoningStart,
        reasoningMessageStart,
        reasoningContent,
        reasoningEnd,
        reasoningSpanEnd,
        textStart,
        textContent,
        textEnd,
        successFinish,
      ]),
    } as never);

    renderSession(<SessionThread />);
    expect(await screen.findByText("答复")).toBeDefined();

    const socket = FakeSocket.instances[0];
    await act(async () => {
      socket?.open();
    });
    expect(await screen.findByText("就绪")).toBeDefined();

    act(() => {
      socket?.close();
    });

    expect(await screen.findByText("连接中断")).toBeDefined();
    expect(screen.queryByText("就绪")).toBeNull();
  });

  it("发消息走会话输入接口，用户消息先上屏", async () => {
    vi.mocked(getSession).mockResolvedValue({
      session,
      events: rows([
        runStarted,
        reasoningStart,
        reasoningMessageStart,
        reasoningContent,
        reasoningEnd,
        reasoningSpanEnd,
        textStart,
        textContent,
        textEnd,
        successFinish,
      ]),
    } as never);
    vi.mocked(sendSessionMessage).mockResolvedValue({ runId: "r2" });

    renderSession(<SessionThread />);
    const input = await screen.findByLabelText("消息");
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value",
      )?.set;
      setter?.call(input, "帮我看看");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const send = screen.getByRole("button", { name: "发送" });
    await act(async () => {
      send.click();
    });

    await waitFor(() => {
      expect(sendSessionMessage).toHaveBeenCalledWith(session.streamKey, "帮我看看");
    });
    expect(await screen.findByText("帮我看看")).toBeDefined();
  });

  it("历史里已结束的轮次不会让运行时反复重开通道", async () => {
    vi.mocked(getSession).mockResolvedValue({
      session,
      events: rows([
        runStarted,
        reasoningStart,
        reasoningMessageStart,
        reasoningContent,
        reasoningEnd,
        reasoningSpanEnd,
        textStart,
        textContent,
        textEnd,
        successFinish,
      ]),
    } as never);

    // 回放会让通道以 RUN_FINISHED 收尾，运行时随即重开通道——再回放又收尾……
    // 接上次数有界才说明没有自转
    const connect = vi.spyOn(
      SessionAgent.prototype as unknown as { connect: (input: unknown) => unknown },
      "connect",
    );

    renderSession(<SessionThread />);
    expect(await screen.findByText("在吗")).toBeDefined();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(connect.mock.calls.length).toBeLessThanOrEqual(2);
    connect.mockRestore();
  });

  it("上一轮被截断时，线上来的新轮次仍能接上", async () => {
    vi.mocked(getSession).mockResolvedValue({
      session,
      events: rows([runStarted]),
    } as never);

    renderSession(<SessionThread />);
    expect(await screen.findByText("在吗")).toBeDefined();
    const socket = FakeSocket.instances[0];
    act(() => {
      socket?.open();
    });
    await act(async () => {
      socket?.emit({
        type: "RUN_STARTED",
        threadId: session.streamKey,
        runId: "r2",
        input: {
          threadId: session.streamKey,
          runId: "r2",
          messages: [{ id: "msg_9", role: "user", content: "接着说" }],
          tools: [],
          context: [],
        },
      });
      socket?.emit({
        type: "TEXT_MESSAGE_START",
        threadId: session.streamKey,
        runId: "r2",
        messageId: "msg_10",
        role: "assistant",
      });
      socket?.emit({
        type: "TEXT_MESSAGE_CONTENT",
        threadId: session.streamKey,
        runId: "r2",
        messageId: "msg_10",
        delta: "接着答",
      });
      socket?.emit({
        type: "TEXT_MESSAGE_END",
        threadId: session.streamKey,
        runId: "r2",
        messageId: "msg_10",
      });
      socket?.emit({
        type: "RUN_FINISHED",
        threadId: session.streamKey,
        runId: "r2",
        outcome: { type: "success" },
      });
    });

    expect(await screen.findByText("接着答")).toBeDefined();
    // 截断的一轮若被回放，客户端会拒掉线上这一轮（轮次未结束不得再来 RUN_STARTED）
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
