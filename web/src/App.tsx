import { lazy, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  BrowserRouter,
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router";
import { UNAUTHORIZED_EVENT } from "./api/client.js";
import { bootstrapStatus } from "./api/bootstrap.js";
import { AppShell } from "./components/layout/AppShell.js";
import { ToastProvider } from "./components/ui/Toast.js";
import { LoginPage } from "./pages/LoginPage.js";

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

/** 任意 API 401 统一回登录页,并记住原路径(03 §3) */
function UnauthorizedRedirect() {
  const navigate = useNavigate();
  const location = useLocation();
  const path = `${location.pathname}${location.search}`;

  useEffect(() => {
    const handleUnauthorized = (): void => {
      if (location.pathname === "/login") {
        return;
      }
      navigate(`/login?next=${encodeURIComponent(path)}`, { replace: true });
    };
    window.addEventListener(UNAUTHORIZED_EVENT, handleUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, handleUnauthorized);
  }, [navigate, location.pathname, path]);

  return null;
}

/** 初始化未完成时强制进入 /setup;已就绪或仅探测(401)则放行(03 §4.0) */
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
    // 未认证(401)交 UnauthorizedRedirect 处理;其余异常不阻断导航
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
        <UnauthorizedRedirect />
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/setup" element={<SetupPage />} />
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
        </Routes>
      </ToastProvider>
    </BrowserRouter>
  );
}
