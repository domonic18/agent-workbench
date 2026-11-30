import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { getSession, sendSessionAction, sendSessionMessage } from "../../api/sessions.js";
import { SessionThread } from "./SessionThread.js";
import {
  FakeSocket,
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

/** 一轮完整的历史：用户消息 + 过程行 + 正文 */
function historyRows() {
  return rows([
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
  ]);
}

describe("会话屏对话面", () => {
  beforeEach(() => {
    FakeSocket.instances = [];
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.mocked(getSession).mockReset();
    vi.mocked(sendSessionAction).mockReset();
    vi.mocked(sendSessionMessage).mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("过程行落成推理段，与正文同属一条助手消息", async () => {
    vi.mocked(getSession).mockResolvedValue({
      session,
      events: historyRows(),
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
      events: historyRows(),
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
      events: historyRows(),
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

  it("Web 发的消息排在助手答复前面", async () => {
    vi.mocked(getSession).mockResolvedValue({
      session,
      events: rows([runStarted]),
    } as never);
    vi.mocked(sendSessionMessage).mockResolvedValue({ runId: "r2" });

    renderSession(<SessionThread />);
    expect(await screen.findByText("在吗")).toBeDefined();
    const socket = FakeSocket.instances[0];
    act(() => {
      socket?.open();
    });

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

    // 线上来的这一轮
    await act(async () => {
      socket?.emit({
        type: "RUN_STARTED",
        threadId: session.streamKey,
        runId: "r2",
        input: {
          threadId: session.streamKey,
          runId: "r2",
          messages: [{ id: "msg_9", role: "user", content: "帮我看看" }],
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
        delta: "答复",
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
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    const asked = screen.getByText("帮我看看");
    const replied = screen.getByText("答复");
    // 助手答复挂在用户消息下面：用户消息在前
    expect(asked.compareDocumentPosition(replied) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
