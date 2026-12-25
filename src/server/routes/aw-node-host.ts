/**
 * 宿主形态（hosted）的 aw-node 端点：拉取注入/回注、回执、上报后端归一化帧、
 * 登记后端会话身份（arch/08 宿主形态）。
 *
 * 与其它 aw-node 端点同样走机器 Bearer 鉴权；归属按「Agent 在本机且形态为 hosted」校验。
 */
import type { FastifyInstance } from "fastify";
import { touchHeartbeat } from "../../domain/bootstrap/heartbeat.js";
import type { SessionBus } from "../../session/bus/service.js";
import type { HostedCatalogStore } from "../../session/hosted/catalog.js";
import type { HostedCatalogReport, HostedFrame, HostedPullResponse } from "../../shared/hosted-wire.js";
import type { Db } from "../../store/database.js";
import {
  findAgentById,
  listAgentsByMachine,
  type AgentRecord,
} from "../../store/repositories/agent.js";
import {
  findAgentConversation,
  updateAgentBackendSessionId,
  type AgentConversation,
} from "../../store/repositories/agent-conversation.js";
import type { MachineRecord } from "../../store/repositories/machine.js";
import {
  findSessionConversation,
  listSessionConversations,
} from "../../store/repositories/session-conversation.js";
import {
  findSessionInjection,
  listPendingHostedInjections,
  settleSessionInjection,
} from "../../store/repositories/session-injection.js";
import { requireMachineAuth } from "../middleware/machine-auth.js";
import {
  hostedAbortSchema,
  hostedAckSchema,
  hostedCatalogReportSchema,
  hostedEventsSchema,
  hostedStatusSchema,
} from "./aw-node-host.schemas.js";
import { invalidSchema } from "./http.js";

export interface AwNodeHostRoutesOptions {
  db: Db;
  bus: SessionBus;
  catalog: HostedCatalogStore;
  now?: () => number;
}

/** 归属校验：Agent 属于本机且形态为 hosted；不归属返回 undefined */
async function hostedAgentOnMachine(
  db: Db,
  machineId: string,
  agentId: string,
): Promise<{ agent: AgentRecord; conversation: AgentConversation } | undefined> {
  const agent = await findAgentById(db, agentId);
  if (agent === undefined || agent.machineId !== machineId) {
    return undefined;
  }
  const conversation = await findAgentConversation(db, agentId);
  if (conversation === undefined || conversation.mode !== "hosted") {
    return undefined;
  }
  return { agent, conversation };
}

/** 会话级归属校验：Agent 为本机宿主形态、会话存在且属于该 Agent */
async function authorizeHostedSession(
  db: Db,
  machineId: string,
  agentId: string,
  streamKey: string,
): Promise<{ ok: false; status: 403 | 404; code: string; message: string } | undefined> {
  if ((await hostedAgentOnMachine(db, machineId, agentId)) === undefined) {
    return { ok: false, status: 403, code: "FORBIDDEN", message: "该 Agent 不属于这台机器的宿主形态" };
  }
  const binding = await findSessionConversation(db, streamKey);
  if (binding === undefined) {
    return { ok: false, status: 404, code: "NOT_FOUND", message: "会话不存在" };
  }
  if (binding.agentId !== agentId) {
    return { ok: false, status: 403, code: "FORBIDDEN", message: "该会话不属于这个 Agent" };
  }
  return undefined;
}

