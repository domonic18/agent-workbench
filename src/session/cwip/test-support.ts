/**
 * CWIP 网关的测试脚手架：起真 HTTP 服务 + 真 WS 客户端，不连数据库。
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import type { CwipEvent } from "./events.js";
import { createCwipGateway, type CwipGateway, type CwipIdentity } from "./gateway.js";

export const TOKEN = "ag-1.secret-1";

/** cc-connect 实测形状的注册帧 */
export const REGISTER = {
  type: "register",
  platform: "cw-spike",
  client: "cc-connect",
  project: "cw-spike",
  transport: "websocket",
  metadata: { protocol_version: 1 },
};

export interface Harness {
  url: string;
  gateway: CwipGateway;
  events: CwipEvent[];
  close: () => Promise<void>;
}

export function startHarness(
  options: {
    capabilities?: readonly string[];
    identity?: CwipIdentity | undefined;
    acceptToken?: string;
  } = {},
): Promise<Harness> {
  const events: CwipEvent[] = [];
  const gateway = createCwipGateway({
    authenticate: async (token) => {
      if (token !== (options.acceptToken ?? TOKEN)) {
        return undefined;
      }
      return options.identity === undefined ? { agentId: "ag-1" } : options.identity;
    },
    ...(options.capabilities === undefined ? {} : { capabilities: options.capabilities }),
    onEvent: (event) => events.push(event),
  });
  const server: Server = createServer((_request, response) => {
    response.writeHead(404).end();
  });
  server.on("upgrade", (request, socket, head) => {
    void gateway.handleUpgrade(request, socket, head);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `ws://127.0.0.1:${port}/bridge/cwip`,
        gateway,
        events,
        close: async () => {
          gateway.close();
          await new Promise<void>((done) => server.close(() => done()));
        },
      });
    });
  });
}

export async function connect(url: string, token?: string): Promise<WebSocket> {
  const target = token === undefined ? url : `${url}?token=${encodeURIComponent(token)}`;
  const socket = new WebSocket(target);
  await new Promise<void>((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", reject);
  });
  return socket;
}

export function nextFrame(
  socket: WebSocket,
  timeoutMs = 2000,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("等待帧超时")), timeoutMs);
    socket.once("message", (data) => {
      clearTimeout(timer);
      resolve(JSON.parse(data.toString()) as Record<string, unknown>);
    });
  });
}

/** 连接并完成注册握手，返回已注册的 socket */
export async function connectRegistered(
  url: string,
  token: string,
): Promise<WebSocket> {
  const socket = await connect(url, token);
  const ack = nextFrame(socket);
  socket.send(JSON.stringify(REGISTER));
  await ack;
  return socket;
}
