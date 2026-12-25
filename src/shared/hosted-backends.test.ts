import { describe, expect, it } from "vitest";
import {
  HOSTED_BACKENDS,
  HOSTED_BACKENDS_MAX,
  hostedAcpPreset,
  hostedResumeCommand,
  isHostedBackend,
  normalizeHostedBackends,
  parseHostedBackend,
} from "./hosted-backends.js";

describe("宿主后端标识注册表", () => {
  it("内置后端与合法 acp:<preset> 可解析,其余拒绝", () => {
    expect(HOSTED_BACKENDS).toEqual(["claude", "codex"]);
    expect(parseHostedBackend("claude")).toBe("claude");
    expect(parseHostedBackend(" codex ")).toBe("codex");
    expect(parseHostedBackend("acp:review-bot")).toBe("acp:review-bot");
    expect(parseHostedBackend("acp:a.b_c-1")).toBe("acp:a.b_c-1");

    for (const raw of [
      "",
      "gpt",
      "acp:",
      "acp:Review",
      "acp:-bad",
      "acp:bad space",
      `acp:${"a".repeat(65)}`,
    ]) {
      expect(parseHostedBackend(raw)).toBeUndefined();
      expect(isHostedBackend(raw)).toBe(false);
    }
    expect(isHostedBackend("acp:ops")).toBe(true);
  });

  it("发现上报归一化:非数组按空、过滤非法、去重并截断上限", () => {
    expect(normalizeHostedBackends(null)).toEqual([]);
    expect(normalizeHostedBackends("claude")).toEqual([]);
    expect(
      normalizeHostedBackends(["claude", " acp:ops ", 123, "acp:ops", "gpt", "codex"]),
    ).toEqual(["claude", "acp:ops", "codex"]);
    const many = Array.from({ length: HOSTED_BACKENDS_MAX + 5 }, (_, index) => `acp:p${index}`);
    expect(normalizeHostedBackends(many)).toHaveLength(HOSTED_BACKENDS_MAX);
  });

  it("acp 预设名提取与原生 CLI 接管命令", () => {
    expect(hostedAcpPreset("acp:review-bot")).toBe("review-bot");
    expect(hostedAcpPreset("claude")).toBeUndefined();

    expect(hostedResumeCommand("claude", "sess_1")).toBe("claude --resume sess_1");
    expect(hostedResumeCommand("codex", "thr_1")).toBe("codex resume thr_1");
    expect(hostedResumeCommand("acp:review-bot", "x")).toBeNull();
    expect(hostedResumeCommand("claude", "  ")).toBeNull();
    // 拼进终端命令的 id 不放行 shell 元字符
    for (const raw of ["sess_1; rm -rf ~", "sess 1", "$(id)", "sess_1\nls", "a".repeat(257)]) {
      expect(hostedResumeCommand("claude", raw)).toBeNull();
    }
  });
});
