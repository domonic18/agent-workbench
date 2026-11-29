import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, type Db } from "../database.js";
import {
  findSessionConversation,
  listSessionConversations,
  touchSessionConversation,
  upsertSessionConversation,
} from "./session-conversation.js";

describe("session_conversation 仓储", () => {
  let db: Db;

  beforeEach(async () => {
    db = await openDatabase();
    await db.run(
      `INSERT INTO agent (id, machine_id, runtime, project, display_name, secret_hash, status, allowed_targets_json, created_at, updated_at, bootstrap_status)
       VALUES ('agt_a', NULL, 'claude_code', 'proj', '机器人A', 'hash', 'active', '[]', 0, 0, 'registered')`,
    );
  });

  afterEach(async () => {
    await db.close();
  });

  it("写入后可读回绑定", async () => {
    const record = await upsertSessionConversation(db, {
      streamKey: "console:oc_chat:ou_user",
      agentId: "agt_a",
      platform: "console",
      scope: "oc_chat",
      userId: "ou_user",
      chatId: "oc_chat",
      origin: "feishu",
      now: 10,
    });
    expect(record.agentId).toBe("agt_a");
    expect(record.chatId).toBe("oc_chat");
    expect(await findSessionConversation(db, "console:oc_chat:ou_user")).toEqual(record);
  });

  it("重复建只更新群与活跃时间,归属不被顶掉", async () => {
    await upsertSessionConversation(db, {
      streamKey: "console:oc_chat:ou_user",
      agentId: "agt_a",
      platform: "console",
      scope: "oc_chat",
      userId: "ou_user",
      chatId: "oc_chat",
      origin: "feishu",
      now: 10,
    });
    const again = await upsertSessionConversation(db, {
      streamKey: "console:oc_chat:ou_user",
      agentId: "agt_a",
      platform: "console",
      scope: "oc_chat",
      userId: "ou_user",
      chatId: "oc_other",
      origin: "feishu",
      now: 20,
    });
    expect(again.agentId).toBe("agt_a");
    expect(again.chatId).toBe("oc_other");
    expect(again.updatedAt).toBe(20);
    expect(again.createdAt).toBe(10);
  });

  it("按 Agent 过滤并按最近活跃排序", async () => {
    await upsertSessionConversation(db, {
      streamKey: "console:a:u1",
      agentId: "agt_a",
      platform: "console",
      scope: "a",
      userId: "u1",
      chatId: null,
      origin: "web",
      now: 10,
    });
    await upsertSessionConversation(db, {
      streamKey: "console:b:u2",
      agentId: "agt_a",
      platform: "console",
      scope: "b",
      userId: "u2",
      chatId: "oc_b",
      origin: "feishu",
      now: 30,
    });
    const rows = await listSessionConversations(db, { agentId: "agt_a" });
    expect(rows.map((row) => row.streamKey)).toEqual(["console:b:u2", "console:a:u1"]);
  });

  it("触达时间可单独更新", async () => {
    await upsertSessionConversation(db, {
      streamKey: "console:a:u1",
      agentId: "agt_a",
      platform: "console",
      scope: "a",
      userId: "u1",
      chatId: null,
      origin: "web",
      now: 10,
    });
    await touchSessionConversation(db, "console:a:u1", 99);
    const record = await findSessionConversation(db, "console:a:u1");
    expect(record?.updatedAt).toBe(99);
  });
});
