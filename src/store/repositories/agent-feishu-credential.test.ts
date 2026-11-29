import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, type Db } from "../database.js";
import {
  agentFeishuAppIdKey,
  agentFeishuAppSecretKey,
  deleteAgentFeishuCredential,
  listAgentFeishuCredentialAgentIds,
  readAgentFeishuCredential,
  writeAgentFeishuCredential,
} from "./agent-feishu-credential.js";
import { readSystemConfigKeys } from "./system-config.js";

describe("托管 Agent 的飞书凭据仓储", () => {
  let db: Db;

  beforeEach(async () => {
    db = await openDatabase();
  });

  afterEach(async () => {
    await db.close();
  });

  it("键名带 Agent 维度", () => {
    expect(agentFeishuAppIdKey("agt_a")).toBe("feishu.agent.agt_a.app_id");
    expect(agentFeishuAppSecretKey("agt_a")).toBe("feishu.agent.agt_a.app_secret");
  });

  it("写入后能读回", async () => {
    await writeAgentFeishuCredential(db, {
      agentId: "agt_a",
      appId: "cli_a",
      appSecret: "secret-a",
      now: 1,
      updatedBy: "admin",
    });

    expect(await readAgentFeishuCredential(db, "agt_a")).toEqual({
      agentId: "agt_a",
      appId: "cli_a",
      appSecret: "secret-a",
    });
  });

  it("只配一半算没配", async () => {
    await db.run(
      `INSERT INTO system_config (key, value, updated_at, updated_by) VALUES (?, ?, 1, 'admin')`,
      agentFeishuAppIdKey("agt_a"),
      "cli_a",
    );
    expect(await readAgentFeishuCredential(db, "agt_a")).toBeUndefined();
  });

  it("删除后读不到", async () => {
    await writeAgentFeishuCredential(db, {
      agentId: "agt_a",
      appId: "cli_a",
      appSecret: "secret-a",
      now: 1,
      updatedBy: "admin",
    });
    await deleteAgentFeishuCredential(db, "agt_a");

    expect(await readAgentFeishuCredential(db, "agt_a")).toBeUndefined();
    const rows = await readSystemConfigKeys(db, [
      agentFeishuAppIdKey("agt_a"),
      agentFeishuAppSecretKey("agt_a"),
    ]);
    expect(rows).toEqual({});
  });

  it("列出配过凭据的 Agent", async () => {
    await writeAgentFeishuCredential(db, {
      agentId: "agt_a",
      appId: "cli_a",
      appSecret: "secret-a",
      now: 1,
      updatedBy: "admin",
    });
    await writeAgentFeishuCredential(db, {
      agentId: "agt_b",
      appId: "cli_b",
      appSecret: "secret-b",
      now: 1,
      updatedBy: "admin",
    });

    expect((await listAgentFeishuCredentialAgentIds(db)).sort()).toEqual(["agt_a", "agt_b"]);
  });
});
