import { execFile } from "node:child_process";
import { delimiter } from "node:path";

// launchd 环境 PATH 极简，按候选目录兜底后再拼原 PATH。
const GIT_CANDIDATE_DIRS = ["/usr/bin", "/opt/homebrew/bin", "/usr/local/bin"];
const MAX_GIT_TIMEOUT_MS = 10_000;

function gitEnvPath() {
  const entries = (process.env.PATH ?? "").split(delimiter).filter((item) => item !== "");
  return [...GIT_CANDIDATE_DIRS, ...entries].join(delimiter);
}

// 输出非空 → true；git 不可用或非 git 目录等失败 → "unknown"（调用方 WARN 放行）。
export function probeWorktreeDirty(cwd, timeoutMs) {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["-C", cwd, "status", "--porcelain"],
      { timeout: Math.min(timeoutMs, MAX_GIT_TIMEOUT_MS), env: { ...process.env, PATH: gitEnvPath() } },
      (error, stdout) => {
        if (error !== null) {
          resolve("unknown");
          return;
        }
        resolve(stdout.trim() !== "");
      },
    );
  });
}
