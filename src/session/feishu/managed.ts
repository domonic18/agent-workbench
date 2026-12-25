/**
 * 托管 Agent 的飞书入口（arch/08 §5.1）——同时服务托管（managed）与宿主（hosted）两种形态。
 *
 * 托管形态下 cc-connect 的 `platforms` 从 `feishu` 换成 `cloud_web`，Agent 的飞书
 * 应用就没人连了——控制台接管：一条长连接一个 Agent，飞书消息走会话输入的**同一
 * 判定链**，待批卡片按钮回调走 `submitDecision`。
 *
 * 宿主机形态同理：Agent 由本机 aw-node 起后端 CLI 进程，飞书入口仍由控制台接管，
 * 判定链按 `agent_conversation.mode` 分流注入落点（`managed` → CWIP 网关，
 * `hosted` → `session_injection`）。
 *
 * 本模块只依赖窄接口（连接器），飞书 SDK 在 `src/adapters/feishu/`；判定链在
 * `src/session/input/`，不在这里重写。
 */
import { FEISHU_EVENT_WINDOW } from "../../shared/constants.js";
import type { Db } from "../../store/database.js";
import { claimFeishuEvent } from "../../store/repositories/feishu-event.js";
import {
  findSessionConversation,
  upsertSessionConversation,
} from "../../store/repositories/session-conversation.js";
import {
  listAgentConversations,
  type AgentConversation,
} from "../../store/repositories/agent-conversation.js";
import { readAgentFeishuCredential } from "../../store/repositories/agent-feishu-credential.js";
import type { SessionDecision } from "../../shared/constants.js";
import type { SessionInputService } from "../input/contracts.js";
import { platformSegment } from "../keys/keys.js";

/** 飞书侧来的一条消息（连接器已剥掉 @ 占位符） */
export interface ManagedFeishuMessage {
  eventId: string;
  createTime: number;
  chatId: string;
  /** group = 群聊；p2p = 私聊 */
  chatType: string;
  /** 发送者 open_id */
  userId: string;
  text: string;
}

/** 待批卡片的按钮回调 */
export interface ManagedFeishuCardAction {
  eventId: string;
  createTime: number;
  /** 点击者 open_id */
  userId: string;
  streamKey: string;
  interruptId: string;
  decision: SessionDecision;
}

/**
 * 卡片回调的同步响应：飞书要一个 toast 回执，
 * 不回的话按钮会一直停在加载态（与控制台自己那条长连接同口径）。
 */
export interface ManagedFeishuCardActionResponse {
  toast: { type: "success" | "info" | "error"; content: string };
}

export interface ManagedFeishuConnection {
  close(): void;
}

export interface ManagedFeishuConnector {
  connect(input: {
    agentId: string;
    appId: string;
    appSecret: string;
    onMessage(message: ManagedFeishuMessage): Promise<void>;
    onCardAction(
      action: ManagedFeishuCardAction,
    ): Promise<ManagedFeishuCardActionResponse | undefined>;
  }): ManagedFeishuConnection;
}

export interface ManagedFeishuLogger {
  info(payload: unknown, message?: string): void;
  warn(payload: unknown, message?: string): void;
  error(payload: unknown, message?: string): void;
}

export interface ManagedFeishuHub {
  /** 按「已托管且有凭据」的集合对齐连接；凭据或托管开关变了就再调一次 */
  sync(): Promise<void>;
  stop(): void;
}

export interface ManagedFeishuHubOptions {
  db: Db;
  input: SessionInputService;
  connector: ManagedFeishuConnector;
  now?: () => number;
  log?: ManagedFeishuLogger;
}

interface LiveConnection {
  appId: string;
  connection: ManagedFeishuConnection;
}

/** 群聊 scope 用 chat_id，私聊用 user_id（arch/08 §4.1） */
function scopeOf(message: { chatType: string; chatId: string; userId: string }): string {
  return GROUP_CHAT_TYPES.has(message.chatType.toLowerCase()) ? message.chatId : message.userId;
}

/** 群聊类型口径与上游 cloud_web 的 `isGroupChat` 一致 */
const GROUP_CHAT_TYPES = new Set(["group", "channel", "room"]);

