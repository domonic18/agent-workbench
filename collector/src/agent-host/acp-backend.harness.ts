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
import { spawnAcpBackend } from "./acp-backend.js";

/**
 * ACP 后端用例的夹具：临时 fake ACP 可执行脚本（JSON-RPC over stdio）。
 *
 * 脚本记录 argv/cwd 与收到的 stdin 行，按 env 应答 initialize / session / prompt /
 * list，在指定时机吐出给定的通知帧或服务端请求。
 */
const FAKE_ACP = `#!/usr/bin/env node
const fs = require("node:fs");
const logPath = process.env.FAKE_ACP_LOG;
const log = (entry) => { if (logPath) fs.appendFileSync(logPath, JSON.stringify(entry) + "\\n"); };
log({ argv: process.argv.slice(2), cwd: process.cwd() });
const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\\n");
const emit = (frames) => { for (const frame of frames) send(frame); };
process.stdout.write("this line is not json\\n");
let listIndex = 0;
let heldPromptId = null;
let buf = "";
function onFrame(parsed) {
  log({ stdin: parsed });
  if (parsed.method === "initialize") {
    const error = process.env.FAKE_ACP_INIT_ERROR;
    if (error) {
      send({ jsonrpc: "2.0", id: parsed.id, error: { code: -32000, message: error } });
    } else {
      send({
        jsonrpc: "2.0",
        id: parsed.id,
        result: {
          protocolVersion: 1,
          agentCapabilities: JSON.parse(process.env.FAKE_ACP_CAPS || "{}"),
        },
      });
    }
  } else if (parsed.method === "session/new") {
    const error = process.env.FAKE_ACP_SESSION_ERROR;
    if (error) {
      send({ jsonrpc: "2.0", id: parsed.id, error: { code: -32000, message: error } });
    } else {
      send({
        jsonrpc: "2.0",
        id: parsed.id,
        result: { sessionId: process.env.FAKE_ACP_SESSION_ID || "sess_acp_1" },
      });
      emit(JSON.parse(process.env.FAKE_ACP_ON_NEW || "[]"));
    }
  } else if (parsed.method === "session/resume" || parsed.method === "session/load") {
    emit(JSON.parse(process.env.FAKE_ACP_ON_RESUME || "[]"));
    const error = process.env.FAKE_ACP_SESSION_ERROR;
    if (error) {
      send({ jsonrpc: "2.0", id: parsed.id, error: { code: -32000, message: error } });
    } else if (parsed.method === "session/resume") {
      const sessionId = process.env.FAKE_ACP_RESUME_SESSION_ID || parsed.params.sessionId;
      send({ jsonrpc: "2.0", id: parsed.id, result: { sessionId } });
    } else {
      send({ jsonrpc: "2.0", id: parsed.id, result: {} });
    }
  } else if (parsed.method === "session/prompt") {
    emit(JSON.parse(process.env.FAKE_ACP_ON_PROMPT || "[]"));
    const error = process.env.FAKE_ACP_PROMPT_ERROR;
    if (error) {
      send({ jsonrpc: "2.0", id: parsed.id, error: { code: -32000, message: error } });
    } else if (process.env.FAKE_ACP_HOLD_PROMPT) {
      heldPromptId = parsed.id;
    } else {
      send({
        jsonrpc: "2.0",
        id: parsed.id,
        result: { stopReason: process.env.FAKE_ACP_STOP || "end_turn" },
      });
    }
  } else if (parsed.method === "session/list") {
    const error = process.env.FAKE_ACP_LIST_ERROR;
    if (error) {
      send({ jsonrpc: "2.0", id: parsed.id, error: { code: -32000, message: error } });
    } else {
      const pages = JSON.parse(process.env.FAKE_ACP_LIST || '[{"sessions":[]}]');
      const page = pages[listIndex] || { sessions: [] };
      listIndex += 1;
      send({ jsonrpc: "2.0", id: parsed.id, result: page });
    }
  } else if (parsed.method === undefined && parsed.id !== undefined) {
    emit(JSON.parse(process.env.FAKE_ACP_ON_RESPONSE || "[]"));
    if (heldPromptId !== null) {
      send({
        jsonrpc: "2.0",
        id: heldPromptId,
        result: { stopReason: process.env.FAKE_ACP_STOP || "end_turn" },
      });
      heldPromptId = null;
    }
  }
}
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let index;
  while ((index = buf.indexOf("\\n")) >= 0) {
    const raw = buf.slice(0, index).trim();
    buf = buf.slice(index + 1);
    if (raw !== "") onFrame(JSON.parse(raw));
  }
});
const exitAfter = process.env.FAKE_ACP_EXIT_AFTER_MS;
if (exitAfter !== undefined) {
  setTimeout(() => process.exit(Number(process.env.FAKE_ACP_EXIT_CODE || "0")), Number(exitAfter));
}
`;

export interface AcpLogEntry {
  argv?: string[];
  cwd?: string;
  stdin?: Record<string, unknown>;
}

