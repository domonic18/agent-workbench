/**
 * ACP 原生会话目录列举（宿主形态，Batch 4）。
 *
 * 只为「原生会话交接」服务：起临时 ACP 后端进程，initialize 后按
 * `session/list` 翻页列出该后端在本机既有的会话；只读，不恢复也不改会话。
 */
import { spawn } from "node:child_process";
import type { HostedCatalogEntry } from "../../../src/shared/hosted-wire.js";
import { cliChildPath } from "../dispatch-session.js";
import { acpCatalogEntry, acpInitializeParams } from "./acp-protocol.js";
import { isRecord, readJsonLines, terminateChild, writeJsonLine } from "./stdio.js";
import { asString } from "./text.js";

const DEFAULT_LIST_TIMEOUT_MS = 10_000;
const MAX_PAGES = 20;
const MAX_ENTRIES = 200;

export interface ListAcpSessionsOptions {
  /** ACP 后端可执行文件绝对路径 */
  command: string;
  args: readonly string[];
  /** 列出该工作目录下的会话 */
  cwd: string;
  timeoutMs?: number;
}

export function listAcpSessions(options: ListAcpSessionsOptions): Promise<HostedCatalogEntry[]> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_LIST_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    const child = spawn(options.command, [...options.args], {
      cwd: options.cwd,
      env: { ...process.env, PATH: cliChildPath(options.command) },
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.stderr?.pipe(process.stderr);

    let done = false;
    let closed = false;
    let nextId = 1;
    let initializeId: number | null = null;
    let listId: number | null = null;
    let cursor: string | undefined;
    const seenCursors = new Set<string>();
    const seenSessions = new Set<string>();
    const entries: HostedCatalogEntry[] = [];
    let timer: ReturnType<typeof setTimeout> | null = null;

    function finish(error: string | null): void {
      if (done) {
        return;
      }
      done = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      terminateChild(child, () => closed);
      if (error !== null) {
        reject(new Error(error));
      } else {
        resolve(entries);
      }
    }

    function sendRequest(method: string, params: Record<string, unknown>): number | null {
      const id = nextId;
      nextId += 1;
      return writeJsonLine(child, { jsonrpc: "2.0", id, method, params }) ? id : null;
    }

    function requestNextPage(): void {
      const id = sendRequest("session/list", {
        cwd: options.cwd,
        ...(cursor === undefined ? {} : { cursor }),
      });
      if (id === null) {
        finish("ACP 后端进程未就绪");
        return;
      }
      listId = id;
    }

    child.on("error", () => finish("无法启动 ACP 后端"));
    child.on("close", () => {
      closed = true;
      finish("ACP 后端提前退出");
    });

    readJsonLines(child, (message) => {
      const method = asString(message.method);
      if (method !== "") {
        if (message.id !== undefined && message.id !== null) {
          writeJsonLine(child, {
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32601, message: `unsupported server request: ${method}` },
          });
        }
        return;
      }
      if (typeof message.id !== "number") {
        return;
      }
      const error = isRecord(message.error)
        ? asString(message.error.message) || "ACP 请求失败"
        : "";
      const result = isRecord(message.result) ? message.result : {};
      if (message.id === initializeId) {
        initializeId = null;
        if (error !== "") {
          finish(error);
          return;
        }
        const agent = isRecord(result.agentCapabilities) ? result.agentCapabilities : {};
        const sessionCaps = isRecord(agent.sessionCapabilities) ? agent.sessionCapabilities : {};
        if (!isRecord(sessionCaps.list)) {
          finish("该后端不支持列出原生会话");
          return;
        }
        requestNextPage();
        return;
      }
      if (message.id !== listId) {
        return;
      }
      listId = null;
      if (error !== "") {
        finish(error);
        return;
      }
      const sessions = Array.isArray(result.sessions) ? result.sessions : [];
      for (const raw of sessions) {
        const entry = acpCatalogEntry(raw);
        if (entry === null || seenSessions.has(entry.session_id)) {
          continue;
        }
        seenSessions.add(entry.session_id);
        entries.push(entry);
        if (entries.length >= MAX_ENTRIES) {
          finish(null);
          return;
        }
      }
      const next = asString(result.nextCursor);
      if (next === "" || next === cursor || seenCursors.has(next) || seenCursors.size >= MAX_PAGES) {
        finish(null);
        return;
      }
      seenCursors.add(next);
      cursor = next;
      requestNextPage();
    });

    const initId = sendRequest("initialize", acpInitializeParams());
    if (initId === null) {
      finish("ACP 后端进程未就绪");
      return;
    }
    initializeId = initId;
    timer = setTimeout(() => finish("列举原生会话超时"), timeoutMs);
    timer.unref();
  });
}
