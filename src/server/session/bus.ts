/**
 * 会话事件总线的 Fastify 接线：建总线，并把 CWIP 入站事件喂给它。
 *
 * 总线本身在 `src/session/bus/`；本文件只做「应用 ↔ 总线」这一层。
 */
import type { FastifyInstance } from "fastify";
import { SessionBus } from "../../session/bus/service.js";
import type { Db } from "../../store/database.js";

declare module "fastify" {
  interface FastifyInstance {
    /** 会话事件总线；仅在注入 db 的应用里存在 */
    sessionBus?: SessionBus;
  }
}

export interface SessionBusOptions {
  db: Db;
}

export function registerSessionBus(
  app: FastifyInstance,
  options: SessionBusOptions,
): SessionBus {
  const bus = new SessionBus({ db: options.db, log: app.log });
  app.decorate("sessionBus", bus);
  return bus;
}
