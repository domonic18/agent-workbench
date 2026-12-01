import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { getSession, sendSessionAction, sendSessionMessage } from "../../api/sessions.js";
import { SessionAgent } from "./agent.js";
import { SessionThread } from "./SessionThread.js";
import {
  FakeSocket,
  emitRound,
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
    await emitRound(socket, {
      runId: "r2",
      messageId: "msg_10",
      text: "接着答",
      userText: "接着说",
      outcome: { type: "success" },
    });

    expect(await screen.findByText("接着答")).toBeDefined();
    // 截断的一轮若被回放，客户端会拒掉线上这一轮（轮次未结束不得再来 RUN_STARTED）
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("线上来的一轮以待批收尾时，待批卡片当场出现", async () => {
    vi.mocked(getSession).mockResolvedValue({ session, events: [] } as never);

    renderSession(<SessionThread />);
    const box = await screen.findByRole("textbox", { name: "消息" });
    const socket = FakeSocket.instances[0];
    act(() => {
      socket?.open();
    });
    // 先发一条：本地追加的用户消息落进线程后，线上这轮的答复才排在它下面
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value",
      )?.set;
      setter?.call(box, "接着说");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      screen.getByRole("button", { name: "发送" }).click();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    await emitRound(socket, {
      runId: "r3",
      messageId: "msg_20",
      text: "接着答",
      userText: "接着说",
      outcome: {
        type: "interrupt",
        interrupts: [{ id: "i2", reason: "permission_request", message: "要写文件吗" }],
      },
    });

    expect(await screen.findByText("接着答")).toBeDefined();
    expect(screen.getByText("要写文件吗")).toBeDefined();
    // 待批未处置：输入框禁用，提示改口径
    const composer = screen.getByRole("textbox", { name: "消息" });
    expect((composer as HTMLTextAreaElement).disabled).toBe(true);
    expect(composer.getAttribute("placeholder")).toBe("有待批事项待处置");
  });
});