export function createManagedFeishuHub(options: ManagedFeishuHubOptions): ManagedFeishuHub {
  const { db, input, connector } = options;
  const now = options.now ?? Date.now;
  const log = options.log ?? { info: () => undefined, warn: () => undefined, error: () => undefined };
  const connections = new Map<string, LiveConnection>();

  /** 事件去重：与控制台自己的飞书入口共用同一张 `feishu_event` 表 */
  async function claim(eventId: string, eventType: string): Promise<boolean> {
    try {
      return await claimFeishuEvent(db, eventId, eventType);
    } catch (error) {
      log.warn({ error, eventId }, "飞书事件认领失败,跳过");
      return false;
    }
  }

  function inWindow(createTime: number, at: number): boolean {
    if (!Number.isFinite(createTime)) {
      return false;
    }
    return (
      createTime - at <= FEISHU_EVENT_WINDOW.maxFutureSkewMs &&
      at - createTime <= FEISHU_EVENT_WINDOW.maxAgeMs
    );
  }

  /** 该 Agent 的平台实例名:会话键第一段必须与它一致（arch/08 §4.1） */
  function platformNameOf(conversation: AgentConversation): string {
    return platformSegment(conversation.ccPlatformName);
  }

  async function handleMessage(
    agentId: string,
    conversation: AgentConversation,
    message: ManagedFeishuMessage,
  ): Promise<void> {
    const at = now();
    if (!inWindow(message.createTime, at)) {
      log.warn({ agentId, eventId: message.eventId }, "飞书消息超时间窗,丢弃");
      return;
    }
    if (!(await claim(message.eventId, "im.message.receive_v1"))) {
      log.info({ agentId, eventId: message.eventId }, "重复飞书消息,跳过");
      return;
    }
    const platform = platformNameOf(conversation);
    const scope = scopeOf(message);
    const streamKey = `${platform}:${scope}:${message.userId}`;
    // 绑定落库:控制台是这条会话的归属方（扇出要目标群，输入要注入对象）
    await upsertSessionConversation(db, {
      streamKey,
      agentId,
      platform,
      scope,
      userId: message.userId,
      chatId: message.chatId,
      origin: "feishu",
      now: at,
    });
    const result = await input.submitMessage({
      streamKey,
      content: message.text,
      origin: "feishu",
      actor: message.userId,
    });
    if (!result.ok) {
      log.warn(
        { agentId, streamKey, code: result.code },
        "飞书输入未过判定链",
      );
      return;
    }
    log.info({ agentId, streamKey, runId: result.runId }, "飞书输入已注入上游");
  }

  async function handleCardAction(
    agentId: string,
    action: ManagedFeishuCardAction,
  ): Promise<ManagedFeishuCardActionResponse> {
    const at = now();
    if (!inWindow(action.createTime, at)) {
      log.warn({ agentId, eventId: action.eventId }, "卡片回调超时间窗,丢弃");
      return { toast: { type: "error", content: "操作已过期,请重新发起" } };
    }
    if (!(await claim(action.eventId, "card.action.trigger"))) {
      log.info({ agentId, eventId: action.eventId }, "重复卡片回调,跳过");
      return { toast: { type: "info", content: "该待批已处理" } };
    }
    // 卡片里的流键是控制台自己发的,但仍要核归属:一个 bot 的卡片不该动别人的会话
    const binding = await findSessionConversation(db, action.streamKey);
    if (binding === undefined || binding.agentId !== agentId) {
      log.warn({ agentId, streamKey: action.streamKey }, "卡片回调的会话不归该 Agent,拒绝");
      return { toast: { type: "error", content: "该待批不属于当前会话" } };
    }
    const result = await input.submitDecision({
      streamKey: action.streamKey,
      interruptId: action.interruptId,
      decision: action.decision,
      origin: "feishu",
      actor: action.userId,
    });
    if (!result.ok) {
      log.warn({ agentId, code: result.code }, "待批处置未过判定链");
      return { toast: { type: "error", content: result.error } };
    }
    if (result.alreadyHandled === true) {
      return { toast: { type: "info", content: "该待批已处理" } };
    }
    log.info({ agentId, streamKey: action.streamKey }, "飞书侧待批已处置");
    return { toast: { type: "success", content: "已处置" } };
  }

  async function sync(): Promise<void> {
    const conversations = await listAgentConversations(db);
    // 托管与宿主两种形态都由控制台接管飞书入口（凭据与回调规则一致）
    const managed = conversations.filter(
      (item) => item.mode === "managed" || item.mode === "hosted",
    );
    const wanted = new Set(managed.map((item) => item.agentId));

    // 不再托管的：断连接
    for (const [agentId, live] of [...connections]) {
      if (!wanted.has(agentId)) {
        live.connection.close();
        connections.delete(agentId);
        log.info({ agentId }, "已退出托管,断开该 Agent 的飞书长连接");
      }
    }

    for (const conversation of managed) {
      const agentId = conversation.agentId;
      const credential = await readAgentFeishuCredential(db, agentId);
      if (credential === undefined) {
        if (connections.has(agentId)) {
          connections.get(agentId)!.connection.close();
          connections.delete(agentId);
        }
        log.warn({ agentId }, "该 Agent 已托管但没有飞书应用凭据,长连接未建立");
        continue;
      }
      const existing = connections.get(agentId);
      if (existing !== undefined) {
        if (existing.appId === credential.appId) {
          continue;
        }
        // 凭据轮换：旧连接的凭据已作废,重连
        existing.connection.close();
        connections.delete(agentId);
      }
      const connection = connector.connect({
        agentId,
        appId: credential.appId,
        appSecret: credential.appSecret,
        onMessage: (message) => handleMessage(agentId, conversation, message),
        onCardAction: (action) => handleCardAction(agentId, action),
      });
      connections.set(agentId, { appId: credential.appId, connection });
      log.info({ agentId, appId: credential.appId }, "托管 Agent 的飞书长连接已建立");
    }
  }

  return {
    async sync() {
      try {
        await sync();
      } catch (error) {
        log.error({ error }, "托管飞书连接同步失败");
      }
    },
    stop() {
      for (const live of connections.values()) {
        live.connection.close();
      }
      connections.clear();
    },
  };
}
