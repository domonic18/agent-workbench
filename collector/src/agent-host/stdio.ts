/**
 * 宿主后端适配器共用的子进程 JSONL 读写与终止辅助。
 */
import type { ChildProcess } from "node:child_process";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 向子进程 stdin 写一行 JSON；进程已结束或管道不可写返回 false */
export function writeJsonLine(child: ChildProcess, payload: Record<string, unknown>): boolean {
  if (child.stdin === null || child.stdin.destroyed) {
    return false;
  }
  try {
    child.stdin.write(`${JSON.stringify(payload)}\n`);
    return true;
  } catch {
    return false;
  }
}

/** 逐行读取子进程 stdout 的 JSON 对象帧；非 JSON 诊断行与数组/标量行忽略 */
export function readJsonLines(
  child: ChildProcess,
  onFrame: (frame: Record<string, unknown>) => void,
): void {
  let buffered = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    buffered += chunk.toString("utf8");
    let index = buffered.indexOf("\n");
    while (index >= 0) {
      const line = buffered.slice(0, index).trim();
      buffered = buffered.slice(index + 1);
      if (line !== "") {
        try {
          const parsed: unknown = JSON.parse(line);
          if (isRecord(parsed)) {
            onFrame(parsed);
          }
        } catch {
          // 非 JSON 诊断行直接忽略，原帧只存合法事件
        }
      }
      index = buffered.indexOf("\n");
    }
  });
}

/** 先 SIGTERM，宽限期后仍未结束再 SIGKILL */
export function terminateChild(child: ChildProcess, isFinished: () => boolean): void {
  if (isFinished()) {
    return;
  }
  child.kill("SIGTERM");
  const timer = setTimeout(() => {
    if (!isFinished()) {
      child.kill("SIGKILL");
    }
  }, 5_000);
  timer.unref();
}