export function registerAwNodeHostRoutes(
  app: FastifyInstance,
  options: AwNodeHostRoutesOptions,
): void {
  const { db, bus, catalog } = options;
  const now = options.now ?? Date.now;

  /** 拉取本机的宿主 Agent 清单与待执行项（注入消息 / 待批回注） */
  app.post(
    "/api/aw-node/host/pull",
    { preHandler: [requireMachineAuth(db)] },
    async (request): Promise<HostedPullResponse> => {
      const machine = request.machine as MachineRecord;
      const agents = await listAgentsByMachine(db, machine.id);
      const hostedAgents: HostedPullResponse["agents"] = [];
      for (const agent of agents) {
        if (agent.status !== "active") {
          continue;
        }
        const conversation = await findAgentConversation(db, agent.id);
        if (conversation?.mode !== "hosted") {
          continue;
        }
        const sessions = await listSessionConversations(db, { agentId: agent.id });
        hostedAgents.push({
          agent_id: agent.id,
          project: agent.project,
          backend: conversation.backend,
          sessions: sessions.map((session) => ({
            stream_key: session.streamKey,
            backend_session_id: conversation.backendSessionId,
          })),
        });
      }
      const items = await listPendingHostedInjections(db, {
        agentIds: hostedAgents.map((agent) => agent.agent_id),
      });
      const catalogRequests = catalog.takePull(machine.id);
      await touchHeartbeat(db, machine.id, now());
      return {
        agents: hostedAgents,
        items: items.map((item) => ({
          id: item.id,
          agent_id: item.agentId,
          stream_key: item.streamKey,
          run_id: item.runId,
          reply_ctx: item.replyCtx,
          kind: item.kind,
          content: item.content,
          interrupt_id: item.interruptId,
          decision: item.decision,
        })),
        ...(catalogRequests.length === 0 ? {} : { catalog_requests: catalogRequests }),
      };
    },
  );

  /** 待执行项回执：sent / failed；重复回执幂等 */
  app.post(
    "/api/aw-node/host/ack",
    { preHandler: [requireMachineAuth(db)] },
    async (request, reply) => {
      const machine = request.machine as MachineRecord;
      const parsed = hostedAckSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return invalidSchema(reply, parsed.error);
      }
      const injection = await findSessionInjection(db, parsed.data.id);
      if (injection === undefined) {
        return reply.code(404).send({ error: { code: "NOT_FOUND", message: "注入记录不存在" } });
      }
      const owned = await hostedAgentOnMachine(db, machine.id, injection.agentId);
      if (owned === undefined) {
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

  /** 后端归一化帧上报：按 host:<run_id>:<seq> 幂等落 session_event */
  app.post(
    "/api/aw-node/host/events",
    { preHandler: [requireMachineAuth(db)] },
    async (request, reply) => {
      const machine = request.machine as MachineRecord;
      const parsed = hostedEventsSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return invalidSchema(reply, parsed.error);
      }
      const { agent_id: agentId, stream_key: streamKey } = parsed.data;
      const denied = await authorizeHostedSession(db, machine.id, agentId, streamKey);
      if (denied !== undefined) {
        return reply.code(denied.status).send({ error: { code: denied.code, message: denied.message } });
      }
      const frames: HostedFrame[] = parsed.data.frames.map((frame) => ({
        run_id: frame.run_id,
        reply_ctx: frame.reply_ctx,
        seq: frame.seq,
        event: frame.event,
        ...(frame.raw === undefined ? {} : { raw: frame.raw }),
      }));
      const result = await bus.ingestHosted({ agentId, streamKey, frames });
      await touchHeartbeat(db, machine.id, now());
      return { ok: true, ingested: result.ingested, ignored: result.ignored };
    },
  );

  /** 登记后端原生会话 id（供续接/接续展示）并保活 */
  app.post(
    "/api/aw-node/host/status",
    { preHandler: [requireMachineAuth(db)] },
    async (request, reply) => {
      const machine = request.machine as MachineRecord;
      const parsed = hostedStatusSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return invalidSchema(reply, parsed.error);
      }
      const {
        agent_id: agentId,
        stream_key: streamKey,
        backend_session_id: backendSessionId,
      } = parsed.data;
      const denied = await authorizeHostedSession(db, machine.id, agentId, streamKey);
      if (denied !== undefined) {
        return reply.code(denied.status).send({ error: { code: denied.code, message: denied.message } });
      }
      if (backendSessionId !== "") {
        await updateAgentBackendSessionId(db, agentId, backendSessionId);
      }
      await touchHeartbeat(db, machine.id, now());
      return { ok: true };
    },
  );

  /** 后端异常退出/注入失败且轮次无终态：宣判截断（不补 RUN_FINISHED） */
  app.post(
    "/api/aw-node/host/abort",
    { preHandler: [requireMachineAuth(db)] },
    async (request, reply) => {
      const machine = request.machine as MachineRecord;
      const parsed = hostedAbortSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return invalidSchema(reply, parsed.error);
      }
      const { agent_id: agentId, stream_key: streamKey, run_ids: runIds } = parsed.data;
      const denied = await authorizeHostedSession(db, machine.id, agentId, streamKey);
      if (denied !== undefined) {
        return reply.code(denied.status).send({ error: { code: denied.code, message: denied.message } });
      }
      for (const runId of runIds) {
        bus.markTruncated(streamKey, runId);
      }
      await touchHeartbeat(db, machine.id, now());
      return { ok: true };
    },
  );

  /** 原生会话目录回传：按 request_id 结算在途列举请求，结果按 Agent+后端记快照 */
  app.post(
    "/api/aw-node/host/catalog",
    { preHandler: [requireMachineAuth(db)] },
    async (request, reply) => {
      const machine = request.machine as MachineRecord;
      const parsed = hostedCatalogReportSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return invalidSchema(reply, parsed.error);
      }
      const report: HostedCatalogReport = parsed.data;
      const settled = catalog.settle(machine.id, report);
      if (!settled.ok) {
        return reply.code(settled.code === "FORBIDDEN" ? 403 : 422).send({
          error: { code: settled.code, message: settled.message },
        });
      }
      await touchHeartbeat(db, machine.id, now());
      return { ok: true };
    },
  );
}
