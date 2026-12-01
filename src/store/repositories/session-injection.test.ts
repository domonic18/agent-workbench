import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, type Db } from "../database.js";
import { upsertSessionConversation } from "./session-conversation.js";
import {
  createSessionInjection,
  listPendingSessionInjections,
  settleSessionInjection,
} from "./session-injection.js";

describe("session_injection 仓储", () => {
  let db: Db;

  beforeEach(async () => {
    db = await openDatabase();
    await db.run(
      `INSERT INTO agent (id, machine_id, runtime, project, display_name, secret_hash, status, allowed_targets_json, created_at, updated_at, bootstrap_status)
       VALUES ('ag-1', NULL, 'claude_code', 'invest', '镜像Agent', 'hash', 'active', '[]', 0, 0, 'registered')`,
    );
    await upsertSessionConversation(db, {
      streamKey: "feishu:oc_1:ou_1",
      agentId: "ag-1",
      platform: "feishu",
      scope: "oc_1",
      userId: "ou_1",
      chatId: "oc_1",
      origin: "feishu",
      now: 1,
    });
  });

  afterEach(async () => {
    await db.close();
  });

  async function create(runId: string, content: string, now = 1_000): Promise<number> {
    const created = await createSessionInjection(db, {
      streamKey: "feishu:oc_1:ou_1",
      agentId: "ag-1",
      runId,
      content,
      ccProject: "invest",
      ccSessionKey: "feishu:oc_1:ou_1",
      now,
    });
    return created.id;
  }

  it("建行默认 pending,按项目拉取按时间升序", async () => {
    const second = await create("run_2", "第二问", 2_000);
    const first = await create("run_1", "第一问", 1_000);
    const pending = await listPendingSessionInjections(db, { projects: ["invest"] });
    expect(pending.map((row) => row.id)).toEqual([first, second]);
    expect(pending[0]).toMatchObject({
      streamKey: "feishu:oc_1:ou_1",
      agentId: "ag-1",
      content: "第一问",
      status: "pending",
      sentAt: null,
    });
    // 别的项目拉不到
    expect(await listPendingSessionInjections(db, { projects: ["other"] })).toEqual([]);
    expect(await listPendingSessionInjections(db, { projects: [] })).toEqual([]);
  });

  it("回执置 sent/failed,重复回执幂等", async () => {
    const id = await create("run_1", "第一问");
    const sent = await settleSessionInjection(db, { id, ok: true, now: 5_000 });
    expect(sent).toMatchObject({ status: "sent", error: "", sentAt: 5_000 });
    // 已 sent 不再改:后到的失败回执不覆盖成功
    const replay = await settleSessionInjection(db, { id, ok: false, error: "webhook 超时", now: 6_000 });
    expect(replay).toMatchObject({ status: "sent", sentAt: 5_000 });
    // 已终态的不再出现在待拉取里
    expect(await listPendingSessionInjections(db, { projects: ["invest"] })).toEqual([]);

    const failedId = await create("run_2", "第二问");
    const failed = await settleSessionInjection(db, { id: failedId, ok: false, error: "webhook 拒收", now: 7_000 });
    expect(failed).toMatchObject({ status: "failed", error: "webhook 拒收", sentAt: 7_000 });
  });
});
