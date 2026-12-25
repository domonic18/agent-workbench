/**
 * 会话屏测试的共用夹具：假 WebSocket、历史事件、渲染容器。
 *
 * 单独一个模块是为了让测试文件本身别太长——两个测试文件共用同一套夹具。
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import type { ReactNode } from "react";
import type { AgUiFrame } from "./protocol.js";
import { SessionRuntimeProvider } from "./runtime.js";

/** 假 WebSocket：测试自己往里塞帧 */
export class FakeSocket {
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

export const session = {
  streamKey: "cloud_web:scope:u1",
  agentId: "agent-1",
  origin: "web" as const,
  chatId: null,
  updatedAt: 1,
  surface: "managed" as const,
};

export const runStarted = {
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
export const reasoningStart = { type: "REASONING_START", messageId: "rsn_1" };
export const reasoningMessageStart = {
  type: "REASONING_MESSAGE_START",
  messageId: "rsn_1",
  role: "reasoning",
};
export const reasoningContent = {
  type: "REASONING_MESSAGE_CONTENT",
  messageId: "rsn_1",
  delta: "正在看…",
};
export const reasoningEnd = { type: "REASONING_MESSAGE_END", messageId: "rsn_1" };
/** 推理段的外层跨度：客户端校验 RUN_FINISHED 时不得有开着的推理段 */
export const reasoningSpanEnd = { type: "REASONING_END", messageId: "rsn_1" };

export const textStart = { type: "TEXT_MESSAGE_START", messageId: "msg_2", role: "assistant" };
export const textContent = { type: "TEXT_MESSAGE_CONTENT", messageId: "msg_2", delta: "答复" };
export const textEnd = { type: "TEXT_MESSAGE_END", messageId: "msg_2" };

export const interruptFinish = {
  type: "RUN_FINISHED",
  threadId: session.streamKey,
  runId: "r1",
  outcome: {
    type: "interrupt",
    interrupts: [{ id: "i1", reason: "permission_request", message: "要执行删除吗" }],
  },
};

export const successFinish = {
  type: "RUN_FINISHED",
  threadId: session.streamKey,
  runId: "r1",
  outcome: { type: "success" },
};

/** 事件行：seq 从 1 起 */
export function rows(frames: unknown[]): { seq: number; payload: unknown }[] {
  return frames.map((payload, index) => ({ seq: index + 1, payload }));
}

/** 一轮完整的帧：RUN_STARTED 起，RUN_FINISHED 止 */
export function runFrames(runId: string, messageId: string, text: string): AgUiFrame[] {
  return [
    {
      type: "RUN_STARTED",
      threadId: session.streamKey,
      runId,
      input: { threadId: session.streamKey, runId, messages: [], tools: [], context: [] },
    },
    { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId, delta: text },
    { type: "TEXT_MESSAGE_END", messageId },
    {
      type: "RUN_FINISHED",
      threadId: session.streamKey,
      runId,
      outcome: { type: "success" },
    },
  ];
}

/** 渲染会话屏的运行时容器 */
export function renderSession(children: ReactNode) {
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

export interface EmitRoundOptions {
  runId: string;
  messageId: string;
  /** 助手正文 */
  text: string;
  /** RUN_STARTED 里回显的用户消息 */
  userText?: string;
  /** RUN_FINISHED 的 outcome */
  outcome: unknown;
}

/**
 * 线上到达的一轮：RUN_STARTED 先到（运行时据此开轮），正文随后，最后收尾。
 * 逐段投递而不是一口气灌完——真实链路就是这么分帧到的。
 */
export async function emitRound(
  socket: FakeSocket | undefined,
  options: EmitRoundOptions,
): Promise<void> {
  const { runId, messageId, text, outcome } = options;
  await act(async () => {
    socket?.emit({
      type: "RUN_STARTED",
      threadId: session.streamKey,
      runId,
      input: {
        threadId: session.streamKey,
        runId,
        messages:
          options.userText === undefined
            ? []
            : [{ id: `${messageId}_u`, role: "user", content: options.userText }],
        tools: [],
        context: [],
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  await act(async () => {
    socket?.emit({
      type: "TEXT_MESSAGE_START",
      threadId: session.streamKey,
      runId,
      messageId,
      role: "assistant",
    });
    socket?.emit({
      type: "TEXT_MESSAGE_CONTENT",
      threadId: session.streamKey,
      runId,
      messageId,
      delta: text,
    });
    socket?.emit({
      type: "TEXT_MESSAGE_END",
      threadId: session.streamKey,
      runId,
      messageId,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  await act(async () => {
    socket?.emit({ type: "RUN_FINISHED", threadId: session.streamKey, runId, outcome });
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}
