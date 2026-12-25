import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DiscoveryMachineView } from "../api/bootstrap.js";
import { ToastProvider } from "../components/ui/Toast.js";
import { AgentAccessPage } from "./AgentAccessPage.js";

function json(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as Response;
}

const AGENT = {
  id: "agt_1",
  machineId: null,
  runtime: "workbuddy",
  project: "aw",
  displayName: "外接机器人",
  feishuAppId: null,
  feishuBotName: null,
  status: "active",
  allowedTargets: [],
  createdAt: 0,
  updatedAt: 0,
  key: "aw",
  usageLimit: null,
  machineHostname: null,
  machineDisplayName: null,
  totalRuns: 0,
  totalTokens: 0,
  openTasks: 0,
  lastRunAt: null,
  mirrorEnabled: false,
};

const MACHINE: DiscoveryMachineView = {
  machineId: "mch_book",
  hostname: "MacBook.local",
  displayName: "MacBook",
  status: "active",
  lastSeenAt: 1_700_000_000_000,
  receivedAt: 1_700_000_000_000,
  collectorVersion: "0.4.0",
  upgradeAvailable: false,
  projects: [
    {
      name: "recruit",
      cwd: "/Users/dev/Code/recruit",
      confirmed: false,
      feishuBotName: "随行-招聘专家",
    },
  ],
};

function fakeFetch(
  machines: DiscoveryMachineView[] = [],
): ReturnType<typeof vi.fn> {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path.includes("/enroll-token")) {
      return json({ token: "ott_abc", expiresAt: 0, agentId: "agt_1" });
    }
    if (path.includes("/rotate")) {
      return json({ secret: "s3cret" });
    }
    if (path.includes("/api/bootstrap/discovery")) {
      return json({ latestCollectorVersion: null, machines });
    }
    if (path.includes("/api/bootstrap/agents")) {
      return json({
        agents: [{ id: "agt_9", key: "recruit", project: "recruit", displayName: "recruit" }],
      });
    }
    if (path.includes("/api/agent-backends")) {
      return json({
        items: [
          { id: "claude", available: true, machines: ["mch_book"] },
          { id: "codex", available: false, machines: [] },
        ],
      });
    }
    if (path.includes("/conversation")) {
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as {
          mode?: string;
          backend?: string;
          mirrorEnabled?: boolean;
        };
        if (body.mode === "hosted") {
          const backend = body.backend ?? "claude";
          return json({
            conversation: {
              agentId: AGENT.id,
              mode: "hosted",
              ccProject: "aw",
              ccPlatformName: "console",
              mirrorEnabled: false,
              backend,
              backendSessionId: backend === "claude" ? "sess-native-1" : "",
              enabledAt: 1,
            },
          });
        }
        expect(body.mirrorEnabled).toBe(true);
        return json({ conversation: { mirrorEnabled: true } });
      }
      return json({
        conversation: {
          agentId: AGENT.id,
          mode: "classic",
          ccProject: "aw",
          ccPlatformName: "console",
          mirrorEnabled: false,
          backend: "claude",
          backendSessionId: "sess-native-1",
          enabledAt: 0,
        },
        guide: {},
      });
    }
    if (path.includes("/api/agents")) {
      if (init?.method === "POST") {
        return json({ agent: AGENT, secret: "new-secret" });
      }
      return json({ items: [AGENT], nextCursor: null });
    }
    if (path.includes("/api/agent-kit/guide")) {
      return json({
        guide: "规范",
        skill: "skill",
        prompts: { receiver: "接收侧", senderTemplate: "发起侧" },
        publicUrl: "https://aw.example.com",
      });
    }
    return json({});
  });
}

