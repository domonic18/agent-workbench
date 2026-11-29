/**
 * 会话事件流的 WebSocket 端点（arch/08 §4.5 / §7.1）。
 *
 * AG-UI 1.0 没有标准 WS 绑定，本端点按自定义绑定实现：一帧一个 AG-UI 事件对象，
 * `seq` 放 `metadata.aw`，断线重连带 `after=<seq>` 补发缺口。
 *
 * 鉴权走控制台会话 Cookie；**升级前**拒绝（401，不升级）。
 */
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { FastifyInstance } from "fastify";
import { WebSocketServer, type WebSocket } from "ws";
import type { SessionBus } from "../../session/bus/service.js";
import { toWireFrame } from "../../session/bus/wire.js";
import type { SessionEventRow } from "../../store/repositories/session-event.js";
import type { Db } from "../../store/database.js";
import { findActiveSession } from "../../store/repositories/session.js";
import { parseCookies, SESSION_COOKIE } from "../middleware/session.js";
import type { UpgradeHandler } from "./upgrade.js";

const PATH_PREFIX = "/api/sessions/";
const PATH_SUFFIX = "/stream";

export interface SessionStreamOptions {
  db: Db;
  bus: SessionBus;
  now?: () => number;
}

/** 从路径里取会话流键；格式不合返回 undefined */
export function streamKeyOfPath(path: string): string | undefined {
  if (!path.startsWith(PATH_PREFIX) || !path.endsWith(PATH_SUFFIX)) {
    return undefined;
  }
  const raw = path.slice(PATH_PREFIX.length, path.length - PATH_SUFFIX.length);
  if (raw === "" || raw.includes("/")) {
    return undefined;
  }
  try {
    return decodeURIComponent(raw);
  } catch {
    return undefined;
  }
}

function rejectUpgrade(socket: Duplex, status: number, reason: string): void {
  socket.write(
    `HTTP/1.1 ${status} ${reason}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`,
  );
  socket.destroy();
}

export interface SessionStream {
  /** 升级处理；鉴权不过直接 401 且不升级 */
  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void>;
  close(): void;
}

export function createSessionStream(options: SessionStreamOptions): SessionStream {
  const now = options.now ?? Date.now;
  const wss = new WebSocketServer({ noServer: true });

  wss.on("connection", (socket: WebSocket, streamKey: string, afterSeq: number) => {
    // 先订阅再补发：补发期间到达的新事件先进缓冲区，补发结束后按 seq 顺序补齐
    let lastSeq = afterSeq;
    let ready = false;
    const buffered: SessionEventRow[] = [];
    const send = (row: SessionEventRow): void => {
      if (row.seq <= lastSeq) {
        return;
      }
      lastSeq = row.seq;
      socket.send(JSON.stringify(toWireFrame(row)));
    };
    const flush = (): void => {
      for (const pending of buffered.splice(0)) {
        send(pending);
      }
    };
    const unsubscribe = options.bus.subscribe(streamKey, (row) => {
      buffered.push(row);
      if (ready) {
        flush();
      }
    });
    socket.on("close", () => {
      unsubscribe();
    });
    socket.on("error", () => {
      unsubscribe();
    });

    void options.bus
      .replay(streamKey, afterSeq)
      .then((rows) => {
        for (const row of rows) {
          send(row);
        }
        ready = true;
        flush();
      })
      .catch(() => {
        socket.close();
      });
  });

  return {
    async handleUpgrade(request, socket, head) {
      const url = new URL(request.url ?? "/", "http://localhost");
      const streamKey = streamKeyOfPath(url.pathname);
      if (streamKey === undefined) {
        rejectUpgrade(socket, 404, "Not Found");
        return;
      }
      const cookie = parseCookies(request.headers.cookie)[SESSION_COOKIE];
      if (cookie === undefined) {
        rejectUpgrade(socket, 401, "Unauthorized");
        return;
      }
      const active = await findActiveSession(options.db, cookie, now());
      if (active === undefined) {
        rejectUpgrade(socket, 401, "Unauthorized");
        return;
      }
      const rawAfter = url.searchParams.get("after");
      const parsedAfter = rawAfter === null ? 0 : Number(rawAfter);
      const afterSeq = Number.isFinite(parsedAfter) && parsedAfter > 0 ? Math.floor(parsedAfter) : 0;
      if (socket.destroyed) {
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit("connection", ws, streamKey, afterSeq);
      });
    },
    close() {
      wss.close();
    },
  };
}

/** 交给统一升级路由器的处理器 */
export function createSessionStreamUpgrade(stream: SessionStream): UpgradeHandler {
  return {
    matches: (path) => streamKeyOfPath(path) !== undefined,
    handle: (request, socket, head) => {
      void stream.handleUpgrade(request, socket, head);
    },
  };
}

export function registerSessionStream(app: FastifyInstance, options: SessionStreamOptions): SessionStream {
  const stream = createSessionStream(options);
  app.addHook("onClose", async () => {
    stream.close();
  });
  return stream;
}
