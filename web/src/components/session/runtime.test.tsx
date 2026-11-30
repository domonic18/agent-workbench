import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { getSession, sendSessionAction, sendSessionMessage } from "../../api/sessions.js";
import { SessionAgent } from "./agent.js";
import { SessionThread } from "./SessionThread.js";
import {
  FakeSocket,
  interruptFinish,
  reasoningContent,
  reasoningEnd,
  reasoningMessageStart,
  reasoningSpanEnd,
  reasoningStart,
  renderSession,
  rows,
  runStarted,
  session,
  successFinish,
  textContent,
  textEnd,
  textStart,
} from "./testkit.js";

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
