import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, type Db } from "../database.js";
import {
  findAgentConversation,
  listAgentConversations,
  updateAgentBackendSessionId,
  upsertAgentConversation,
} from "./agent-conversation.js";

describe("agent_conversation 仓储", () => {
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

  it("未登记时查不到", async () => {
    expect(await findAgentConversation(db, "agt_a")).toBeUndefined();
  });

  it("写入后可读回,形态与 cc-connect 绑定一并落库", async () => {
    const record = await upsertAgentConversation(db, {
      agentId: "agt_a",
      mode: "managed",
      ccProject: "proj",
      ccPlatformName: "console",
      enabledAt: 100,
    });
    expect(record).toEqual({
      agentId: "agt_a",
      mode: "managed",
      ccProject: "proj",
      ccPlatformName: "console",
      mirrorEnabled: false,
      backend: "claude",
      backendSessionId: "",
      enabledAt: 100,
    });
    expect(await findAgentConversation(db, "agt_a")).toEqual(record);
  });

  it("镜像形态开关可开可关", async () => {
    const on = await upsertAgentConversation(db, {
      agentId: "agt_a",
      mode: "classic",
      ccProject: "proj",
      ccPlatformName: "console",
      mirrorEnabled: true,
      enabledAt: 100,
    });
    expect(on.mirrorEnabled).toBe(true);
    const off = await upsertAgentConversation(db, {
      agentId: "agt_a",
      mode: "classic",
      ccProject: "proj",
      ccPlatformName: "console",
      mirrorEnabled: false,
      enabledAt: 200,
    });
    expect(off.mirrorEnabled).toBe(false);
  });

  it("切回经典形态保留首次开启时间", async () => {
    await upsertAgentConversation(db, {
      agentId: "agt_a",
      mode: "managed",
      ccProject: "proj",
      ccPlatformName: "console",
      enabledAt: 100,
    });
    const back = await upsertAgentConversation(db, {
      agentId: "agt_a",
      mode: "classic",
      ccProject: "proj",
      ccPlatformName: "console",
      enabledAt: 500,
    });
    expect(back.mode).toBe("classic");
    expect(back.enabledAt).toBe(100);
  });

  it("宿主形态：登记 backend 与原生会话 id，回填只动 hosted", async () => {
    const hosted = await upsertAgentConversation(db, {
      agentId: "agt_a",
      mode: "hosted",
      ccProject: "proj",
      ccPlatformName: "console",
      backend: "claude",
      enabledAt: 100,
    });
    expect(hosted).toMatchObject({ mode: "hosted", backend: "claude", backendSessionId: "" });

    await updateAgentBackendSessionId(db, "agt_a", "sess-native");
    expect(await findAgentConversation(db, "agt_a")).toMatchObject({
      backendSessionId: "sess-native",
    });

    const again = await upsertAgentConversation(db, {
      agentId: "agt_a",
      mode: "hosted",
      ccProject: "proj",
      ccPlatformName: "console",
      enabledAt: 200,
    });
    expect(again).toMatchObject({ backend: "claude", backendSessionId: "sess-native" });

    await upsertAgentConversation(db, {
      agentId: "agt_a",
      mode: "managed",
      ccProject: "proj",
      ccPlatformName: "console",
      enabledAt: 300,
    });
    await updateAgentBackendSessionId(db, "agt_a", "sess-should-not-apply");
    expect(await findAgentConversation(db, "agt_a")).toMatchObject({
      mode: "managed",
      backendSessionId: "sess-native",
    });
  });

  it("按 Agent 列出", async () => {
    await upsertAgentConversation(db, {
      agentId: "agt_a",
      mode: "managed",
      ccProject: "proj",
      ccPlatformName: "console",
      enabledAt: 1,
    });
    expect((await listAgentConversations(db)).map((row) => row.agentId)).toEqual(["agt_a"]);
  });

  it("Agent 不存在时写不进去(外键约束)", async () => {
    await expect(
      upsertAgentConversation(db, {
        agentId: "agt_missing",
        mode: "managed",
        ccProject: "proj",
        ccPlatformName: "console",
        enabledAt: 1,
      }),
    ).rejects.toThrow();
  });
});
