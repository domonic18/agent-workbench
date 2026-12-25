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
import { spawnCodexBackend } from "./codex-backend.js";

/**
 * Codex 后端用例的夹具：临时 fake codex 可执行脚本（实现 app-server JSON-RPC）。
 *
 * 脚本记录 argv/cwd 与收到的 stdin 行，按 env 应答 initialize / thread / turn，
 * 并在 turn/start 或审批应答后吐出给定的通知帧。
 */
const FAKE_CODEX = `#!/usr/bin/env node
const fs = require("node:fs");
const logPath = process.env.FAKE_CODEX_LOG;
const log = (entry) => { if (logPath) fs.appendFileSync(logPath, JSON.stringify(entry) + "\\n"); };
log({ argv: process.argv.slice(2), cwd: process.cwd() });
const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\\n");
const emit = (frames) => { for (const frame of frames) send(frame); };
process.stdout.write("this line is not json\\n");
emit(JSON.parse(process.env.FAKE_CODEX_EMIT || "[]"));
const onTurn = JSON.parse(process.env.FAKE_CODEX_ON_TURN || "[]");
const onResponse = JSON.parse(process.env.FAKE_CODEX_ON_RESPONSE || "[]");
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
    if (parsed.method === "initialize") {
      const error = process.env.FAKE_CODEX_INIT_ERROR;
      if (error) {
        send({ jsonrpc: "2.0", id: parsed.id, error: { code: -32000, message: error } });
      } else {
        send({ jsonrpc: "2.0", id: parsed.id, result: { userAgent: "fake-codex" } });
      }
    } else if (parsed.method === "thread/start" || parsed.method === "thread/resume") {
      const error = process.env.FAKE_CODEX_THREAD_ERROR;
      if (error) {
        send({ jsonrpc: "2.0", id: parsed.id, error: { code: -32000, message: error } });
      } else if (parsed.method === "thread/start") {
        send({ jsonrpc: "2.0", id: parsed.id, result: { thread: { id: process.env.FAKE_CODEX_THREAD_ID || "thr_1" } } });
      } else {
        send({ jsonrpc: "2.0", id: parsed.id, result: { thread: { id: parsed.params.threadId } } });
      }
    } else if (parsed.method === "turn/start") {
      const error = process.env.FAKE_CODEX_TURN_ERROR;
      if (error) {
        send({ jsonrpc: "2.0", id: parsed.id, error: { code: -32000, message: error } });
      } else {
        send({ jsonrpc: "2.0", id: parsed.id, result: { turn: { id: "turn_1" } } });
        emit(onTurn);
      }
    } else if (parsed.method === undefined && parsed.id !== undefined) {
      emit(onResponse);
    }
  }
});
const exitAfter = process.env.FAKE_CODEX_EXIT_AFTER_MS;
if (exitAfter !== undefined) {
  setTimeout(() => process.exit(Number(process.env.FAKE_CODEX_EXIT_CODE || "0")), Number(exitAfter));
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

export interface SpawnOptions {
  resumeSessionId?: string;
  cwd?: string;
  emit?: unknown[];
  onTurn?: unknown[];
  onResponse?: unknown[];
  threadId?: string;
  initError?: string;
  threadError?: string;
  turnError?: string;
  exitAfterMs?: number;
  exitCode?: number;
}

export interface CodexBackendHarness {
  dir: string;
  scriptPath: string;
  capture: Capture;
  spawn(options?: SpawnOptions): HostedBackendProcess;
  logEntries(): LogEntry[];
  stdinLines(): Record<string, unknown>[];
  cleanup(): void;
}

const ENV_KEYS = [
  "FAKE_CODEX_LOG",
  "FAKE_CODEX_EMIT",
  "FAKE_CODEX_ON_TURN",
  "FAKE_CODEX_ON_RESPONSE",
  "FAKE_CODEX_THREAD_ID",
  "FAKE_CODEX_INIT_ERROR",
  "FAKE_CODEX_THREAD_ERROR",
  "FAKE_CODEX_TURN_ERROR",
  "FAKE_CODEX_EXIT_AFTER_MS",
  "FAKE_CODEX_EXIT_CODE",
];

export function createCodexBackendHarness(): CodexBackendHarness {
  const dir = mkdtempSync(join(tmpdir(), "aw-codex-backend-"));
  const scriptPath = join(dir, "codex");
  const logPath = join(dir, "log.jsonl");
  writeFileSync(scriptPath, FAKE_CODEX, "utf8");
  chmodSync(scriptPath, 0o755);
  /** 每个用例一份捕获对象:被 kill 的旧进程迟到回调只落进旧对象,不污染下个用例 */
  const capture: Capture = { events: [], raws: [], sessionIds: [], exits: [] };
  const procs: HostedBackendProcess[] = [];
  for (const key of ENV_KEYS) {
    delete process.env[key];
  }
  process.env.FAKE_CODEX_LOG = logPath;

  function setEnv(key: string, value: string | undefined): void {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }

  function spawn(options: SpawnOptions = {}): HostedBackendProcess {
    setEnv("FAKE_CODEX_EMIT", options.emit === undefined ? undefined : JSON.stringify(options.emit));
    setEnv("FAKE_CODEX_ON_TURN", options.onTurn === undefined ? undefined : JSON.stringify(options.onTurn));
    setEnv(
      "FAKE_CODEX_ON_RESPONSE",
      options.onResponse === undefined ? undefined : JSON.stringify(options.onResponse),
    );
    setEnv("FAKE_CODEX_THREAD_ID", options.threadId);
    setEnv("FAKE_CODEX_INIT_ERROR", options.initError);
    setEnv("FAKE_CODEX_THREAD_ERROR", options.threadError);
    setEnv("FAKE_CODEX_TURN_ERROR", options.turnError);
    setEnv(
      "FAKE_CODEX_EXIT_AFTER_MS",
      options.exitAfterMs === undefined ? undefined : String(options.exitAfterMs),
    );
    setEnv("FAKE_CODEX_EXIT_CODE", options.exitAfterMs === undefined ? undefined : String(options.exitCode ?? 0));
    const callbacks: HostedBackendCallbacks = {
      onEvent: (event, raw) => {
        capture.events.push(event);
        capture.raws.push(raw);
      },
      onSessionId: (id) => capture.sessionIds.push(id),
      onExit: (result) => capture.exits.push(result),
    };
    const proc = spawnCodexBackend({
      backend: "codex",
      cwd: options.cwd ?? dir,
      sessionId: "sess-default",
      resumeSessionId: options.resumeSessionId ?? "",
      codexPath: scriptPath,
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