function renderPage(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <AgentAccessPage />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe("协作接入页", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("给出接入参数与端点", async () => {
    vi.stubGlobal("fetch", fakeFetch());
    renderPage();

    expect(await screen.findByText("https://aw.example.com/mcp")).toBeTruthy();
    expect(screen.getByText("authorization")).toBeTruthy();
  });

  it("名册列出 Agent 并可轮换密钥，轮换后给出带凭据的配置片段", async () => {
    const fetcher = fakeFetch();
    vi.stubGlobal("fetch", fetcher);
    renderPage();

    expect(await screen.findByText("外接机器人")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /轮换密钥/ }));

    // 轮换走共用的密钥弹窗：先确认，再出明文
    const dialog = await screen.findByRole("dialog", { name: "轮换 Agent 密钥" });
    fireEvent.click(within(dialog).getByRole("button", { name: "轮换密钥" }));

    await waitFor(() => {
      const call = fetcher.mock.calls.find(([input]) => String(input).includes("/rotate"));
      expect(call).toBeDefined();
    });

    // Claude Code tab 默认选中，直接断言命令片段
    expect(await screen.findByText(/claude mcp add --transport http/)).toBeTruthy();
    expect(screen.getByText(/Bearer agt_1\.s3cret/)).toBeTruthy();

    // 通用 MCP tab：env 版 + 明文版 + export 命令
    fireEvent.click(screen.getByRole("tab", { name: "通用 MCP" }));
    const envSnippet = await screen.findByText(/Bearer agt_1\.\$\{AW_AGENT_SECRET\}/);
    expect(envSnippet.textContent).not.toContain("s3cret");
    expect(screen.getByText("export AW_AGENT_SECRET=s3cret")).toBeTruthy();
    expect(screen.getByText(/"authorization": "Bearer agt_1\.s3cret"/)).toBeTruthy();

    // WorkBuddy tab
    fireEvent.click(screen.getByRole("tab", { name: "WorkBuddy" }));
    expect(await screen.findByText(/Header 名: authorization/)).toBeTruthy();
    expect(screen.getByText(/Header 值: Bearer agt_1\.s3cret/)).toBeTruthy();
  });

  it("没有明文密钥时不出配置片段", async () => {
    vi.stubGlobal("fetch", fakeFetch());
    renderPage();

    expect(await screen.findByText("外接机器人")).toBeTruthy();
    expect(screen.queryByText(/Bearer agt_1\./)).toBeNull();
  });

  it("签发接入令牌后弹出接入包:一段文本含地址、令牌与三步命令", async () => {
    const fetcher = fakeFetch();
    vi.stubGlobal("fetch", fetcher);
    renderPage();

    expect(await screen.findByText("外接机器人")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /签发接入令牌/ }));

    await waitFor(() => {
      const call = fetcher.mock.calls.find(([input]) => String(input).includes("/enroll-token"));
      expect(call).toBeDefined();
    });
    const dialog = await screen.findByRole("dialog", { name: /接入包已生成/ });
    expect(dialog.textContent).toContain("ott_abc");
    expect(dialog.textContent).toContain("https://aw.example.com/api/agent-enroll");
    expect(dialog.textContent).toContain("https://aw.example.com/api/agent-kit/guide");
    expect(dialog.textContent).toContain("https://aw.example.com/api/agent/peers");
    // 第 4 步：MCP 配置由 Agent 自己写，附变量展开口径
    expect(dialog.textContent).toContain("第 4 步");
    expect(dialog.textContent).toContain("https://aw.example.com/mcp");
    expect(dialog.textContent).toContain("${AW_AGENT_SECRET}");
  });

  it("名册上的飞书镜像开关调 conversation 接口且只带 mirrorEnabled", async () => {
    const fetcher = fakeFetch();
    vi.stubGlobal("fetch", fetcher);
    renderPage();

    expect(await screen.findByText("外接机器人")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /镜像已关/ }));

    await waitFor(() => {
      const call = fetcher.mock.calls.find(
        ([input, init]) =>
          String(input).includes("/agt_1/conversation") && init?.method === "PUT",
      );
      expect(call).toBeDefined();
    });
    // 开关开启后给出反馈
    expect(await screen.findByText(/已开启 外接机器人 的飞书会话镜像/)).toBeTruthy();
  });

  it("会话形态弹窗可切宿主并选后端", async () => {
    const fetcher = fakeFetch();
    vi.stubGlobal("fetch", fetcher);
    renderPage();

    expect(await screen.findByText("外接机器人")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /会话形态/ }));
    const dialog = await screen.findByRole("dialog", { name: /会话形态 ·/ });

    const modeSelect = await within(dialog).findByLabelText("会话形态");
    fireEvent.change(modeSelect, { target: { value: "hosted" } });
    const backendSelect = (await within(dialog).findByLabelText("后端 CLI")) as HTMLSelectElement;
    expect(backendSelect.value).toBe("claude");
    // 原生会话交接只读展示既有会话 id 与接管命令
    expect(within(dialog).getByText("claude --resume sess-native-1")).toBeTruthy();

    fireEvent.change(backendSelect, { target: { value: "codex" } });
    expect(
      within(dialog).getByText(/切换后端会清空既有原生会话 id/),
    ).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => {
      const call = fetcher.mock.calls.find(
        ([input, init]) =>
          String(input).includes(`/api/agents/${AGENT.id}/conversation`) && init?.method === "PUT",
      );
      expect(call).toBeDefined();
      expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({ mode: "hosted", backend: "codex" });
    });
    expect(await screen.findByText(/会话形态已切为/)).toBeTruthy();
  });

  it("执行机面板列出待登记项目，勾选后一键登记", async () => {
    const fetcher = fakeFetch([MACHINE]);
    vi.stubGlobal("fetch", fetcher);
    renderPage();

    expect(await screen.findByText("已上线执行机")).toBeTruthy();
    expect(await screen.findByText("MacBook")).toBeTruthy();
    expect(screen.getByText("待登记项目")).toBeTruthy();
    // 复合文案分两个节点渲染（项目名 + bot 名），分别断言
    expect(screen.getByText("recruit")).toBeTruthy();
    expect(screen.getByText("· 随行-招聘专家")).toBeTruthy();

    // 勾选语义默认全选（记录取消项），无需再勾
    fireEvent.click(screen.getByRole("button", { name: "登记为 Agent" }));

    await waitFor(() => {
      const call = fetcher.mock.calls.find(
        ([input, init]) =>
          String(input).includes("/api/bootstrap/agents") && init?.method === "POST",
      );
      expect(call).toBeDefined();
    });
    expect(await screen.findByText("已登记 1 个 Agent")).toBeTruthy();
  });
});
