/**
 * 飞书租户 token：本机换 token、缓存复用，绝不外传。
 *
 * 凭据来自本机 cc-connect 配置里的飞书应用，只在本机内存流转。
 */
/** 可注入的 fetch 实现（测试用） */
export type FetchLike = typeof fetch;

const TOKEN_URL = "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal";
export interface FeishuTokenProvider {
  /** 取租户 token；失败返回 undefined，由调用方下轮重试 */
  token(appId: string, appSecret: string): Promise<string | undefined>;
  /** 清缓存（凭据轮换后强制重取） */
  invalidate(appId?: string): void;
}

export interface FeishuTokenProviderOptions {
  /** token 缓存时长，默认 90 分钟（飞书 token 约 2 小时有效） */
  ttlMs?: number;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  now?: () => number;
}

export function createFeishuTokenProvider(options: FeishuTokenProviderOptions = {}): FeishuTokenProvider {
  const ttlMs = options.ttlMs ?? 90 * 60_000;
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const now = options.now ?? Date.now;
  const cache = new Map<string, { token: string; expiresAt: number }>();

  async function fetchToken(appId: string, appSecret: string): Promise<string | undefined> {
    try {
      const response = await fetchImpl(TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const json = (await response.json()) as { tenant_access_token?: unknown };
      const token = json.tenant_access_token;
      return typeof token === "string" && token !== "" ? token : undefined;
    } catch {
      return undefined;
    }
  }

  return {
    async token(appId, appSecret) {
      const cached = cache.get(appId);
      if (cached !== undefined && cached.expiresAt > now()) {
        return cached.token;
      }
      const token = await fetchToken(appId, appSecret);
      if (token === undefined) {
        return undefined;
      }
      cache.set(appId, { token, expiresAt: now() + ttlMs });
      return token;
    },
    invalidate(appId) {
      if (appId === undefined) {
        cache.clear();
        return;
      }
      cache.delete(appId);
    },
  };
}