export interface AcpCapture {
  events: HostedEvent[];
  raws: unknown[];
  sessionIds: string[];
  exits: Array<{ code: number | null; signal: NodeJS.Signals | null }>;
}

export interface AcpSpawnOptions {
  resumeSessionId?: string;
  cwd?: string;
  caps?: Record<string, unknown>;
  initError?: string;
  sessionError?: string;
  sessionId?: string;
  resumeSessionIdOut?: string;
  onNew?: unknown[];
  onResume?: unknown[];
  stop?: string;
  promptError?: string;
  onPrompt?: unknown[];
  holdPrompt?: boolean;
  onResponse?: unknown[];
  exitAfterMs?: number;
  exitCode?: number;
}

export interface AcpBackendHarness {
  dir: string;
  scriptPath: string;
  logPath: string;
  capture: AcpCapture;
  spawn(options?: AcpSpawnOptions): HostedBackendProcess;
  /** 供目录列举用例直接设置 env（session/list 页与初始化能力） */
  setEnv(env: Record<string, string | undefined>): void;
  logEntries(): AcpLogEntry[];
  stdinLines(): Record<string, unknown>[];
  cleanup(): void;
}

const ENV_KEYS = [
  "FAKE_ACP_LOG",
  "FAKE_ACP_CAPS",
  "FAKE_ACP_INIT_ERROR",
  "FAKE_ACP_SESSION_ERROR",
  "FAKE_ACP_SESSION_ID",
  "FAKE_ACP_RESUME_SESSION_ID",
  "FAKE_ACP_ON_NEW",
  "FAKE_ACP_ON_RESUME",
  "FAKE_ACP_STOP",
  "FAKE_ACP_PROMPT_ERROR",
  "FAKE_ACP_ON_PROMPT",
  "FAKE_ACP_HOLD_PROMPT",
  "FAKE_ACP_ON_RESPONSE",
  "FAKE_ACP_EXIT_AFTER_MS",
  "FAKE_ACP_EXIT_CODE",
  "FAKE_ACP_LIST",
  "FAKE_ACP_LIST_ERROR",
];

export function createAcpBackendHarness(): AcpBackendHarness {
  const dir = mkdtempSync(join(tmpdir(), "aw-acp-backend-"));
  const scriptPath = join(dir, "fake-acp");
  const logPath = join(dir, "log.jsonl");
  writeFileSync(scriptPath, FAKE_ACP, "utf8");
  chmodSync(scriptPath, 0o755);
  const capture: AcpCapture = { events: [], raws: [], sessionIds: [], exits: [] };
  const procs: HostedBackendProcess[] = [];
  for (const key of ENV_KEYS) {
    delete process.env[key];
  }
  process.env.FAKE_ACP_LOG = logPath;

  function setEnv(env: Record<string, string | undefined>): void {
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }

  function json(value: unknown[] | undefined): string | undefined {
    return value === undefined ? undefined : JSON.stringify(value);
  }

  function spawn(options: AcpSpawnOptions = {}): HostedBackendProcess {
    setEnv({
      FAKE_ACP_CAPS: options.caps === undefined ? "{}" : JSON.stringify(options.caps),
      FAKE_ACP_INIT_ERROR: options.initError,
      FAKE_ACP_SESSION_ERROR: options.sessionError,
      FAKE_ACP_SESSION_ID: options.sessionId,
      FAKE_ACP_RESUME_SESSION_ID: options.resumeSessionIdOut,
      FAKE_ACP_ON_NEW: json(options.onNew),
      FAKE_ACP_ON_RESUME: json(options.onResume),
      FAKE_ACP_STOP: options.stop,
      FAKE_ACP_PROMPT_ERROR: options.promptError,
      FAKE_ACP_ON_PROMPT: json(options.onPrompt),
      FAKE_ACP_HOLD_PROMPT: options.holdPrompt === true ? "1" : undefined,
      FAKE_ACP_ON_RESPONSE: json(options.onResponse),
      FAKE_ACP_EXIT_AFTER_MS:
        options.exitAfterMs === undefined ? undefined : String(options.exitAfterMs),
      FAKE_ACP_EXIT_CODE:
        options.exitAfterMs === undefined ? undefined : String(options.exitCode ?? 0),
    });
    const callbacks: HostedBackendCallbacks = {
      onEvent: (event, raw) => {
        capture.events.push(event);
        capture.raws.push(raw);
      },
      onSessionId: (id) => capture.sessionIds.push(id),
      onExit: (result) => capture.exits.push(result),
    };
    const proc = spawnAcpBackend({
      backend: "acp:fake",
      cwd: options.cwd ?? dir,
      sessionId: "sess-preset",
      resumeSessionId: options.resumeSessionId ?? "",
      command: scriptPath,
      args: ["--acp"],
      callbacks,
    });
    procs.push(proc);
    return proc;
  }

  function logEntries(): AcpLogEntry[] {
    if (!existsSync(logPath)) {
      return [];
    }
    return readFileSync(logPath, "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as AcpLogEntry);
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

  return { dir, scriptPath, logPath, capture, spawn, setEnv, logEntries, stdinLines, cleanup };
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
