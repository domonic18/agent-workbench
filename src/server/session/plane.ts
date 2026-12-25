/**
 * 会话平面的接线（arch/08）：CWIP 网关、AG-UI 事件总线、镜像装配、
 * 输入判定链、托管飞书入口、双面扇出与会话流端点。
 *
 * 会话层的模块不依赖 Fastify，接线集中在这里；app.ts 只调本函数一次。
 */
import type { FastifyInstance } from "fastify";
import type { CwipEvent } from "../../session/cwip/events.js";
import { createFeishuFanout } from "../../session/fanout/feishu.js";
import {
  createManagedFeishuHub,
  type ManagedFeishuConnector,
  type ManagedFeishuLogger,
} from "../../session/feishu/managed.js";
import { createSessionInputService } from "../../session/input/service.js";
import { createHostedUpstream } from "../../session/hosted/upstream.js";
import { createHostedCatalogStore } from "../../session/hosted/catalog.js";
import type { Db } from "../../store/database.js";
import { registerAgentBackendsRoutes } from "../routes/agent-backends.js";
import { registerAgentConversationRoutes } from "../routes/agent-conversation.js";
import { registerAgentFeishuRoutes } from "../routes/agent-feishu.js";
import { registerAgentNativeSessionsRoutes } from "../routes/agent-native-sessions.js";
import { registerAwNodeHostRoutes } from "../routes/aw-node-host.js";
import { registerAwNodeRoutes } from "../routes/aw-node.js";
import { registerAwNodeSessionRoutes } from "../routes/aw-node-session.js";
import { registerSessionRoutes } from "../routes/sessions.js";
import { registerCwipGateway, createCwipUpgrade } from "./cwip.js";
import { registerSessionBus } from "./bus.js";
import { createSessionMirrorHub } from "./mirror.js";
import { registerSessionStream, createSessionStreamUpgrade } from "./stream.js";
import { installUpgradeRouter } from "./upgrade.js";

export interface SessionPlaneOptions {
  db: Db;
  now?: () => number;
  /** CWIP 网关的入站事件旁路出口;主链路是会话事件总线 */
  cwipOnEvent?: (event: CwipEvent) => void;
  /** 托管 Agent 的飞书长连接器工厂;缺省不建立托管入口 */
  managedFeishuConnector?: (log: ManagedFeishuLogger) => ManagedFeishuConnector;
  /** 镜像附件落盘目录(arch/08 镜像节);缺省不启用非托管的飞书会话镜像 */
  sessionAttachmentDir?: string;
}

export function wireSessionPlane(app: FastifyInstance, options: SessionPlaneOptions): void {
  const { db } = options;
  const timing = options.now === undefined ? {} : { now: options.now };
  // CWIP 网关:cc-connect 以 cloud_web 平台连入的 WS 端点(arch/08 §3)
  // 入站事件先进会话事件总线(AG-UI 事件流落库),再走旁路出口
  const sessionBus = registerSessionBus(app, { db });
  // 镜像装配(arch/08 镜像节):非托管形态旁路观察 cc-connect 的飞书会话
  const mirrorHub =
    options.sessionAttachmentDir === undefined
      ? undefined
      : createSessionMirrorHub({
          db,
          bus: sessionBus,
          dir: options.sessionAttachmentDir,
          ...timing,
        });
  if (mirrorHub !== undefined) {
    mirrorHub.start();
    app.addHook("onClose", async () => {
      mirrorHub.stop();
    });
  }
  // 执行机端点:接入类(enroll/config/run-end)与会话类(镜像/注入)分注册器
  registerAwNodeRoutes(app, { db, ...timing });
  registerAwNodeSessionRoutes(app, {
    db,
    ...timing,
    ...(mirrorHub === undefined ? {} : { mirror: mirrorHub.service }),
  });
  // 宿主形态(hosted):aw-node 拉取注入/回注、上报后端归一化帧、登记后端会话身份
  const hostedCatalog = createHostedCatalogStore(timing);
  registerAwNodeHostRoutes(app, { db, bus: sessionBus, catalog: hostedCatalog, ...timing });
  const hostedUpstream = createHostedUpstream({ db, ...timing });
  const cwipGateway = registerCwipGateway(app, {
    db,
    onEvent: (event) => {
      app.log.debug({ kind: event.kind }, "CWIP 入站事件");
      void sessionBus.ingest(event).catch((error: unknown) => {
        app.log.error({ error }, "会话事件落库失败");
      });
      options.cwipOnEvent?.(event);
    },
  });
  // 会话输入路径:判定链 → 开轮 → 注入上游;待批处置同一条链
  const sessionInput = createSessionInputService({
    db,
    bus: sessionBus,
    upstream: cwipGateway,
    hosted: hostedUpstream,
    ...(mirrorHub === undefined ? {} : { mirror: mirrorHub.service }),
    ...timing,
  });
  registerSessionRoutes(app, {
    db,
    bus: sessionBus,
    input: sessionInput,
    ...(mirrorHub === undefined ? {} : { attachments: mirrorHub.attachments }),
    ...timing,
  });
  // 托管入口:每个托管 Agent 一条飞书长连接,消息与待批回调走同一条判定链
  const managedHub =
    options.managedFeishuConnector === undefined
      ? undefined
      : createManagedFeishuHub({
          db,
          input: sessionInput,
          connector: options.managedFeishuConnector(app.log),
          log: app.log,
          ...timing,
        });
  const syncManagedFeishu = async (): Promise<void> => {
    await managedHub?.sync();
  };
  registerAgentBackendsRoutes(app, { db, ...timing });
  registerAgentConversationRoutes(app, { db, bus: sessionBus, ...timing, onChanged: syncManagedFeishu });
  registerAgentNativeSessionsRoutes(app, { db, catalog: hostedCatalog, ...timing });
  registerAgentFeishuRoutes(app, { db, ...timing, onChanged: syncManagedFeishu });
  if (managedHub !== undefined) {
    void managedHub.sync();
    app.addHook("onClose", async () => {
      managedHub.stop();
    });
  }
  // 扇出:会话事件 → 飞书卡片 → 既有发件箱(浏览器面走 WS 端点)
  const feishuFanout = createFeishuFanout({ db, bus: sessionBus, log: app.log });
  feishuFanout.start();
  app.addHook("onClose", async () => {
    feishuFanout.stop();
  });
  const sessionStream = registerSessionStream(app, { db, bus: sessionBus, ...timing });
  // 同一个 HTTP 服务上多条 WS 端点,只能有一个 upgrade 监听器
  installUpgradeRouter(app, [
    createCwipUpgrade(cwipGateway),
    createSessionStreamUpgrade(sessionStream),
  ]);
}
