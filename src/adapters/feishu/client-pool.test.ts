import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, type Db } from "../../store/database.js";
import { writeAgentFeishuCredential } from "../../store/repositories/agent-feishu-credential.js";
import { createFeishuClientPool } from "./client-pool.js";

async function setCredential(db: Db, agentId: string, appId: string, appSecret: string) {
  await writeAgentFeishuCredential(db, {
    agentId,
    appId,
    appSecret,
    now: 1,
    updatedBy: "admin",
  });
}

describe("飞书投递身份池", () => {
  let db: Db;

  beforeEach(async () => {
    db = await openDatabase();
  });

  afterEach(async () => {
    await db.close();
  });

  it("不带 Agent 是控制台自己的身份", async () => {
    const pool = createFeishuClientPool({
      db,
      consoleApp: { appId: "cli_console", appSecret: "secret-console" },
    });

    expect(await pool.resolve(undefined)).toBeDefined();
  });

  it("控制台没配凭据时,控制台身份不存在", async () => {
    const pool = createFeishuClientPool({ db, consoleApp: undefined });

    expect(await pool.resolve(undefined)).toBeUndefined();
  });

  it("带 Agent 是该 Agent 自己的身份", async () => {
    await setCredential(db, "agt_a", "cli_a", "secret-a");
    const pool = createFeishuClientPool({ db, consoleApp: undefined });

    expect(await pool.resolve("agt_a")).toBeDefined();
    expect(await pool.resolve("agt_b")).toBeUndefined();
  });

  it("凭据轮换后重建客户端", async () => {
    await setCredential(db, "agt_a", "cli_a", "secret-a");
    const pool = createFeishuClientPool({ db, consoleApp: undefined });
    const first = await pool.resolve("agt_a");

    await setCredential(db, "agt_a", "cli_a", "secret-b");
    const second = await pool.resolve("agt_a");

    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
  });

  it("一个可用身份都没有时 any() 为假", async () => {
    const pool = createFeishuClientPool({ db, consoleApp: undefined });
    expect(await pool.any()).toBe(false);

    await setCredential(db, "agt_a", "cli_a", "secret-a");
    expect(await pool.any()).toBe(true);
  });
});
