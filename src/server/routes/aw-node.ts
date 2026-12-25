import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ackMachineConfig, pullMachineConfig } from "../../domain/bootstrap/config-delivery.js";
import { saveDiscoveryReport } from "../../domain/bootstrap/discovery.js";
import { enrollMachine } from "../../domain/bootstrap/enroll.js";
import { BootstrapError } from "../../domain/bootstrap/errors.js";
import { consumeOneTimeToken } from "../../domain/bootstrap/one-time-token.js";
import { touchHeartbeat } from "../../domain/bootstrap/heartbeat.js";
import { IdentityError } from "../../domain/identity/errors.js";
import { createIdentityService, type IdentityService } from "../../domain/identity/service.js";
import { createRunService, type RunService } from "../../domain/run/service.js";
import { HOSTED_BACKENDS_MAX } from "../../shared/hosted-backends.js";
import type { Db } from "../../store/database.js";
import type { MachineRecord } from "../../store/repositories/machine.js";
import { requireMachineAuth } from "../middleware/machine-auth.js";
import { requireIdempotencyKey } from "../middleware/session.js";
import { domainError, invalidSchema } from "./http.js";

export interface AwNodeRoutesOptions {
  db: Db;
  now?: () => number;
  service?: IdentityService;
  runService?: RunService;
}

interface EnrollBody {
  token?: unknown;
  hostname?: unknown;
  os?: unknown;
  collector_version?: unknown;
}

function textOf(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new IdentityError("VALIDATION_FAILED", `${field} 必须是非空字符串`);
  }
  return value.trim();
}

/**
 * 定时任务快照(执行机本机 cc-connect 的计划)
 *
 * zod 对象默认剔除未声明字段,采集端多带什么也进不了库——
 * prompt/exec/session_key 这些敏感内容在协议层就没有位置。
 *
 * 时刻字段只要求是有限数(不要求整数):带小数的 epoch 属采集端实现细节,
 * 由域层归一化成整数毫秒。这里放宽是为了不让**一个字段不合规把整份发现报告打成 422**——
 * 那会让这台机器的项目元数据一起丢。
 */
const scheduleSchema = z.object({
  id: z.string().min(1).max(128),
  project: z.string().max(200),
  kind: z.enum(["cron", "timer"]),
  description: z.string().max(200),
  cron_expr: z.string().max(120).nullable(),
  scheduled_at: z.number().finite().nullable(),
  enabled: z.boolean(),
  last_run: z.number().finite().nullable(),
  next_run: z.number().finite().nullable(),
  last_error: z.string().max(400).nullable(),
  created_at: z.number().finite().nullable(),
  timezone: z.string().max(64),
});

const discoverySchema = z.object({
  // 允许空列表:执行机没装 cc-connect 时如实上报「扫描为空」,否则会每轮 422 死循环
  projects: z
    .array(
      z.object({
        name: z.string().min(1).max(200),
        cwd: z.string().max(1024).optional(),
        agents: z.array(z.unknown()).max(100).optional(),
        channels: z.array(z.unknown()).max(100).optional(),
        feishu_bot_name: z.string().max(128).optional(),
        feishu_bot_open_id: z.string().max(128).optional(),
      }),
    )
    .max(200),
  /** 本机定时任务快照;缺省即为空(整包覆盖) */
  schedules: z.array(scheduleSchema).max(500).optional(),
  /** 本机已探测到的宿主后端标识;缺省即为空 */
  backends: z.array(z.string().trim().min(1).max(64)).max(HOSTED_BACKENDS_MAX).optional(),
});

const ackSchema = z.object({
  agents: z
    .array(
      z.object({
        agent_id: z.string().min(1),
        config_version: z.number().int().min(1),
      }),
    )
    .min(1)
    .max(100),
});

const runEndSchema = z.object({
  agent_project: z.string().min(1).max(200),
  stream_id: z.string().min(1).max(256),
  ended_at: z.number().int().min(1).nullish(),
  exit_code: z.number().int().nullish(),
  signal: z.string().max(16).nullish(),
});

/**
 * 执行机加入(01 §2 / 04 §首次加入):安装脚本凭一次性 enroll token 兑换
 * 机器 ID 与长期采集密钥。无控制台会话,令牌即凭据;明文密钥只在响应出现一次。
 */
