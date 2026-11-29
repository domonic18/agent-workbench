/**
 * WS 升级路由：同一个 HTTP 服务上可能有多条 WS 端点（CWIP 网关、会话事件流）。
 *
 * 只能有一个 `upgrade` 监听器：谁先处理谁负责升级，**不归自己管的一律销毁**，
 * 不能让请求悬着（也不许别的处理器再接手已被销毁的 socket）。
 */
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { FastifyInstance } from "fastify";

export interface UpgradeHandler {
  /** 路径是否归我处理（路径不含查询串） */
  matches(path: string): boolean;
  handle(request: IncomingMessage, socket: Duplex, head: Buffer): void;
}

export function installUpgradeRouter(
  app: FastifyInstance,
  handlers: readonly UpgradeHandler[],
): void {
  const onUpgrade = (
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): void => {
    const path = (request.url ?? "").split("?")[0] ?? "";
    const handler = handlers.find((item) => item.matches(path));
    if (handler === undefined) {
      socket.destroy();
      return;
    }
    handler.handle(request, socket, head);
  };
  app.server.on("upgrade", onUpgrade);
  app.addHook("onClose", async () => {
    app.server.off("upgrade", onUpgrade);
  });
}
