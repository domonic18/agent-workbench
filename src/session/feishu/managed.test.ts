/**
 * 托管 Agent 的飞书入口（arch/08 §5.1）。
 *
 * 覆盖三件事：长连接按「已托管 + 有凭据」对齐；飞书消息走**同一条判定链**；
 * 待批卡片回调核归属后才处置。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, type Db } from "../../store/database.js";
import { upsertAgentConversation } from "../../store/repositories/agent-conversation.js";
import { writeAgentFeishuCredential } from "../../store/repositories/agent-feishu-credential.js";
import type {
  ManagedFeishuCardAction,
  ManagedFeishuCardActionResponse,
  ManagedFeishuConnection,
  ManagedFeishuConnector,
  ManagedFeishuMessage,
} from "./managed.js";
import { createManagedFeishuHub } from "./managed.js";

const AGENT_ID = "agt_a";
const PLATFORM = "console";

interface ConnectCall {
  agentId: string;
  appId: string;
  appSecret: string;
  onMessage(message: ManagedFeishuMessage): Promise<void>;
  onCardAction(action: ManagedFeishuCardAction): Promise<ManagedFeishuCardActionResponse | undefined>;
}

interface FakeConnector extends ManagedFeishuConnector {
  calls: ConnectCall[];
  closed: string[];
}

function fakeConnector(): FakeConnector {
  const calls: ConnectCall[] = [];
  const closed: string[] = [];
  return {
    calls,
    closed,
    connect(input) {
      const call: ConnectCall = {
        agentId: input.agentId,
        appId: input.appId,
        appSecret: input.appSecret,
        onMessage: input.onMessage,
        onCardAction: input.onCardAction,
      };
      calls.push(call);
      const connection: ManagedFeishuConnection = {
        close() {
          closed.push(input.agentId);
        },
      };
      return connection;
    },
  };
}

interface Submitted {
  streamKey: string;
  content: string;
  origin: string;
  actor?: string | undefined;
}

interface Decided {
  streamKey: string;
  interruptId: string;
  decision: string;
}

function fakeInput() {
  const submitted: Submitted[] = [];
  const decided: Decided[] = [];
  return {
    submitted,
    decided,
    service: {
      async createWebSession() {
        throw new Error("不该被调用");
      },
      agentConnected() {
        return Promise.resolve(true);
      },
      async submitMessage(input: {
        streamKey: string;
        content: string;
        origin: string;
        actor?: string | undefined;
      }) {
        submitted.push(input);
        return { ok: true as const, runId: "run_1", replyCtx: "ctx_1", streamKey: input.streamKey };
      },
      async submitDecision(input: {
        streamKey: string;
        interruptId: string;
        decision: string;
        origin: string;
        actor?: string | undefined;
      }) {
        decided.push(input);
        return { ok: true as const, runId: "run_2", replyCtx: "ctx_2", streamKey: input.streamKey };
      },
    },
  };
}

async function seedAgent(db: Db): Promise<void> {
  await db.run(
    `INSERT INTO agent (id, machine_id, runtime, project, display_name, secret_hash, status, allowed_targets_json, created_at, updated_at, bootstrap_status)
     VALUES (?, NULL, 'claude_code', 'proj', '机器人A', 'hash', 'active', '[]', 0, 0, 'registered')`,
    AGENT_ID,
  );
}

async function setManaged(db: Db, mode: "classic" | "managed" | "hosted"): Promise<void> {
  await upsertAgentConversation(db, {
    agentId: AGENT_ID,
    mode,
    ccProject: "proj",
    ccPlatformName: PLATFORM,
    ...(mode === "hosted" ? { backend: "claude" } : {}),
    enabledAt: 1,
  });
}

async function setCredential(db: Db, appId: string, appSecret: string): Promise<void> {
  await writeAgentFeishuCredential(db, {
    agentId: AGENT_ID,
    appId,
    appSecret,
    now: 1,
    updatedBy: "admin",
  });
}

describe("托管 Agent 的飞书入口", () => {
  let db: Db;

  beforeEach(async () => {
    db = await openDatabase();
    await seedAgent(db);
  });

  afterEach(async () => {
    await db.close();
  });

  it("已托管且有凭据才建长连接", async () => {
    const connector = fakeConnector();
    const hub = createManagedFeishuHub({ db, input: fakeInput().service, connector });

    await setManaged(db, "managed");
    await hub.sync();
    expect(connector.calls).toHaveLength(0);

    await setCredential(db, "cli_a", "secret-a");
    await hub.sync();
    expect(connector.calls.map((call) => call.agentId)).toEqual([AGENT_ID]);
    expect(connector.calls[0]?.appId).toBe("cli_a");
  });

  it("退出托管后断开长连接", async () => {
    const connector = fakeConnector();
    const hub = createManagedFeishuHub({ db, input: fakeInput().service, connector });
    await setManaged(db, "managed");
    await setCredential(db, "cli_a", "secret-a");
    await hub.sync();

    await setManaged(db, "classic");
    await hub.sync();

    expect(connector.closed).toEqual([AGENT_ID]);
  });

  it("凭据轮换后重连", async () => {
    const connector = fakeConnector();
    const hub = createManagedFeishuHub({ db, input: fakeInput().service, connector });
    await setManaged(db, "managed");
    await setCredential(db, "cli_a", "secret-a");
    await hub.sync();

    await setCredential(db, "cli_b", "secret-b");
    await hub.sync();

    expect(connector.calls.map((call) => call.appId)).toEqual(["cli_a", "cli_b"]);
    expect(connector.closed).toEqual([AGENT_ID]);
  });

  it("宿主形态同样接管飞书入口", async () => {
    const connector = fakeConnector();
    const input = fakeInput();
    const hub = createManagedFeishuHub({ db, input: input.service, connector });
    await setManaged(db, "hosted");
    await setCredential(db, "cli_a", "secret-a");
    await hub.sync();
    expect(connector.calls.map((call) => call.agentId)).toEqual([AGENT_ID]);

    await connector.calls[0]?.onMessage({
      eventId: "ev_hosted",
      createTime: Date.now(),
      chatId: "oc_1",
      chatType: "group",
      userId: "ou_1",
      text: "宿主在吗",
    });
    expect(input.submitted).toEqual([
      {
        streamKey: `${PLATFORM}:oc_1:ou_1`,
        content: "宿主在吗",
        origin: "feishu",
        actor: "ou_1",
      },
    ]);

    await setManaged(db, "classic");
    await hub.sync();
    expect(connector.closed).toEqual([AGENT_ID]);
  });

  it("飞书消息走判定链:流键第一段是平台实例名", async () => {
    const connector = fakeConnector();
    const input = fakeInput();
    const hub = createManagedFeishuHub({ db, input: input.service, connector });
    await setManaged(db, "managed");
    await setCredential(db, "cli_a", "secret-a");
    await hub.sync();

    await connector.calls[0]?.onMessage({
      eventId: "ev_1",
      createTime: Date.now(),
      chatId: "oc_1",
      chatType: "group",
      userId: "ou_1",
      text: "在吗",
    });

    expect(input.submitted).toEqual([
      {
        streamKey: `${PLATFORM}:oc_1:ou_1`,
        content: "在吗",
        origin: "feishu",
        actor: "ou_1",
      },
    ]);
  });

  it("同一条飞书事件重复投递只处理一次", async () => {
    const connector = fakeConnector();
    const input = fakeInput();
    const hub = createManagedFeishuHub({ db, input: input.service, connector });
    await setManaged(db, "managed");
    await setCredential(db, "cli_a", "secret-a");
    await hub.sync();

    const message: ManagedFeishuMessage = {
      eventId: "ev_dup",
      createTime: Date.now(),
      chatId: "oc_1",
      chatType: "group",
      userId: "ou_1",
      text: "在吗",
    };
    await connector.calls[0]?.onMessage(message);
    await connector.calls[0]?.onMessage(message);

    expect(input.submitted).toHaveLength(1);
  });

  it("待批回调核归属:不是该 Agent 的会话不处置", async () => {
    const connector = fakeConnector();
    const input = fakeInput();
    const hub = createManagedFeishuHub({ db, input: input.service, connector });
    await setManaged(db, "managed");
    await setCredential(db, "cli_a", "secret-a");
    await hub.sync();

    // 先有一条会话绑定,卡片回调才有归属可核
    await connector.calls[0]?.onMessage({
      eventId: "ev_1",
      createTime: Date.now(),
      chatId: "oc_1",
      chatType: "group",
      userId: "ou_1",
      text: "在吗",
    });

    const rejected = await connector.calls[0]?.onCardAction({
      eventId: "ev_2",
      createTime: Date.now(),
      userId: "ou_1",
      streamKey: `${PLATFORM}:oc_other:ou_1`,
      interruptId: "int_1",
      decision: "allow",
    });
    expect(input.decided).toHaveLength(0);
    expect(rejected?.toast.type).toBe("error");

    const accepted = await connector.calls[0]?.onCardAction({
      eventId: "ev_3",
      createTime: Date.now(),
      userId: "ou_1",
      streamKey: `${PLATFORM}:oc_1:ou_1`,
      interruptId: "int_1",
      decision: "allow",
    });
    expect(input.decided).toEqual([
      {
        streamKey: `${PLATFORM}:oc_1:ou_1`,
        interruptId: "int_1",
        decision: "allow",
        origin: "feishu",
        actor: "ou_1",
      },
    ]);
    // 飞书要一个回执,不然按钮停在加载态
    expect(accepted?.toast.type).toBe("success");
  });
});
