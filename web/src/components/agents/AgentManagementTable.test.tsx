import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchAgents, type AgentRosterSummary } from "../../api/identity.js";
import type { OverviewAgent } from "../../api/types.js";
import { AgentManagementTable } from "./AgentManagementTable.js";

vi.mock("../../api/identity.js", () => ({
  fetchAgents: vi.fn(),
}));

function agent(overrides: Partial<AgentRosterSummary> = {}): AgentRosterSummary {
  return {
    id: "agt_a",
    machineId: "m1",
    runtime: "claude_code",
    project: "aw",
    displayName: "构建 Agent",
    feishuAppId: null,
    feishuBotName: null,
    status: "active",
    allowedTargets: [],
    createdAt: 0,
    updatedAt: 0,
    key: null,
    usageLimit: null,
    machineHostname: "build-box",
    machineDisplayName: null,
    totalRuns: 3,
    totalTokens: 1200,
    openTasks: 1,
    lastRunAt: null,
    mirrorEnabled: false,
    ...overrides,
  };
}

function renderTable(
  onEdit = vi.fn(),
  liveAgents: readonly OverviewAgent[] = [],
  onOpenDetail = vi.fn(),
): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AgentManagementTable
        liveAgents={liveAgents}
        onOpenDetail={onOpenDetail}
        onEdit={onEdit}
        onRotateKey={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

function live(overrides: Partial<OverviewAgent> = {}): OverviewAgent {
  return {
    id: "agt_a",
    displayName: "构建 Agent",
    feishuBotName: null,
    project: "aw",
    machineId: "m1",
    runtime: "claude_code",
    machineHostname: "build-box",
    machineDisplayName: null,
    machineLastSeenAt: 0,
    heartbeat: "ok",
    activeSessions: null,
    lastRunAt: null,
    lastRunEndedAt: null,
    running: false,
    currentTaskId: null,
    currentTaskTitle: null,
    currentTaskStage: null,
    currentTaskStatus: null,
    currentInstruction: null,
    dispatchHold: null,
    dispatchPending: null,
    dispatchHoldSince: null,
    todayTokens: 0,
    ...overrides,
  };
}

describe("Agent 管理表格", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    window.localStorage.clear();
  });

  it("渲染名册行：显示名、项目、机器、启停状态与累计运行", async () => {
    vi.mocked(fetchAgents).mockResolvedValue([
      agent(),
      agent({
        id: "agt_b",
        displayName: "测试 Agent",
        project: "e2e",
        status: "disabled",
        machineId: "m2",
        machineHostname: "test-box",
        totalRuns: 0,
        totalTokens: 0,
      }),
    ]);
    renderTable();

    expect(await screen.findByText("构建 Agent")).toBeTruthy();
    const table = within(screen.getByRole("table"));
    expect(table.getByText("build-box")).toBeTruthy();
    expect(table.getByText("3 次")).toBeTruthy();
    expect(table.getByText("已停用")).toBeTruthy();
    expect(table.getByText("1,200 tok")).toBeTruthy();
  });

  it("关键词过滤只留下命中的 Agent", async () => {
    vi.mocked(fetchAgents).mockResolvedValue([
      agent(),
      agent({ id: "agt_b", displayName: "测试 Agent", project: "e2e" }),
    ]);
    renderTable();

    const search = await screen.findByLabelText("搜索机器人");
    fireEvent.change(search, { target: { value: "e2e" } });

    expect(screen.queryByText("构建 Agent")).toBeNull();
    expect(screen.getByText("测试 Agent")).toBeTruthy();
  });

  it("按启停筛选只留下已停用的 Agent", async () => {
    vi.mocked(fetchAgents).mockResolvedValue([
      agent(),
      agent({ id: "agt_b", displayName: "测试 Agent", status: "disabled" }),
    ]);
    renderTable();

    fireEvent.change(await screen.findByLabelText("按启停筛选"), {
      target: { value: "disabled" },
    });

    expect(screen.queryByText("构建 Agent")).toBeNull();
    expect(screen.getByText("测试 Agent")).toBeTruthy();
  });

  it("点行打开机器人详情", async () => {
    const onOpenDetail = vi.fn();
    vi.mocked(fetchAgents).mockResolvedValue([agent()]);
    renderTable(vi.fn(), [], onOpenDetail);

    fireEvent.click(await screen.findByText("构建 Agent"));

    expect(onOpenDetail).toHaveBeenCalledTimes(1);
    expect(onOpenDetail.mock.calls[0]?.[0]).toMatchObject({ id: "agt_a" });
  });

  it("行内动作按钮不连带触发行点击", async () => {
    const onEdit = vi.fn();
    const onOpenDetail = vi.fn();
    vi.mocked(fetchAgents).mockResolvedValue([agent()]);
    renderTable(onEdit, [], onOpenDetail);

    fireEvent.click(await screen.findByRole("button", { name: "密钥" }));

    expect(onEdit).not.toHaveBeenCalled();
    expect(onOpenDetail).not.toHaveBeenCalled();
  });

  it("切到卡片视图后渲染卡片列表并记住偏好", async () => {
    vi.mocked(fetchAgents).mockResolvedValue([agent()]);
    renderTable();

    fireEvent.click(await screen.findByRole("button", { name: "卡片视图" }));

    expect(await screen.findByLabelText("机器人卡片")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(window.localStorage.getItem("aw:agents-view")).toBe("card");
  });

  it("切到办公室视图后渲染工位场景并记住偏好", async () => {
    vi.mocked(fetchAgents).mockResolvedValue([agent()]);
    renderTable();

    fireEvent.click(await screen.findByRole("button", { name: "办公室视图" }));

    expect(await screen.findByRole("group", { name: "办公室视图" })).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByRole("button", { name: /构建 Agent，待命/ })).toBeTruthy();
    expect(window.localStorage.getItem("aw:agents-view")).toBe("office");
  });

  it("名册为空时给引导空态", async () => {
    vi.mocked(fetchAgents).mockResolvedValue([]);
    renderTable();

    expect(await screen.findByText("名册里还没有 Agent")).toBeTruthy();
  });

  it("未建单的运行会话用最近指令回答在忙什么", async () => {
    vi.mocked(fetchAgents).mockResolvedValue([agent()]);
    renderTable(vi.fn(), [live({ running: true, currentInstruction: "补充 K 线均线位" })]);

    const table = within(await screen.findByRole("table"));
    expect(table.getByText("最近指令")).toBeTruthy();
    expect(table.getByText(/补充 K 线均线位/)).toBeTruthy();
  });

  it("已建单时显示任务标题与阶段状态", async () => {
    vi.mocked(fetchAgents).mockResolvedValue([agent()]);
    renderTable(
      vi.fn(),
      [
        live({
          running: true,
          currentTaskId: "tsk_1",
          currentTaskTitle: "实现接口契约",
          currentTaskStage: "exec",
          currentTaskStatus: "running",
        }),
      ],
    );

    const table = within(await screen.findByRole("table"));
    expect(table.getByText("实现接口契约")).toBeTruthy();
    expect(table.getByText("执行 · 进行中")).toBeTruthy();
  });

  it("运行中但没有指令时说明会话未关联任务", async () => {
    vi.mocked(fetchAgents).mockResolvedValue([agent()]);
    renderTable(vi.fn(), [live({ running: true })]);

    const table = within(await screen.findByRole("table"));
    expect(table.getByText("运行中 · 当前会话未关联任务")).toBeTruthy();
  });

  it("机器无关 Agent 的运行与 Token 显示未接入,不显示 0", async () => {
    vi.mocked(fetchAgents).mockResolvedValue([
      agent({ id: "agt_wb", machineId: null, machineHostname: null, runtime: "workbuddy" }),
    ]);
    renderTable();

    const table = within(await screen.findByRole("table"));
    // 活跃会话 / 累计运行 / 最近运行 / 今日 Token 四列都标未接入
    expect(table.getAllByText("未接入 / —").length).toBe(4);
  });

  it("外部运行时绑了机器也没有过程数据,仍显示未接入", async () => {
    vi.mocked(fetchAgents).mockResolvedValue([
      agent({ id: "agt_wb", runtime: "workbuddy", machineHostname: "build-box" }),
    ]);
    renderTable();

    const table = within(await screen.findByRole("table"));
    expect(table.getAllByText("未接入 / —").length).toBe(4);
  });

  it("Agent 列显示飞书机器人名,不是 cc-connect 项目名", async () => {
    vi.mocked(fetchAgents).mockResolvedValue([
      agent({ displayName: "cc-connect 项目名", feishuBotName: "小工" }),
    ]);
    renderTable();

    expect(await screen.findByText("小工")).toBeTruthy();
    expect(screen.queryByText("cc-connect 项目名")).toBeNull();
  });

  it("路由 key 与项目名相同时不重复显示", async () => {
    vi.mocked(fetchAgents).mockResolvedValue([
      agent({ project: "cc-sysdev", key: "cc-sysdev" }),
    ]);
    renderTable();

    const table = within(await screen.findByRole("table"));
    expect(table.getByText("cc-sysdev")).toBeTruthy();
    expect(table.queryByText("cc-sysdev · cc-sysdev")).toBeNull();
  });

  it("路由 key 与项目名不同时两个都显示", async () => {
    vi.mocked(fetchAgents).mockResolvedValue([
      agent({ project: "a2a-real", key: "a2a-real-workbuddy" }),
    ]);
    renderTable();

    const table = within(await screen.findByRole("table"));
    expect(table.getByText("a2a-real · a2a-real-workbuddy")).toBeTruthy();
  });

  it("派发挂起时状态列加徽标,原因与件数时长进 Tooltip(M3.12)", async () => {
    vi.mocked(fetchAgents).mockResolvedValue([agent()]);
    renderTable(
      vi.fn(),
      [
        live({
          dispatchHold: "cwd_missing",
          dispatchPending: 2,
          dispatchHoldSince: Date.now() - 5 * 60_000,
        }),
      ],
    );

    const table = within(await screen.findByRole("table"));
    expect(table.getByText("派发挂起·目录不存在")).toBeTruthy();
    const trigger = table.getByRole("img", { name: /目录不存在/ });
    const label = trigger.getAttribute("aria-label") ?? "";
    expect(label).toContain("待派 2 件");
    expect(label).toContain("已持续");
  });

  it("机器列优先显示展示名", async () => {
    vi.mocked(fetchAgents).mockResolvedValue([
      agent({ machineHostname: "192.168.1.244", machineDisplayName: "工作室机" }),
    ]);
    renderTable();

    const table = within(await screen.findByRole("table"));
    expect(table.getByText("工作室机")).toBeTruthy();
  });
});
