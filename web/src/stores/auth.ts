import { useSyncExternalStore } from "react";

/**
 * 认证状态机:认证真相的唯一持有者。
 * unknown 表示启动探测未完成,此时路由只等待、不渲染受保护页面;
 * 每次状态跃迁递增代次,请求发出时记下代次,401 回报只认当前代次——
 * 旧代次的迟到 401 不能推翻重新登录后的新状态。
 */
export type AuthSnapshot =
  | { status: "unknown" }
  | { status: "unauthenticated"; setupRequired: boolean }
  | { status: "authenticated" };

type Listener = () => void;

const listeners = new Set<Listener>();
let snapshot: AuthSnapshot = { status: "unknown" };
let epoch = 0;

function sameSnapshot(a: AuthSnapshot, b: AuthSnapshot): boolean {
  if (a.status !== b.status) {
    return false;
  }
  if (a.status === "unauthenticated" && b.status === "unauthenticated") {
    return a.setupRequired === b.setupRequired;
  }
  return true;
}

function transition(next: AuthSnapshot): void {
  if (sameSnapshot(snapshot, next)) {
    return;
  }
  epoch += 1;
  snapshot = next;
  for (const listener of [...listeners]) {
    listener();
  }
}

export function getAuthSnapshot(): AuthSnapshot {
  return snapshot;
}

export function subscribeAuth(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAuthSnapshot(): AuthSnapshot {
  return useSyncExternalStore(subscribeAuth, getAuthSnapshot, getAuthSnapshot);
}

/** 请求发出时记下的认证代次 */
export function authEpoch(): number {
  return epoch;
}

/** 探测结果落账:探测期间发生过登录/登出跃迁则丢弃,不覆盖新状态 */
export function settleProbe(startEpoch: number, next: AuthSnapshot): void {
  if (epoch !== startEpoch) {
    return;
  }
  transition(next);
}

export function markAuthenticated(): void {
  transition({ status: "authenticated" });
}

export function markUnauthenticated(setupRequired = false): void {
  transition({ status: "unauthenticated", setupRequired });
}

/** 401 回报:只有当前已登录会话(代次一致)的 401 才转未登录;旧代次与并发重复一律忽略 */
export function reportUnauthorized(requestEpoch: number): void {
  if (snapshot.status !== "authenticated" || requestEpoch !== epoch) {
    return;
  }
  transition({ status: "unauthenticated", setupRequired: false });
}

/** 自动免登的客户端护栏:登出后抑制、失败后冷却,避免登录页反复自动重入 */
const FEISHU_AUTO_SUPPRESS_KEY = "aw:feishu-auto-suppress";
const FEISHU_AUTO_COOLDOWN_KEY = "aw:feishu-auto-cooldown";
const FEISHU_AUTO_COOLDOWN_MS = 30_000;

export function suppressFeishuAutoLogin(): void {
  try {
    window.sessionStorage.setItem(FEISHU_AUTO_SUPPRESS_KEY, "1");
  } catch {
    // 存不下就只在本次页面生命周期内靠冷却兜底
  }
}

export function isFeishuAutoLoginSuppressed(): boolean {
  try {
    return window.sessionStorage.getItem(FEISHU_AUTO_SUPPRESS_KEY) !== null;
  } catch {
    return false;
  }
}

export function clearFeishuAutoLoginSuppression(): void {
  try {
    window.sessionStorage.removeItem(FEISHU_AUTO_SUPPRESS_KEY);
  } catch {
    // 同上:存储不可用时不阻断手动登录
  }
}

export function recordFeishuAutoLoginFailure(now = Date.now()): void {
  try {
    window.sessionStorage.setItem(
      FEISHU_AUTO_COOLDOWN_KEY,
      String(now + FEISHU_AUTO_COOLDOWN_MS),
    );
  } catch {
    // 存不下就交给单飞与卸载取消兜底
  }
}

export function inFeishuAutoLoginCooldown(now = Date.now()): boolean {
  try {
    const raw = window.sessionStorage.getItem(FEISHU_AUTO_COOLDOWN_KEY);
    if (raw === null) {
      return false;
    }
    const until = Number(raw);
    return Number.isFinite(until) && now < until;
  } catch {
    return false;
  }
}
