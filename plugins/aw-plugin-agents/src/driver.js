import { spawn } from "node:child_process";
import { buildDriverArgs } from "./args.js";
import { createLineBuffer } from "./line-buffer.js";
import { createAcpProtocol } from "./protocol/acp.js";
import { createClaudeStreamProtocol } from "./protocol/claude-stream.js";
import { createCodexProtocol } from "./protocol/codex-app-server.js";

const STDERR_TAIL = 4000;
const KILL_GRACE_MS = 2000;

function createProtocol(kind, hooks) {
  if (kind === "claude-code" || kind === "workbuddy") return createClaudeStreamProtocol(hooks);
  if (kind === "codex") return createCodexProtocol(hooks);
  return createAcpProtocol(hooks);
}

export function startDriver({ entry, conversation, cwd, hooks, onExit }) {
  const kind = conversation.kind;
  let child;
  let finished = false;
  let stderrTail = "";

  function writeLine(line) {
    if (child === undefined || child.stdin === undefined || child.stdin.destroyed) return;
    try {
      child.stdin.write(`${line}\n`);
    } catch {
      /* stdin 已关闭 */
    }
  }

  const protocol = createProtocol(kind, { ...hooks, write: writeLine });
  const driver = { protocol, dispose: () => {} };

  const lines = createLineBuffer((line) => {
    try {
      protocol.handleLine(line);
    } catch {
      /* 坏行跳过 */
    }
  });

  function finish(info) {
    if (finished) return;
    finished = true;
    const tail = stderrTail.trim();
    try {
      onExit({ ...info, ...(tail.length > 0 ? { stderrTail: tail } : {}) });
    } catch {
      /* 收尾失败不崩宿主 */
    }
  }

  try {
    // 凭据与环境变量由子进程原样继承(cc-switch 经 HOME/env 生效),不注入、不改写
    child = spawn(entry.command, buildDriverArgs(kind, entry, conversation), {
      cwd,
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch (error) {
    finish({ error });
    return driver;
  }

  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => lines.push(chunk));
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderrTail = `${stderrTail}${chunk}`.slice(-STDERR_TAIL);
  });
  child.once("error", (error) => finish({ error }));
  child.once("close", (code, signal) => {
    lines.flush();
    finish({ code, signal });
  });

  driver.dispose = () => {
    try {
      child.stdin?.end();
    } catch {
      /* ignore */
    }
    if (finished || child.exitCode !== null || child.signalCode !== null) return;
    try {
      child.kill("SIGTERM");
    } catch {
      /* ignore */
    }
    const timer = setTimeout(() => {
      if (!finished) {
        try {
          child.kill("SIGKILL");
        } catch {
          /* ignore */
        }
      }
    }, KILL_GRACE_MS);
    timer.unref?.();
  };

  protocol.start({
    cwd,
    model: conversation.model,
    permissionMode: conversation.permissionMode,
    sessionRef: conversation.agentSessionRef,
  });
  return driver;
}
