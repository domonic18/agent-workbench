import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { probeSession } from "./auth.js";
import {
  createScopeBatcher,
  getClientId,
  queryKeyForScope,
  queryKeysForScope,
  reconnectDelay,
  useRealtimeStream,
} from "./stream.js";

vi.mock("./auth.js", () => ({
  probeSession: vi.fn(async () => ({ status: "authenticated" })),
}));

describe("实时订阅辅助", () => {
  afterEach(() => {
    localStorage.clear();
  });

  it("重连退避 1s 起翻倍,封顶 30s", () => {
    expect(reconnectDelay(1)).toBe(1_000);
    expect(reconnectDelay(2)).toBe(2_000);
    expect(reconnectDelay(3)).toBe(4_000);
    expect(reconnectDelay(6)).toBe(30_000);
    expect(reconnectDelay(20)).toBe(30_000);
  });

  it("client_id 稳定且符合服务端校验", () => {
    const first = getClientId();
    expect(first).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    expect(getClientId()).toBe(first);
  });

  it("非法 client_id 会被替换", () => {
    localStorage.setItem("aw_client_id", "../bad");
    const id = getClientId();
    expect(id).not.toBe("../bad");
    expect(id).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
  });

  it("scope 映射到查询键", () => {
    expect(queryKeyForScope("overview")).toEqual(["overview"]);
    expect(queryKeyForScope("task:tsk_1")).toEqual(["task", "tsk_1"]);
    expect(queryKeyForScope("work_item:wim_1")).toEqual(["work-item", "wim_1"]);
    expect(queryKeyForScope("unknown")).toEqual([]);
  });

  it("overview 水位同时失效总览、任务列表与 Agent 名册", () => {
    expect(queryKeysForScope("overview")).toEqual([
      { queryKey: ["overview"], exact: false },
      { queryKey: ["tasks"], exact: false },
      // 名册精确匹配:前缀匹配会连带重取逐 Agent 的删除影响预览
      { queryKey: ["agents"], exact: true },
      { queryKey: ["work-items"], exact: false },
    ]);
    expect(queryKeysForScope("task:tsk_1")).toEqual([
      { queryKey: ["task", "tsk_1"], exact: false },
    ]);
    expect(queryKeysForScope("work_item:wim_1")).toEqual([
      { queryKey: ["work-item", "wim_1"], exact: false },
    ]);
    expect(queryKeysForScope("unknown")).toEqual([]);
  });

  it("详情键与列表键不串味", () => {
    // ["work-item","wim_1"] 是详情前缀,不该命中列表的 ["work-items",...]
    expect(queryKeyForScope("work_item:wim_1")[0]).not.toBe("work-items");
  });
});

describe("失效突发合并", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("首个 scope 立即失效,窗口内后续突发合并到窗口尾部", () => {
    vi.useFakeTimers();
    const flush = vi.fn();
    const batcher = createScopeBatcher(flush, 200);

    batcher.add("overview");
    expect(flush).toHaveBeenCalledTimes(1);
    expect(flush).toHaveBeenLastCalledWith(["overview"]);

    batcher.add("task:t1");
    batcher.add("task:t2");
    batcher.add("overview");
    expect(flush).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(200);
    expect(flush).toHaveBeenCalledTimes(2);
    expect(new Set(flush.mock.calls[1]?.[0] as string[])).toEqual(
      new Set(["task:t1", "task:t2", "overview"]),
    );

    batcher.add("work_item:w1");
    expect(flush).toHaveBeenCalledTimes(3);
    batcher.dispose();
  });

  it("dispose 取消定时器并丢弃未 flush 的队列", () => {
    vi.useFakeTimers();
    const flush = vi.fn();
    const batcher = createScopeBatcher(flush, 200);

    batcher.add("overview");
    batcher.add("task:t1");
    batcher.dispose();
    vi.advanceTimersByTime(500);
    expect(flush).toHaveBeenCalledTimes(1);
  });
});

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  onerror: (() => void) | null = null;
  closed = false;
  listeners = new Map<string, (event: unknown) => void>();

  constructor(_url: string) {
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.set(type, listener);
  }

  close(): void {
    this.closed = true;
  }
}

describe("实时订阅连接生命周期", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    FakeEventSource.instances = [];
    vi.mocked(probeSession).mockClear();
    vi.stubGlobal("EventSource", FakeEventSource);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function mountStream(): { unmount: () => void } {
    const client = new QueryClient();
    function Wrapper({ children }: { children: ReactNode }): ReactNode {
      return createElement(QueryClientProvider, { client }, children);
    }
    const { unmount } = renderHook(() => useRealtimeStream(["overview"]), {
      wrapper: Wrapper,
    });
    return { unmount };
  }

  it("重复 onerror 只保留一个重连定时器，连续 3 次断流后探测认证", () => {
    const { unmount } = mountStream();
    expect(FakeEventSource.instances).toHaveLength(1);

    const first = FakeEventSource.instances[0]!;
    act(() => {
      first.onerror?.();
    });
    act(() => {
      first.onerror?.();
    });
    expect(vi.mocked(probeSession)).not.toHaveBeenCalled();

    // 两次失败后间隔应为 2s:1s 时不应重连
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(FakeEventSource.instances).toHaveLength(1);
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(FakeEventSource.instances).toHaveLength(2);

    act(() => {
      FakeEventSource.instances[1]!.onerror?.();
    });
    expect(vi.mocked(probeSession)).toHaveBeenCalledTimes(1);
    unmount();
  });
});
