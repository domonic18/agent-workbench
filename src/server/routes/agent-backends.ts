/**
 * 宿主后端可用性（arch/08 §9）：按机器汇总 aw-node 发现上报的可用后端。
 *
 * `?machineId=` 只看该机；缺省聚合全部机器。内置后端（claude / codex）恒列出，
 * 即使该机未上报可用（available=false），供控制台下拉提示。
 */
import type { FastifyInstance } from "fastify";
import { listMachineBackends } from "../../domain/bootstrap/discovery.js";
import { HOSTED_BACKENDS, type HostedBackend } from "../../shared/hosted-backends.js";
import type { Db } from "../../store/database.js";
import { findMachineById } from "../../store/repositories/machine.js";
import { requireSession } from "../middleware/session.js";

export interface AgentBackendsRoutesOptions {
  db: Db;
  now?: () => number;
}

export interface HostedBackendAvailability {
  id: HostedBackend;
  available: boolean;
  /** 探测到该后端的机器 id 列表 */
  machines: string[];
}

export function registerAgentBackendsRoutes(
  app: FastifyInstance,
  options: AgentBackendsRoutesOptions,
): void {
  const { db } = options;
  const now = options.now ?? Date.now;
  const session = requireSession(db, now);

  app.get("/api/agent-backends", { preHandler: session }, async (request, reply) => {
    const query = request.query as { machineId?: unknown };
    const machineId =
      typeof query.machineId === "string" ? query.machineId.trim() : "";
    if (machineId !== "") {
      const machine = await findMachineById(db, machineId);
      if (machine === undefined) {
        return reply
          .code(404)
          .send({ error: { code: "NOT_FOUND", message: `机器 ${machineId} 未登记` } });
      }
    }
    const views = await listMachineBackends(db);
    const scoped = machineId === "" ? views : views.filter((view) => view.machineId === machineId);
    const ids: HostedBackend[] = [...HOSTED_BACKENDS];
    const extras: HostedBackend[] = [];
    for (const view of scoped) {
      for (const backend of view.backends) {
        if (!ids.includes(backend) && !extras.includes(backend)) {
          extras.push(backend);
        }
      }
    }
    extras.sort();
    const items: HostedBackendAvailability[] = [...ids, ...extras].map((id) => {
      const machines = scoped
        .filter((view) => view.backends.includes(id))
        .map((view) => view.machineId)
        .sort();
      return { id, available: machines.length > 0, machines };
    });
    return { items };
  });
}
