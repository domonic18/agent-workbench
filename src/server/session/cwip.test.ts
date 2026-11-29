import type { FastifyInstance } from "fastify";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { createIdentityService } from "../../domain/identity/service.js";
import { openDatabase, type Db } from "../../store/database.js";
import { buildApp } from "../app.js";

interface Fixture {
  db: Db;
  app: FastifyInstance;
  agentId: string;
  secret: string;
  project: string;
}

async function prepare(): Promise<Fixture> {
  const db = await openDatabase();
  const identity = createIdentityService({
    db,
    newAgentId: () => "agt_cwip",
    newSecret: () => "secret-cwip",
  });
  await identity.registerMachine({ id: "m1", hostname: "h", os: "linux", collectorVersion: "1" });
  const { agent, secret } = await identity.registerAgent({
    machineId: "m1",
    project: "cw-project",
    displayName: "托管接入方",
  });
  const app = buildApp({ db, logLevel: "silent" });
  await app.listen({ host: "127.0.0.1", port: 0 });
  return { db, app, agentId: agent.id, secret, project: "cw-project" };
}

async function upgradeStatus(url: string): Promise<number | undefined> {
  return new Promise((resolve) => {
    const socket = new WebSocket(url);
    socket.on("unexpected-response", (_request, response) => {
      resolve(response.statusCode);
      socket.close();
    });
    socket.on("error", (error) => {
      const matched = /Unexpected server response: (\d+)/.exec(error.message);
      resolve(matched === null ? undefined : Number(matched[1]));
    });
    socket.on("open", () => {
      resolve(101);
      socket.close();
    });
  });
}

describe("CWIP 网关接线", () => {
  let fixture: Fixture | undefined;

  afterEach(async () => {
    if (fixture !== undefined) {
      await fixture.app.close();
      await fixture.db.close();
      fixture = undefined;
    }
  });

  it("凭 Agent 密钥可升级并收到 register_ack", async () => {
    fixture = await prepare();
    const { port } = fixture.app.server.address() as AddressInfo;
    const url = `ws://127.0.0.1:${port}/bridge/cwip?token=${encodeURIComponent(
      `${fixture.agentId}.${fixture.secret}`,
    )}`;

    const ack = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.on("error", reject);
      socket.once("open", () => {
        socket.once("message", (data) => {
          resolve(JSON.parse(data.toString()) as Record<string, unknown>);
          socket.close();
        });
        socket.send(
          JSON.stringify({
            type: "register",
            platform: "cw-project",
            client: "cc-connect",
            project: fixture?.project,
            transport: "websocket",
            metadata: { protocol_version: 1 },
          }),
        );
      });
    });

    expect(ack.type).toBe("register_ack");
    expect(ack.ok).toBe(true);
  });

  it("错密钥不升级,回 401", async () => {
    fixture = await prepare();
    const { port } = fixture.app.server.address() as AddressInfo;
    const status = await upgradeStatus(
      `ws://127.0.0.1:${port}/bridge/cwip?token=${encodeURIComponent(
        `${fixture.agentId}.wrong-secret`,
      )}`,
    );
    expect(status).toBe(401);
  });

  it("非网关路径的升级请求不被接管", async () => {
    fixture = await prepare();
    const { port } = fixture.app.server.address() as AddressInfo;
    const status = await upgradeStatus(`ws://127.0.0.1:${port}/other?token=x`);
    expect(status).not.toBe(101);
  });
});
