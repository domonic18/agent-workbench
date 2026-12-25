import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { probeSession } from "./api/auth.js";
import { ApiError } from "./api/client.js";
import { getAuthSnapshot, subscribeAuth } from "./stores/auth.js";
import { ThemeProvider } from "./shared/theme.js";
import "./global.css";

const queryClient = new QueryClient({
  defaultOptions: {
    // 实时性由 SSE 失效驱动,不靠窗口聚焦或轮询(03 §5);
    // 401/403 不重试:未授权重试只会多打一轮 401,拖慢状态回正
    queries: {
      retry: (failureCount, error) =>
        !(error instanceof ApiError && (error.status === 401 || error.status === 403)) &&
        failureCount < 1,
      refetchOnWindowFocus: false,
    },
  },
});

// 登录/登出/会话失效跃迁时清空查询缓存,避免把上一代会话的数据或失败态带进新一代
let lastAuthStatus = getAuthSnapshot().status;
subscribeAuth(() => {
  const next = getAuthSnapshot().status;
  if (next === lastAuthStatus) {
    return;
  }
  lastAuthStatus = next;
  if (next !== "unknown") {
    queryClient.clear();
  }
});

// 启动即探测会话(恒 200):先确定「未初始化 / 未登录 / 已登录」再决定渲染什么
void probeSession();

const container = document.getElementById("root");
if (container === null) {
  throw new Error("#root 不存在");
}

createRoot(container).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <App />
      </ThemeProvider>
    </QueryClientProvider>
  </StrictMode>,
);
