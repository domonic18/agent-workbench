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

  it("镜像会话提示待批在飞书，附件落成图片与文件卡片", async () => {
    const mirrorSession = {
      ...session,
      streamKey: "feishu:oc_x:ou_y",
      origin: "feishu" as const,
      surface: "mirror" as const,
    };
    vi.mocked(getSession).mockResolvedValue({
      session: mirrorSession,
      events: rows([
        {
          type: "RUN_STARTED",
          threadId: mirrorSession.streamKey,
          runId: "r1",
          input: {
            threadId: mirrorSession.streamKey,
            runId: "r1",
            messages: [{ id: "u1", role: "user", content: "发图看看" }],
            tools: [],
            context: [],
          },
        },
        { type: "TEXT_MESSAGE_START", messageId: "m1", role: "assistant" },
        { type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: "收到" },
        { type: "TEXT_MESSAGE_END", messageId: "m1" },
        {
          type: "ACTIVITY_SNAPSHOT",
          messageId: "att_1",
          activityType: "attachment",
          content: {
            kind: "image",
            fileName: "shot.png",
            mimeType: "image/png",
            url: "/api/sessions/x/attachments/om_1",
            size: 123,
          },
        },
        {
          type: "ACTIVITY_SNAPSHOT",
          messageId: "att_2",
          activityType: "attachment",
          content: {
            kind: "file",
            fileName: "report.pdf",
            mimeType: "application/pdf",
            url: "/api/sessions/x/attachments/om_2",
            size: 2048,
          },
        },
        {
          type: "RUN_FINISHED",
          threadId: mirrorSession.streamKey,
          runId: "r1",
          outcome: { type: "success" },
        },
      ]),
    } as never);

    renderSession(<SessionThread />);

    expect(await screen.findByText("收到")).toBeDefined();
    // 镜像态：状态行与提示都指向飞书
    expect(screen.getByText("镜像会话")).toBeDefined();
    expect(screen.getByText(/待批请在飞书里处理/)).toBeDefined();
    // 附件：图片可渲染，文件是可下载卡片
    expect(screen.getByRole("img", { name: "shot.png" })).toBeDefined();
    expect(screen.getByText("report.pdf")).toBeDefined();
    expect(screen.getByText("2.0 KB")).toBeDefined();
  });

  it("飞书起源的宿主会话不是镜像：不显示镜像徽标与提示", async () => {
    const hostedFeishu = {
      ...session,
      streamKey: "feishu:oc_x:ou_y",
      origin: "feishu" as const,
      chatId: "oc_x",
      surface: "hosted" as const,
    };
    vi.mocked(getSession).mockResolvedValue({
      session: hostedFeishu,
      events: rows([
        {
          ...runStarted,
          threadId: hostedFeishu.streamKey,
          input: { ...runStarted.input, threadId: hostedFeishu.streamKey },
        },
        { ...successFinish, threadId: hostedFeishu.streamKey },
      ]),
    } as never);

    renderSession(<SessionThread />);
    expect(await screen.findByText("在吗")).toBeDefined();
    expect(screen.queryByText("镜像会话")).toBeNull();
    expect(screen.queryByText(/待批请在飞书里处理/)).toBeNull();
  });
});
