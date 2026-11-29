import { describe, expect, it } from "vitest";
import {
  agentIdOfWebScope,
  buildSessionKey,
  CONSOLE_PLATFORM,
  isWebScope,
  parseSessionKey,
  webScope,
} from "./keys.js";

describe("会话键", () => {
  it("三段式:平台:scope:用户", () => {
    const key = buildSessionKey({ platform: CONSOLE_PLATFORM, scope: "oc_chat", userId: "ou_user" });
    expect(key).toBe("console:oc_chat:ou_user");
    expect(parseSessionKey(key)).toEqual({
      platform: "console",
      scope: "oc_chat",
      userId: "ou_user",
    });
  });

  it("Web 起源的 scope 带 Agent 维度,同一管理员对两个 Agent 不撞键", () => {
    const first = webScope("agt_a");
    const second = webScope("agt_b");
    expect(first).not.toBe(second);
    expect(isWebScope(first)).toBe(true);
    expect(isWebScope("oc_chat")).toBe(false);
    expect(agentIdOfWebScope(first)).toBe("agt_a");
    expect(agentIdOfWebScope("oc_chat")).toBeUndefined();
  });

  it("上游两段式(群共享)也能解析:用户与 scope 同值", () => {
    expect(parseSessionKey("console:oc_chat")).toEqual({
      platform: "console",
      scope: "oc_chat",
      userId: "oc_chat",
    });
  });

  it("格式不合返回 undefined,不猜", () => {
    expect(parseSessionKey("")).toBeUndefined();
    expect(parseSessionKey("console")).toBeUndefined();
    expect(parseSessionKey(":oc_chat:ou_user")).toBeUndefined();
    expect(parseSessionKey("console::ou_user")).toBeUndefined();
    expect(parseSessionKey("console:oc_chat:")).toBeUndefined();
  });
});
