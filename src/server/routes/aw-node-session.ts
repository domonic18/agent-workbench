/**
 * aw-node 的会话平面端点（arch/08 镜像节）。
 *
 * 三条：镜像增量上报（只读旁路观察）、注入拉取与回执（控制台 → aw-node →
 * 本机 cc-connect webhook）。与 enroll/config 等接入端点分开注册——
 * 只有这两组需要会话镜像服务。
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { touchHeartbeat } from "../../domain/bootstrap/heartbeat.js";
import type { SessionMirrorService } from "../../session/mirror/service.js";
import { findAgentByMachineProject } from "../../store/repositories/agent.js";
import type { Db } from "../../store/database.js";
import {
  findSessionInjection,
  listPendingSessionInjections,
  settleSessionInjection,
} from "../../store/repositories/session-injection.js";
import type { MachineRecord } from "../../store/repositories/machine.js";
import { requireMachineAuth } from "../middleware/machine-auth.js";
import { invalidSchema } from "./http.js";

export interface AwNodeSessionRoutesOptions {
  db: Db;
  now?: () => number;
  /** 飞书会话镜像服务；未注入时镜像上报直接忽略（测试/无镜像部署） */
  mirror?: SessionMirrorService;
}

/**
 * 飞书会话镜像上报（非托管形态）：aw-node 本机只读轮询 cc-connect 后推增量。
 *
 * 富媒体字节走 base64，单条上限放宽到 16MB(二进制 12MB)——整包 bodyLimit 也放宽；
 * content 上限给长答复留余量，超出整批 422 由 aw-node 下轮原样重推(去重键不变)。
 */
const mirrorSchema = z.object({
  agent_project: z.string().min(1).max(200),
  sessions: z
    .array(
      z.object({
        session_key: z.string().min(1).max(256),
        session_id: z.string().min(1).max(128),
        agent_session_id: z.string().max(128),
        chat_id: z.string().max(128),
        entries: z
          .array(
            z.object({
              role: z.enum(["user", "assistant"]),
              content: z.string().max(200_000),
              timestamp: z.string().max(64),
            }),
          )
          .max(100),
        attachments: z
          .array(
            z.object({
              message_id: z.string().min(1).max(128),
              created_at: z.number().finite(),
              kind: z.enum(["image", "file", "audio", "media"]),
              name: z.string().max(256),
              mime: z.string().max(128),
              size: z.number().int().min(0),
              data_base64: z.string().max(16_000_000).optional(),
            }),
          )
          .max(50),
        history_count: z.number().int().min(0).optional(),
      }),
    )
    .max(50),
});

const injectionPullSchema = z.object({
  projects: z.array(z.string().min(1).max(200)).max(50),
});

const injectionAckSchema = z.object({
  id: z.number().int().min(1),
  ok: z.boolean(),
  error: z.string().max(500).optional(),
});

export function registerAwNodeSessionRoutes(
  app: FastifyInstance,
  options: AwNodeSessionRoutesOptions,
): void {
  const db = options.db;
  const now = options.now ?? Date.now;

  /**
   * 飞书会话镜像上报（非托管形态，arch/08 镜像节）。
   *
   * 只读旁路：控制台不持有飞书凭据、不向 cc-connect 写任何东西；
   * 富媒体字节大，bodyLimit 单独放宽，不影响其它路由的默认限制。
   */
  app.post(
    "/api/aw-node/session-mirror",
    { preHandler: [requireMachineAuth(db)], bodyLimit: 32 * 1024 * 1024 },
    async (request, reply) => {
      const machine = request.machine as MachineRecord;
      const parsed = mirrorSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        request.log.warn(
          {
            issues: parsed.error.issues
              .slice(0, 5)
              .map((issue) => `${issue.path.join(".")}: ${issue.message}`),
          },
          "会话镜像上报校验失败",
        );
        return invalidSchema(reply, parsed.error);
      }
      if (options.mirror === undefined) {
        return { ok: true, sessions: 0, backfill: [] };
      }
      const result = await options.mirror.ingest({ machineId: machine.id, body: parsed.data });
      await touchHeartbeat(db, machine.id, now());
      return { ok: true, sessions: result.sessions, backfill: result.backfill };
    },
  );

  /**
   * 拉取待注入（控制台 → aw-node → cc-connect webhook）。
   *
   * 请求里的项目名必须能对上这台机器的 Agent——否则一台机器可以凭项目名
   * 领走别的机器的注入。
   */
  app.post(
    "/api/aw-node/session-injection/pull",
    { preHandler: [requireMachineAuth(db)] },
    async (request, reply) => {
      const machine = request.machine as MachineRecord;
      const parsed = injectionPullSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return invalidSchema(reply, parsed.error);
      }
      const owned: string[] = [];
      for (const project of parsed.data.projects) {
        const agent = await findAgentByMachineProject(db, machine.id, project);
        if (agent !== undefined && agent.status === "active") {
          owned.push(project);
        }
      }
      const items = await listPendingSessionInjections(db, { projects: owned });
      return {
        items: items.map((item) => ({
          id: item.id,
          stream_key: item.streamKey,
          project: item.ccProject,
          session_key: item.ccSessionKey,
          content: item.content,
        })),
      };
    },
  );

  /** 注入回执：aw-node 调完 webhook 后回执 sent/failed；重复回执幂等 */
  app.post(
    "/api/aw-node/session-injection/ack",
    { preHandler: [requireMachineAuth(db)] },
    async (request, reply) => {
      const machine = request.machine as MachineRecord;
      const parsed = injectionAckSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return invalidSchema(reply, parsed.error);
      }
      const injection = await findSessionInjection(db, parsed.data.id);
      if (injection === undefined) {
        return reply.code(404).send({ error: { code: "NOT_FOUND", message: "注入记录不存在" } });
      }
      const agent = await findAgentByMachineProject(db, machine.id, injection.ccProject);
      if (agent === undefined) {
        return reply.code(403).send({
          error: { code: "FORBIDDEN", message: "该注入不属于这台机器" },
        });
      }
      await settleSessionInjection(db, {
        id: parsed.data.id,
        ok: parsed.data.ok,
        error: parsed.data.error,
        now: now(),
      });
      await touchHeartbeat(db, machine.id, now());
      return { ok: true };
    },
  );
}
