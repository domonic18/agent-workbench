import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostedEvent } from "../../../src/shared/hosted-wire.js";
import type { HostedBackendCallbacks, HostedBackendProcess } from "./backend.js";
import { spawnClaudeBackend } from "./claude-backend.js";

/**
 * Claude 后端用例的夹具：临时 fake claude 可执行脚本 + 捕获对象。
 *
 * 脚本记录 argv/cwd 与收到的 stdin 行，按 env 给定的脚本吐出 stdout 帧。
 */
const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require("node:fs");
const logPath = process.env.FAKE_CLAUDE_LOG;
const log = (entry) => { if (logPath) fs.appendFileSync(logPath, JSON.stringify(entry) + "\\n"); };
log({ argv: process.argv.slice(2), cwd: process.cwd() });
const emit = (lines) => { for (const line of lines) process.stdout.write(JSON.stringify(line) + "\\n"); };
process.stdout.write("this line is not json\\n");
emit(JSON.parse(process.env.FAKE_CLAUDE_EMIT || "[]"));
const onUser = JSON.parse(process.env.FAKE_CLAUDE_ON_USER || "[]");
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let index;
  while ((index = buf.indexOf("\\n")) >= 0) {
    const raw = buf.slice(0, index).trim();
    buf = buf.slice(index + 1);
    if (raw === "") continue;
    const parsed = JSON.parse(raw);
    log({ stdin: parsed });
    if (parsed.type === "user" && onUser.length > 0) emit(onUser);
  }
});
const exitAfter = process.env.FAKE_CLAUDE_EXIT_AFTER_MS;
if (exitAfter !== undefined) {
  setTimeout(() => process.exit(Number(process.env.FAKE_CLAUDE_EXIT_CODE || "0")), Number(exitAfter));
}
`;

export interface LogEntry {
  argv?: string[];
  cwd?: string;
  stdin?: Record<string, unknown>;
}

export interface Capture {
  events: HostedEvent[];
  raws: unknown[];
  sessionIds: string[];
  exits: Array<{ code: number | null; signal: NodeJS.Signals | null }>;
}

export function waitFor(check: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  return new Promise((resolve, reject) => {
    const poll = (): void => {
      if (check()) {
        resolve();
        return;
      }
      if (Date.now() > deadline) {
        reject(new Error(`超时等待:${label}`));
        return;
      }
      setTimeout(poll, 10);
    };
    poll();
  });
}

export function controlFrame(requestId: string, subtype = "can_use_tool"): Record<string, unknown> {
  return {
    type: "control_request",
    request_id: requestId,
    request: {
      subtype,
      tool_name: "Bash",
      input: { command: "rm -rf /tmp/x" },
      description: "执行命令",
      tool_use_id: "toolu_1",
    },
  };
}

export interface SpawnOptions {
  sessionId?: string;
  resumeSessionId?: string;
  cwd?: string;
  emit?: unknown[];
  onUser?: unknown[];
  exitAfterMs?: number;
  exitCode?: number;
}

export interface ClaudeBackendHarness {
  dir: string;
  scriptPath: string;
  capture: Capture;
  spawn(options?: SpawnOptions): HostedBackendProcess;
  logEntries(): LogEntry[];
  stdinLines(): Record<string, unknown>[];
  cleanup(): void;
}

const ENV_KEYS = [
  "FAKE_CLAUDE_LOG",
  "FAKE_CLAUDE_EMIT",
  "FAKE_CLAUDE_ON_USER",
  "FAKE_CLAUDE_EXIT_AFTER_MS",
  "FAKE_CLAUDE_EXIT_CODE",
];

export function createClaudeBackendHarness(): ClaudeBackendHarness {
  const dir = mkdtempSync(join(tmpdir(), "aw-claude-backend-"));
  const scriptPath = join(dir, "claude");
  const logPath = join(dir, "log.jsonl");
  writeFileSync(scriptPath, FAKE_CLAUDE, "utf8");
  chmodSync(scriptPath, 0o755);
  /** 每个用例一份捕获对象:被 kill 的旧进程迟到回调只落进旧对象,不污染下个用例 */
  const capture: Capture = { events: [], raws: [], sessionIds: [], exits: [] };
  const procs: HostedBackendProcess[] = [];
  for (const key of ENV_KEYS) {
    delete process.env[key];
  }
  process.env.FAKE_CLAUDE_LOG = logPath;

  function spawn(options: SpawnOptions = {}): HostedBackendProcess {
    if (options.emit !== undefined) {
      process.env.FAKE_CLAUDE_EMIT = JSON.stringify(options.emit);
    } else {
      delete process.env.FAKE_CLAUDE_EMIT;
    }
    if (options.onUser !== undefined) {
      process.env.FAKE_CLAUDE_ON_USER = JSON.stringify(options.onUser);
    } else {
      delete process.env.FAKE_CLAUDE_ON_USER;
    }
    if (options.exitAfterMs !== undefined) {
      process.env.FAKE_CLAUDE_EXIT_AFTER_MS = String(options.exitAfterMs);
      process.env.FAKE_CLAUDE_EXIT_CODE = String(options.exitCode ?? 0);
    } else {
      delete process.env.FAKE_CLAUDE_EXIT_AFTER_MS;
    }
    const callbacks: HostedBackendCallbacks = {
      onEvent: (event, raw) => {
        capture.events.push(event);
        capture.raws.push(raw);
      },
      onSessionId: (id) => capture.sessionIds.push(id),
      onExit: (result) => capture.exits.push(result),
    };
    const proc = spawnClaudeBackend({
      backend: "claude",
      cwd: options.cwd ?? dir,
      sessionId: options.sessionId ?? "sess-default",
      resumeSessionId: options.resumeSessionId ?? "",
      claudePath: scriptPath,
      callbacks,
    });
    procs.push(proc);
    return proc;
  }

  function logEntries(): LogEntry[] {
    if (!existsSync(logPath)) {
      return [];
    }
    return readFileSync(logPath, "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as LogEntry);
  }

  function stdinLines(): Record<string, unknown>[] {
    return logEntries()
      .map((entry) => entry.stdin)
      .filter((line): line is Record<string, unknown> => line !== undefined);
  }

  function cleanup(): void {
    for (const proc of procs) {
      proc.kill();
    }
    for (const key of ENV_KEYS) {
      delete process.env[key];
    }
    rmSync(dir, { recursive: true, force: true });
  }

  return { dir, scriptPath, capture, spawn, logEntries, stdinLines, cleanup };
}
