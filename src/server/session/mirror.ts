/**
 * 镜像服务的服务器接线：构造附件库与镜像服务，起周期收口作业。
 *
 * 镜像未配置附件目录（测试/无镜像部署）时返回 undefined——aw-node 的
 * 镜像上报与附件取回路由都不注册，行为与既有降级一致。
 */
import {
  createAttachmentStore,
  type AttachmentStore,
} from "../../session/mirror/attachments.js";
import { SessionMirrorService } from "../../session/mirror/service.js";

export interface SessionMirrorHub {
  service: SessionMirrorService;
  /** 附件取回路由与镜像服务共用同一落盘实例 */
  attachments: AttachmentStore;
  start(): void;
  stop(): void;
}

export interface SessionMirrorHubOptions {
  db: import("../../store/database.js").Db;
  bus: import("../../session/bus/service.js").SessionBus;
  /** 附件落盘目录（workspace 下） */
  dir: string;
  now?: () => number;
  /** 装配收口周期：宽限窗口与注入超时的检查节奏 */
  tickMs?: number;
}

export function createSessionMirrorHub(options: SessionMirrorHubOptions): SessionMirrorHub {
  const attachments = createAttachmentStore(options.dir);
  const service = new SessionMirrorService({
    db: options.db,
    bus: options.bus,
    attachments,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  let timer: ReturnType<typeof setInterval> | undefined;

  const runTick = (): void => {
    void service.tick().catch(() => undefined);
  };

  return {
    service,
    attachments,
    start() {
      if (timer !== undefined) {
        return;
      }
      runTick();
      timer = setInterval(runTick, options.tickMs ?? 3_000);
      timer.unref();
    },
    stop() {
      if (timer === undefined) {
        return;
      }
      clearInterval(timer);
      timer = undefined;
    },
  };
}
