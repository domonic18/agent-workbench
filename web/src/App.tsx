import { lazy } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  BrowserRouter,
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
  useSearchParams,
} from "react-router";
import { bootstrapStatus } from "./api/bootstrap.js";
import { AppShell } from "./components/layout/AppShell.js";
import { ToastProvider } from "./components/ui/Toast.js";
import { LoginPage } from "./pages/LoginPage.js";
import { useAuthSnapshot } from "./stores/auth.js";

/** 路由级懒加载:首屏只带导航与登录,总览/任务/详情按需加载(03 §8) */
const OverviewPage = lazy(async () => {
  const module = await import("./pages/OverviewPage.js");
  return { default: module.OverviewPage };
});
const TasksLayout = lazy(async () => {
  const module = await import("./pages/TasksLayout.js");
  return { default: module.TasksLayout };
});
const TaskDrawerRoute = lazy(async () => {
  const module = await import("./pages/TaskDrawerRoute.js");
  return { default: module.TaskDrawerRoute };
});
const WorkItemDrawerRoute = lazy(async () => {
  const module = await import("./pages/WorkItemDrawerRoute.js");
  return { default: module.WorkItemDrawerRoute };
});
const SchedulesPage = lazy(async () => {
  const module = await import("./pages/SchedulesPage.js");
  return { default: module.SchedulesPage };
});
const SessionsPage = lazy(async () => {
  const module = await import("./pages/SessionsPage.js");
  return { default: module.SessionsPage };
});
const SessionDetailPage = lazy(async () => {
  const module = await import("./pages/SessionDetailPage.js");
  return { default: module.SessionDetailPage };
});
const DelegationPage = lazy(async () => {
  const module = await import("./pages/DelegationPage.js");
  return { default: module.DelegationPage };
});
const CapabilitiesPage = lazy(async () => {
  const module = await import("./pages/CapabilitiesPage.js");
  return { default: module.CapabilitiesPage };
});
const KnowledgePage = lazy(async () => {
  const module = await import("./pages/KnowledgePage.js");
  return { default: module.KnowledgePage };
});
const KnowledgeDetailRoute = lazy(async () => {
  const module = await import("./pages/KnowledgeDetailRoute.js");
  return { default: module.KnowledgeDetailRoute };
});
const SetupPage = lazy(async () => {
  const module = await import("./pages/SetupPage.js");
  return { default: module.SetupPage };
});
const OnboardingPage = lazy(async () => {
  const module = await import("./pages/OnboardingPage.js");
  return { default: module.OnboardingPage };
});
const AgentGuidePage = lazy(async () => {
  const module = await import("./pages/AgentGuidePage.js");
  return { default: module.AgentGuidePage };
});
const AgentAccessPage = lazy(async () => {
  const module = await import("./pages/AgentAccessPage.js");
  return { default: module.AgentAccessPage };
});
const SettingsPage = lazy(async () => {
  const module = await import("./pages/SettingsPage.js");
  return { default: module.SettingsPage };
});

function safeNext(value: string | null): string {
  if (value === null || !value.startsWith("/") || value.startsWith("//")) {
    return "/overview";
  }
  return value;
}

/** 认证探测未完成时的占位:不挂外壳、不发业务查询、不建实时连接 */
function AuthPending() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-background text-sm text-muted">
      读取登录状态…
    </div>
  );
}

/** 受保护路由门(03 §3):认证状态唯一裁决,未登录/未初始化一律替换跳转 */
function RequireAuth() {
  const auth = useAuthSnapshot();
  const location = useLocation();
  if (auth.status === "unknown") {
    return <AuthPending />;
  }
  if (auth.status === "unauthenticated") {
    if (auth.setupRequired) {
      return <Navigate to="/setup" replace />;
    }
    const next = `${location.pathname}${location.search}`;
    return <Navigate to={`/login?next=${encodeURIComponent(next)}`} replace />;
  }
  return <Outlet />;
}

/** 登录页门:已登录不再显示登录页,直接落到 next;未初始化先去 /setup */
function LoginRoute() {
  const auth = useAuthSnapshot();
  const [params] = useSearchParams();
  if (auth.status === "unknown") {
    return <AuthPending />;
  }
  if (auth.status === "authenticated") {
    return <Navigate to={safeNext(params.get("next"))} replace />;
  }
  if (auth.setupRequired) {
    return <Navigate to="/setup" replace />;
  }
  return <LoginPage />;
}

/** 已认证后才挂载:初始化未完成强制进入 /setup;其余异常不阻断导航(会话失效由 401 回报驱动) */
function BootstrapGuard() {
  const location = useLocation();
  const query = useQuery({
    queryKey: ["bootstrap", "status"],
    queryFn: bootstrapStatus,
    retry: false,
  });
  if (query.isLoading) {
    return <Outlet />;
  }
  if (query.error !== null) {
    // 未认证(401)已由报告转回登录页;其余异常不阻断导航
    return <Outlet />;
  }
  if (query.data !== undefined && query.data.phase !== "ready" && location.pathname !== "/setup") {
    return <Navigate to="/setup" replace />;
  }
  return <Outlet />;
}

export function App() {
  return (
    <BrowserRouter>
      <ToastProvider>
        <Routes>
          <Route path="/login" element={<LoginRoute />} />
          <Route path="/setup" element={<SetupPage />} />
          <Route element={<RequireAuth />}>
            <Route element={<AppShell />}>
              <Route element={<BootstrapGuard />}>
                <Route path="/overview" element={<OverviewPage />} />
                {/* 工作事项抽屉是任务屏的下钻,叠在任务列表之上 */}
                <Route element={<TasksLayout />}>
                  <Route path="/tasks" element={null} />
                  <Route path="/tasks/:id" element={<TaskDrawerRoute />} />
                  <Route path="/work-items/:id" element={<WorkItemDrawerRoute />} />
                </Route>
                <Route path="/schedules" element={<SchedulesPage />} />
                <Route path="/sessions" element={<SessionsPage />} />
                <Route path="/sessions/:key" element={<SessionDetailPage />} />
                <Route path="/delegation" element={<DelegationPage />} />
                <Route path="/capabilities" element={<CapabilitiesPage />} />
                <Route path="/onboarding" element={<OnboardingPage />} />
                <Route path="/agent-guide" element={<AgentGuidePage />} />
                <Route path="/agent-access" element={<AgentAccessPage />} />
                <Route path="/settings" element={<SettingsPage />} />
                <Route path="/knowledge" element={<KnowledgePage />}>
                  <Route path=":id" element={<KnowledgeDetailRoute />} />
                </Route>
                <Route path="*" element={<Navigate to="/overview" replace />} />
              </Route>
            </Route>
          </Route>
        </Routes>
      </ToastProvider>
    </BrowserRouter>
  );
}
