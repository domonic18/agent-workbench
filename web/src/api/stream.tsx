import { useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { RealtimeStatus } from "../shared/labels.js";
import { probeSession } from "./auth.js";

const CLIENT_ID_KEY = "aw_client_id";
const CLIENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const BASE_DELAY_MS = 1_000;
const MAX_DELAY_MS = 30_000;
const FAILURES_BEFORE_DISCONNECT = 3;
const INVALIDATION_WINDOW_MS = 200;

interface SnapshotFrame {
  scopes: { scope: string; revision: number }[];
  at: number;
}

/** 1s → 2s → 4s → 8s … 上限 30s(03 §5) */
export function reconnectDelay(failures: number): number {
  return Math.min(BASE_DELAY_MS * 2 ** Math.max(failures - 1, 0), MAX_DELAY_MS);
}

export function getClientId(): string {
  const existing = localStorage.getItem(CLIENT_ID_KEY);
  if (existing !== null && CLIENT_ID_PATTERN.test(existing)) {
    return existing;
  }
  const id =
    globalThis.crypto?.randomUUID?.().replace(/-/g, "") ??
    Math.random().toString(16).slice(2).padEnd(32, "0");
  localStorage.setItem(CLIENT_ID_KEY, id);
  return id;
}

/** scope 到查询缓存的映射:收到增量就失效对应查询,由 REST 重取 */
export function queryKeyForScope(scope: string): readonly unknown[] {
  if (scope === "overview") {
    return ["overview"];
  }
  if (scope.startsWith("task:")) {
    return ["task", scope.slice("task:".length)];
  }
  if (scope.startsWith("work_item:")) {
    return ["work-item", scope.slice("work_item:".length)];
  }
  return [];
}

/** 一个 scope 会失效哪些查询 */
export interface ScopeInvalidation {
  queryKey: readonly unknown[];
  /** 前缀匹配会连带命中子键,需要精确时置 true */
  exact: boolean;
}

/**
 * 一个 scope 会失效哪些查询。
 * 任务表的触发器同样推进 overview 水位,任务列表没有自己的作用域;
 * 名册归启停与删除影响,也在 overview 水位里,否则别的会话改了名册这边不动。
 */
export function queryKeysForScope(scope: string): readonly ScopeInvalidation[] {
  const key = queryKeyForScope(scope);
  if (key.length === 0) {
    return [];
  }
  if (scope === "overview") {
    return [
      { queryKey: key, exact: false },
      { queryKey: ["tasks"], exact: false },
      // 名册与逐 Agent 的删除影响预览共用 ["agents"] 前缀,精确匹配才不会重取已删 Agent 的预览
      { queryKey: ["agents"], exact: true },
      // 工作事项列表挂在 overview 作用域上:事项投影一变,总览区块要跟着重取
      { queryKey: ["work-items"], exact: false },
    ];
  }
  return [{ queryKey: key, exact: false }];
}

export interface ScopeBatcher {
  add(scope: string): void;
  dispose(): void;
}

/** 首个 scope 立即失效,短窗口内的后续突发合并到窗口尾部一次 flush */
export function createScopeBatcher(
  flush: (scopes: string[]) => void,
  windowMs = INVALIDATION_WINDOW_MS,
): ScopeBatcher {
  const pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const drain = (): void => {
    if (pending.size === 0) {
      return;
    }
    const scopes = [...pending];
    pending.clear();
    flush(scopes);
  };

  return {
    add(scope) {
      pending.add(scope);
      if (timer !== undefined) {
        return;
      }
      drain();
      timer = setTimeout(() => {
        timer = undefined;
        drain();
      }, windowMs);
    },
    dispose() {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      timer = undefined;
      pending.clear();
    },
  };
}

export function useRealtimeStream(scopes: readonly string[]): RealtimeStatus {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<RealtimeStatus>("connecting");
  const scopeKey = scopes.join(",");

  useEffect(() => {
    const list = scopeKey.split(",");
    let source: EventSource | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    let failures = 0;

    const batcher = createScopeBatcher((pending) => {
      for (const scope of pending) {
        for (const target of queryKeysForScope(scope)) {
          void queryClient.invalidateQueries(
            {
              queryKey: target.queryKey,
              exact: target.exact,
            },
            { cancelRefetch: false },
          );
        }
      }
    });

    const invalidate = (scope: string): void => {
      batcher.add(scope);
    };

    const connect = (): void => {
      if (disposed) {
        return;
      }
      const params = new URLSearchParams({ client_id: getClientId() });
      for (const scope of list) {
        params.append("scope", scope);
      }
      source = new EventSource(`/api/stream?${params.toString()}`);

      // 首帧只携带水位;数据一律回 REST 取,缺口与增量走同一条重取路径
      source.addEventListener("snapshot", (event) => {
        failures = 0;
        setStatus("live");
        const frame = JSON.parse((event as MessageEvent<string>).data) as SnapshotFrame;
        for (const entry of frame.scopes) {
          invalidate(entry.scope);
        }
      });

      source.addEventListener("delta", (event) => {
        const frame = JSON.parse((event as MessageEvent<string>).data) as {
          scope: string;
          revision: number;
        };
        invalidate(frame.scope);
      });

      // 心跳证明链路仍活,避免长时间无变更时被误判为断开
      source.addEventListener("heartbeat", () => {
        failures = 0;
        setStatus("live");
      });

      source.onerror = () => {
        source?.close();
        failures += 1;
        if (failures >= FAILURES_BEFORE_DISCONNECT) {
          setStatus("disconnected");
          // 连续断流可能是会话失效,探测一次认证状态
          if (failures === FAILURES_BEFORE_DISCONNECT) {
            void probeSession();
          }
        }
        if (disposed) {
          return;
        }
        if (timer !== undefined) {
          clearTimeout(timer);
        }
        timer = setTimeout(connect, reconnectDelay(failures));
      };
    };

    connect();
    return () => {
      disposed = true;
      batcher.dispose();
      source?.close();
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    };
  }, [queryClient, scopeKey]);

  return status;
}

/** overview 作用域的实时连接由外壳统一持有，避免每页各开一条 SSE */
const RealtimeContext = createContext<RealtimeStatus>("connecting");

export function RealtimeProvider({ children }: { children: ReactNode }) {
  const status = useRealtimeStream(["overview"]);
  return <RealtimeContext.Provider value={status}>{children}</RealtimeContext.Provider>;
}

export function useRealtimeStatus(): RealtimeStatus {
  return useContext(RealtimeContext);
}
