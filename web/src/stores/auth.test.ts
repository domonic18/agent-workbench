import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  authEpoch,
  clearFeishuAutoLoginSuppression,
  getAuthSnapshot,
  inFeishuAutoLoginCooldown,
  isFeishuAutoLoginSuppressed,
  markAuthenticated,
  markUnauthenticated,
  recordFeishuAutoLoginFailure,
  reportUnauthorized,
  settleProbe,
  subscribeAuth,
  suppressFeishuAutoLogin,
} from "./auth.js";

beforeEach(() => {
  markUnauthenticated();
  sessionStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("认证状态机", () => {
  it("探测无跃迁时落账", () => {
    markUnauthenticated();
    const start = authEpoch();
    settleProbe(start, { status: "authenticated" });
    expect(getAuthSnapshot()).toEqual({ status: "authenticated" });
  });

  it("探测期间发生过跃迁则结果作废", () => {
    markUnauthenticated();
    const start = authEpoch();
    markAuthenticated();
    settleProbe(start, { status: "unauthenticated", setupRequired: false });
    expect(getAuthSnapshot()).toEqual({ status: "authenticated" });
  });

  it("当前代次的 401 转为未登录，并发重复只跃迁一次", () => {
    markUnauthenticated();
    markAuthenticated();
    const epoch = authEpoch();
    const listener = vi.fn();
    const unsubscribe = subscribeAuth(listener);
    reportUnauthorized(epoch);
    reportUnauthorized(epoch);
    unsubscribe();
    expect(getAuthSnapshot()).toEqual({ status: "unauthenticated", setupRequired: false });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("未登录时的 401 不改变状态", () => {
    markUnauthenticated();
    const epoch = authEpoch();
    const listener = vi.fn();
    const unsubscribe = subscribeAuth(listener);
    reportUnauthorized(epoch);
    unsubscribe();
    expect(getAuthSnapshot()).toEqual({ status: "unauthenticated", setupRequired: false });
    expect(listener).not.toHaveBeenCalled();
  });

  it("旧代次 401 不推翻重新登录后的状态", () => {
    markUnauthenticated();
    markAuthenticated();
    const stale = authEpoch();
    markUnauthenticated();
    markAuthenticated();
    reportUnauthorized(stale);
    expect(getAuthSnapshot()).toEqual({ status: "authenticated" });
  });

  it("未初始化标记随快照保留", () => {
    markUnauthenticated(true);
    expect(getAuthSnapshot()).toEqual({ status: "unauthenticated", setupRequired: true });
  });
});

describe("飞书自动免登护栏", () => {
  it("登出抑制自动免登，手动操作可清除", () => {
    expect(isFeishuAutoLoginSuppressed()).toBe(false);
    suppressFeishuAutoLogin();
    expect(isFeishuAutoLoginSuppressed()).toBe(true);
    clearFeishuAutoLoginSuppression();
    expect(isFeishuAutoLoginSuppressed()).toBe(false);
  });

  it("自动免登失败后冷却 30 秒，到期自动解除", () => {
    const now = 1_000_000;
    recordFeishuAutoLoginFailure(now);
    expect(inFeishuAutoLoginCooldown(now + 1)).toBe(true);
    expect(inFeishuAutoLoginCooldown(now + 30_000)).toBe(false);
  });
});