export function registerAwNodeRoutes(app: FastifyInstance, options: AwNodeRoutesOptions): void {
  const db = options.db;
  const now = options.now ?? Date.now;
  const service = options.service ?? createIdentityService({ db, now });
  const runService = options.runService ?? createRunService({ db, now });

  app.post("/api/aw-node/enroll", async (request, reply) => {
    const body = (request.body ?? {}) as EnrollBody;
    const token = typeof body.token === "string" ? body.token : "";
    if (token === "") {
      return reply.code(422).send({
        error: { code: "VALIDATION_FAILED", message: "token 必填" },
      });
    }
    let hostname: string;
    let os: string;
    let collectorVersion: string;
    try {
      hostname = textOf(body.hostname, "hostname");
      os = textOf(body.os, "os");
      collectorVersion = textOf(body.collector_version, "collector_version");
    } catch (error) {
      if (error instanceof IdentityError) {
        return reply.code(422).send({ error: { code: error.code, message: error.message } });
      }
      throw error;
    }
    const consumed = await consumeOneTimeToken(db, { purpose: "enroll", token, now });
    if (!consumed.ok) {
      return reply
        .code(consumed.reason === "invalid" ? 401 : 410)
        .send({ error: { code: "UNAUTHORIZED", message: "enroll token 无效或已失效" } });
    }
    const enrolled = await enrollMachine(
      { db, now, service },
      { hostname, os, collectorVersion },
    );
    return reply
      .code(201)
      .send({ machine_id: enrolled.machineId, collector_secret: enrolled.secret });
  });

  app.post(
    "/api/aw-node/discovery",
    { preHandler: [requireMachineAuth(db), requireIdempotencyKey()] },
    async (request, reply) => {
      const machine = request.machine as MachineRecord;
      const parsed = discoverySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        // 记字段路径(不记值):上报被拒时要知道是哪个字段不合规,否则只能靠猜
        request.log.warn(
          {
            issues: parsed.error.issues
              .slice(0, 5)
              .map((issue) => `${issue.path.join(".")}: ${issue.message}`),
          },
          "发现上报校验失败",
        );
        return invalidSchema(reply, parsed.error);
      }
      await saveDiscoveryReport(db, { machineId: machine.id, report: parsed.data, now });
      // 发现到达同时推进存活(两个时间源仍各自独立,01 §4);经域函数,路由不直连仓储
      await touchHeartbeat(db, machine.id, now());
      return { ok: true, received_at: now() };
    },
  );

  /**
   * run 收尾权威宣告(04 §2 三层信号之 L1):aw-node 的派发会话进程退出即一手事实,
   * 不等 30 分钟惰性切分。exit_code / signal 只入日志不落库,收尾原因恒为 process_exit。
   * 无 running run 返回 run_id=null,重复宣告幂等。
   */
  app.post("/api/aw-node/run-end", { preHandler: [requireMachineAuth(db)] }, async (request, reply) => {
    const machine = request.machine as MachineRecord;
    const parsed = runEndSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return invalidSchema(reply, parsed.error);
    }
    const body = parsed.data;
    const agent = await service.findAgentByMachine(machine.id, body.agent_project);
    if (agent === undefined || agent.status !== "active") {
      return reply.code(404).send({
        error: { code: "NOT_FOUND", message: "该机器下不存在启用的 Agent 项目" },
      });
    }
    const runId = await runService.endStream(agent.id, body.stream_id, body.ended_at ?? undefined);
    if (runId !== null) {
      request.log.info(
        { agentId: agent.id, streamId: body.stream_id, runId, exitCode: body.exit_code ?? null, signal: body.signal ?? null },
        "run 进程退出收尾",
      );
    }
    await touchHeartbeat(db, machine.id, now());
    return reply.code(200).send({ run_id: runId });
  });

  // 不加幂等重放:ACK 前每次请求都轮换并返回最新密钥,轮换本身就是恢复手段(01 §4)
  app.post("/api/aw-node/config", { preHandler: [requireMachineAuth(db)] }, async (request, reply) => {    const machine = request.machine as MachineRecord;
    try {
      return await pullMachineConfig({ db, now }, { machineId: machine.id });
    } catch (error) {
      if (error instanceof BootstrapError) {
        return domainError(reply, error);
      }
      throw error;
    }
  });

  app.post(
    "/api/aw-node/config/ack",
    { preHandler: [requireMachineAuth(db), requireIdempotencyKey()] },
    async (request, reply) => {
      const machine = request.machine as MachineRecord;
      const parsed = ackSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return invalidSchema(reply, parsed.error);
      }
      try {
        const result = await ackMachineConfig(
          { db, now },
          {
            machineId: machine.id,
            acks: parsed.data.agents.map((entry) => ({
              agentId: entry.agent_id,
              configVersion: entry.config_version,
            })),
          },
        );
        return { ok: true, config_status: result.config_status, acked: result.acked };
      } catch (error) {
        if (error instanceof BootstrapError) {
          return domainError(reply, error);
        }
        throw error;
      }
    },
  );
}
