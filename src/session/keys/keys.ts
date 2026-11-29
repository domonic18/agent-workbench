/**
 * 会话键（arch/08 §4.1）。
 *
 * 上游 cc-connect 的会话身份就是网关传入的 `session_key` 本身：同键复用同一条
 * 活会话与上下文，异键新开一条。所以键的命名空间由控制台全权决定，
 * 但**必须与 cc-connect 里的平台实例名同源**——第一段不等于平台 `name` 时，
 * 上游按会话键反查平台会失败，表现为定时消息发不出去。
 */

/** 控制台侧的 cloud_web 平台实例名；须与 cc-connect 配置里的 name 一致 */
export const CONSOLE_PLATFORM = "console";

/** Web 面的用户段：控制台是单管理员会话 */
export const WEB_USER_ID = "admin";

export interface SessionKeyParts {
  platform: string;
  /** 群聊为 chat_id；Web 起源的会话为 `web-<agentId>` */
  scope: string;
  userId: string;
}

/** Web 起源会话的 scope 段；带 Agent 维度，免得同一管理员对两个 Agent 撞键 */
export function webScope(agentId: string): string {
  return `web-${agentId}`;
}

/**
 * Web 起源会话的流键；控制台生成，两个面用同一把键即同一会话。
 * 第一段是该 Agent 的 cloud_web 平台实例名（默认 `console`），须与 cc-connect 配置一致。
 */
export function webSessionKey(agentId: string, platform: string = CONSOLE_PLATFORM): string {
  return `${platform}:${webScope(agentId)}:${WEB_USER_ID}`;
}

export function isWebScope(scope: string): boolean {
  return scope.startsWith("web-");
}

/**
 * 会话键的平台段：取该 Agent 的 cloud_web 平台实例名，没配就用默认的。
 * 判定链、Web 建会话、飞书入口三处共用这一份口径，别各写各的。
 */
export function platformSegment(ccPlatformName: string | undefined): string {
  return ccPlatformName === undefined || ccPlatformName === ""
    ? CONSOLE_PLATFORM
    : ccPlatformName;
}

/** 从 scope 段取回 Agent；非 Web 起源的会话没有这一层 */
export function agentIdOfWebScope(scope: string): string | undefined {
  return isWebScope(scope) ? scope.slice("web-".length) : undefined;
}

export function buildSessionKey(parts: SessionKeyParts): string {
  return `${parts.platform}:${parts.scope}:${parts.userId}`;
}

/**
 * 解析会话键；格式不合就返回 undefined，不猜。
 * 上游群聊共享模式只有两段（`platform:chat`），此时 userId 与 scope 同值。
 */
export function parseSessionKey(key: string): SessionKeyParts | undefined {
  const trimmed = key.trim();
  const first = trimmed.indexOf(":");
  if (first <= 0) {
    return undefined;
  }
  const platform = trimmed.slice(0, first);
  const rest = trimmed.slice(first + 1);
  const second = rest.indexOf(":");
  if (second < 0) {
    return rest === "" ? undefined : { platform, scope: rest, userId: rest };
  }
  const scope = rest.slice(0, second);
  const userId = rest.slice(second + 1);
  if (scope === "" || userId === "") {
    return undefined;
  }
  return { platform, scope, userId };
}
