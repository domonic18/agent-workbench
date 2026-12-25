import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HOSTED_ACP_PRESETS } from "../../../src/shared/hosted-backends.js";
import {
  availableHostedBackends,
  createHostBackendStarters,
  resolveAcpPresets,
  resolveHostBackendPaths,
} from "./registry.js";

describe("宿主后端注册表", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "aw-registry-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function executable(name: string): string {
    const path = join(dir, name);
    writeFileSync(path, "#!/bin/sh\n", "utf8");
    chmodSync(path, 0o755);
    return path;
  }

  it("预设目录:内置为底,覆盖同 key 原地替换、新 key 追加", () => {
    expect(resolveAcpPresets()).toEqual([...HOSTED_ACP_PRESETS]);
    const merged = resolveAcpPresets([
      { key: "gemini", label: "Gemini 自定", command: "/x/gemini", args: ["--acp"] },
      { key: "local", label: "Local", command: "my-acp", args: [] },
    ]);
    expect(merged).toHaveLength(HOSTED_ACP_PRESETS.length + 1);
    const gemini = merged.find((spec) => spec.key === "gemini");
    expect(gemini).toEqual({
      key: "gemini",
      label: "Gemini 自定",
      command: "/x/gemini",
      args: ["--acp"],
    });
    expect(merged.at(-1)?.key).toBe("local");
  });

  it("解析本机后端:内置按提示路径,ACP 按 PATH/绝对路径探测,不存在的省略", () => {
    const claude = executable("claude");
    const codex = executable("codex");
    const gemini = executable("gemini-bin");
    const missing = join(dir, "missing");
    const paths = resolveHostBackendPaths({
      claudeHint: claude,
      codexHint: codex,
      acpPresets: [
        { key: "gemini", label: "Gemini CLI", command: gemini, args: ["--experimental-acp"] },
        { key: "pi", label: "Pi", command: "pi-acp", args: [] },
      ],
      pathEnv: dir,
    });
    expect(paths).toEqual({
      claude,
      codex,
      acp: { gemini: { command: gemini, args: ["--experimental-acp"] } },
    });

    // 无任何 ACP 可解析时不产出 acp 键,保持内置形态的形状
    const builtinOnly = resolveHostBackendPaths({
      claudeHint: claude,
      codexHint: missing,
      acpPresets: [{ key: "pi", label: "Pi", command: missing, args: [] }],
      pathEnv: dir,
    });
    expect(builtinOnly).toEqual({ claude });
  });

  it("可用后端清单与启动器跟随解析结果", () => {
    const paths = {
      claude: "/x/claude",
      acp: {
        gemini: { command: "/x/gemini", args: ["--experimental-acp"] },
        pi: { command: "/x/pi-acp", args: [] as string[] },
      },
    };
    expect(availableHostedBackends(paths)).toEqual(["claude", "acp:gemini", "acp:pi"]);
    expect(Object.keys(createHostBackendStarters(paths)).sort()).toEqual([
      "acp:gemini",
      "acp:pi",
      "claude",
    ]);
  });
});
