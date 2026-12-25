import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchNativeSessions,
  refreshNativeSessions,
  type NativeSessionCatalog as CatalogView,
} from "../../api/hosted.js";
import { setAgentConversation } from "../../api/identity.js";
import { ToastProvider } from "../ui/Toast.js";
import { NativeSessionCatalog } from "./NativeSessionCatalog.js";

vi.mock("../../api/hosted.js", () => ({
  fetchNativeSessions: vi.fn(),
  refreshNativeSessions: vi.fn(),
}));

vi.mock("../../api/identity.js", () => ({
  setAgentConversation: vi.fn(),
}));

function catalog(overrides: Partial<CatalogView> = {}): CatalogView {
  return {
    backend: "claude",
    pending: false,
    entries: [],
    fetchedAt: 0,
    error: "",
    ...overrides,
  };
}

function renderCatalog(currentSessionId = ""): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <NativeSessionCatalog agentId="agt_a" backend="claude" currentSessionId={currentSessionId} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe("原生会话目录", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("尚无快照时提示先列举,不自动触发列举请求", async () => {
    vi.mocked(fetchNativeSessions).mockResolvedValue({ nativeSessions: catalog() });
    renderCatalog();

    expect(await screen.findByText(/尚未列举/)).toBeTruthy();
    expect(refreshNativeSessions).not.toHaveBeenCalled();
  });

  it("点列举登记请求并把返回视图写回缓存", async () => {
    vi.mocked(fetchNativeSessions).mockResolvedValue({ nativeSessions: catalog() });
    vi.mocked(refreshNativeSessions).mockResolvedValue({
      nativeSessions: catalog({ pending: true }),
    });
    renderCatalog();

    fireEvent.click(await screen.findByRole("button", { name: "列举" }));

    await waitFor(() => {
      expect(refreshNativeSessions).toHaveBeenCalledWith("agt_a");
    });
    expect(await screen.findByText(/正在向执行机请求列举/)).toBeTruthy();
  });

  it("列出条目,当前绑定不可再交接,其余按 id 交接", async () => {
    vi.mocked(fetchNativeSessions).mockResolvedValue({
      nativeSessions: catalog({
        fetchedAt: 100,
        entries: [
          { session_id: "s1", title: "旧会话", cwd: "/work/ph", updated_at: 12 },
          { session_id: "s2", title: "", cwd: "/work/ph", updated_at: 0 },
        ],
      }),
    });
    vi.mocked(setAgentConversation).mockResolvedValue({
      conversation: {
        agentId: "agt_a",
        mode: "hosted",
        ccProject: "ph",
        ccPlatformName: "console",
        mirrorEnabled: false,
        backend: "claude",
        backendSessionId: "s2",
        enabledAt: 1,
      },
    });
    renderCatalog("s1");

    expect(await screen.findByText("旧会话")).toBeTruthy();
    expect(screen.getByText("当前绑定")).toBeTruthy();
    expect(screen.getByText("最近更新时间未知")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "使用此会话" }));
    await waitFor(() => {
      expect(setAgentConversation).toHaveBeenCalledWith("agt_a", { backendSessionId: "s2" });
    });
  });

  it("有绑定时可清空,列举失败原因直接展示", async () => {
    vi.mocked(fetchNativeSessions).mockResolvedValue({
      nativeSessions: catalog({
        fetchedAt: 100,
        error: "该后端不支持列出原生会话",
      }),
    });
    vi.mocked(setAgentConversation).mockResolvedValue({
      conversation: {
        agentId: "agt_a",
        mode: "hosted",
        ccProject: "ph",
        ccPlatformName: "console",
        mirrorEnabled: false,
        backend: "claude",
        backendSessionId: "",
        enabledAt: 1,
      },
    });
    renderCatalog("s1");

    expect(await screen.findByText("该后端不支持列出原生会话")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "清空绑定" }));
    await waitFor(() => {
      expect(setAgentConversation).toHaveBeenCalledWith("agt_a", { backendSessionId: "" });
    });
  });
});
