import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentRosterSummary } from "../api/identity.js";
import type { SessionSummary } from "../api/sessions.js";
import { ToastProvider } from "../components/ui/Toast.js";
import { SessionsPage } from "./SessionsPage.js";

function session(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    streamKey: "console:web-agt_a:admin",
    agentId: "agt_a",
    origin: "web",
    chatId: null,
    updatedAt: 1_700_000_000_000,
    surface: "managed",
    running: false,
    pendingInterrupts: 0,
    connected: true,
    ...overrides,
  };
}

function agent(id: string, displayName: string): AgentRosterSummary {
  return {
    id,
    machineId: null,
    runtime: "claude_code",
    project: "proj",
    displayName,
    feishuAppId: null,
    feishuBotName: null,
    status: "active",
    allowedTargets: [],
    createdAt: 0,
    updatedAt: 0,
    key: null,
    usageLimit: null,
    machineHostname: null,
    machineDisplayName: null,
    totalRuns: 0,
    totalTokens: 0,
    openTasks: 0,
    lastRunAt: null,
    mirrorEnabled: false,
  };
}

function fakeResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as Response;
}

function stubApi(sessions: SessionSummary[], agents: AgentRosterSummary[]): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === "/api/sessions" && init?.method === "POST") {
      return fakeResponse({ streamKey: "console:web-agt_a:admin" });
    }
    if (path.startsWith("/api/sessions")) {
      return fakeResponse({ items: sessions });
    }
    if (path.startsWith("/api/agents")) {
      return fakeResponse({ items: agents, nextCursor: null });
    }
    throw new Error(`unexpected ${path}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderPage(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/sessions"]}>
        <ToastProvider>
          <Routes>
            <Route path="/sessions" element={<SessionsPage />} />
            <Route path="/sessions/:key" element={<div>会话详情</div>} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("会话清单页", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("渲染 Agent 名、起源与状态", async () => {
    stubApi([session()], [agent("agt_a", "机器人A")]);
    renderPage();

    expect(await screen.findByText("机器人A")).toBeTruthy();
    expect(screen.getByText("Web 发起")).toBeTruthy();
    expect(screen.getByText("空闲")).toBeTruthy();
  });

  it("运行中的会话标为运行中", async () => {
    stubApi([session({ running: true })], [agent("agt_a", "机器人A")]);
    renderPage();

    expect(await screen.findByText("运行中")).toBeTruthy();
  });

  it("上游断开时标为连接中断", async () => {
    stubApi([session({ connected: false })], [agent("agt_a", "机器人A")]);
    renderPage();

    expect(await screen.findByText("连接中断")).toBeTruthy();
  });

  it("未决待批给出角标", async () => {
    stubApi([session({ pendingInterrupts: 2 })], [agent("agt_a", "机器人A")]);
    renderPage();

    expect(await screen.findByText("待批 2")).toBeTruthy();
  });

  it("新建会话后进入会话详情", async () => {
    stubApi([], [agent("agt_a", "机器人A")]);
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "新建会话" }));
    fireEvent.change(await screen.findByLabelText("Agent"), { target: { value: "agt_a" } });
    fireEvent.click(screen.getByRole("button", { name: "创建" }));

    await waitFor(() => {
      expect(screen.getByText("会话详情")).toBeTruthy();
    });
  });
});
