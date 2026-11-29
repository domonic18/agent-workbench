/**
 * 托管 Agent 的飞书长连接（arch/08 §5.1）。
 *
 * 每个托管 Agent 一条 WS 长连接：飞书消息进来 → 剥 @ 占位符 → 交会话层；
 * 待批卡片的按钮回调 → 交会话层处置。飞书 SDK 只出现在这一层。
 *
 * 与控制台自己那条长连接（`client.ts`）的差别：那条收的是「对控制台下指令」，
 * 这条收的是「对某个 Agent 的 bot 下指令」，落到该 Agent 的会话上。
 */
import * as Lark from "@larksuiteoapi/node-sdk";
import type {
  ManagedFeishuConnector,
  ManagedFeishuLogger,
} from "../../session/feishu/managed.js";
import type { PermissionDecision } from "../../session/input/service.js";

interface RawMention {
  key?: string;
  id?: { open_id?: string };
  name?: string;
}

interface RawMessageEvent {
  event_id?: string;
  create_time?: string;
  sender?: { sender_id?: { open_id?: string }; sender_type?: string };
  message?: {
    message_id?: string;
    chat_id?: string;
    chat_type?: string;
    message_type?: string;
    content?: string;
    mentions?: RawMention[];
  };
}

interface RawCardActionEvent {
  event_id?: string;
  create_time?: string;
  operator?: { open_id?: string };
  action?: { value?: { streamKey?: unknown; interruptId?: unknown; decision?: unknown } };
}

/** @_all 占位符：群里的「@所有人」 */
const AT_ALL = "@_all";
const MENTION_PLACEHOLDER = /@_user_\d+/g;

function parseTimestamp(value: string | undefined): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function extractText(content: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) {
    return undefined;
  }
  const text = (parsed as { text?: unknown }).text;
  return typeof text === "string" ? text : undefined;
}

/**
 * 剥掉 @ 占位符：提到 bot 的那个删掉，提到别人的还原成 `@名字`。
 * 上游 cc-connect 的飞书平台同一套口径（`stripMentions`）。
 */
export function stripMentions(
  text: string,
  mentions: readonly RawMention[],
  botOpenId: string | undefined,
): string {
  let result = text;
  for (const mention of mentions) {
    const key = mention.key;
    if (key === undefined || key === "") {
      continue;
    }
    const isBot = botOpenId !== undefined && mention.id?.open_id === botOpenId;
    if (isBot) {
      result = result.replaceAll(key, "");
    } else if (mention.name !== undefined && mention.name !== "") {
      result = result.replaceAll(key, `@${mention.name}`);
    } else {
      result = result.replaceAll(key, "");
    }
  }
  return result.replace(MENTION_PLACEHOLDER, " ").replace(/\s+/g, " ").trim();
}

/**
 * 群聊要显式 @ 才处理（arch/08 §6）：飞书本身按 @ 投递，这里再核一遍——
 * 只 @ 别人的消息不是给这个 bot 的。bot 身份取不到时按「不拦」处理，
 * 飞书的投递规则已经是硬约束。
 */
export function shouldTrigger(
  chatType: string,
  text: string,
  mentions: readonly RawMention[],
  botOpenId: string | undefined,
): boolean {
  if (chatType !== "group") {
    return true;
  }
  if (text.includes(AT_ALL)) {
    return true;
  }
  if (botOpenId === undefined) {
    return true;
  }
  return mentions.some((mention) => mention.id?.open_id === botOpenId);
}

function toPermissionDecision(value: unknown): PermissionDecision | undefined {
  if (value === "allow" || value === "deny" || value === "allow_all" || value === "cancel") {
    return value;
  }
  return undefined;
}

/** 取 bot 自己的 open_id：群聊 @ 判定与占位符剥离都要它 */
async function fetchBotOpenId(client: Lark.Client): Promise<string | undefined> {
  try {
    const result = await client.request<{ bot?: { open_id?: string } }>({
      url: "/open-apis/bot/v3/info",
      method: "GET",
    });
    return result.bot?.open_id;
  } catch {
    return undefined;
  }
}

export function createManagedFeishuConnector(options: {
  log: ManagedFeishuLogger;
}): ManagedFeishuConnector {
  const { log } = options;
  return {
    connect(input) {
      const client = new Lark.Client({ appId: input.appId, appSecret: input.appSecret });
      const dispatcher = new Lark.EventDispatcher({ loggerLevel: Lark.LoggerLevel.warn });
      let botOpenId: string | undefined;

      dispatcher.register({
        "im.message.receive_v1": async (data: unknown) => {
          try {
            const raw = data as RawMessageEvent;
            const message = raw.message;
            if (message === undefined || message.chat_id === undefined) {
              log.warn({ agentId: input.agentId }, "飞书消息缺必要字段,丢弃");
              return;
            }
            // 机器人发的消息不触发:Agent 之间在飞书里的往来不进会话
            if (raw.sender?.sender_type === "app") {
              log.info({ agentId: input.agentId }, "忽略机器人发送的消息");
              return;
            }
            if (message.message_type !== "text") {
              log.info(
                { agentId: input.agentId, messageType: message.message_type },
                "非文本消息不进会话",
              );
              return;
            }
            const rawText = extractText(message.content ?? "");
            if (rawText === undefined) {
              log.info({ agentId: input.agentId }, "消息正文取不出,丢弃");
              return;
            }
            const mentions = message.mentions ?? [];
            if (!shouldTrigger(message.chat_type ?? "", rawText, mentions, botOpenId)) {
              log.info({ agentId: input.agentId }, "群消息未 @ 本 bot,忽略");
              return;
            }
            const text = stripMentions(rawText, mentions, botOpenId);
            if (text === "") {
              return;
            }
            const openId = raw.sender?.sender_id?.open_id;
            if (openId === undefined) {
              log.warn({ agentId: input.agentId }, "消息缺发送者 open_id,丢弃");
              return;
            }
            await input.onMessage({
              eventId: raw.event_id ?? `msg:${message.message_id ?? ""}`,
              createTime: parseTimestamp(raw.create_time),
              chatId: message.chat_id,
              chatType: message.chat_type ?? "p2p",
              userId: openId,
              text,
            });
          } catch (error) {
            log.error({ error, agentId: input.agentId }, "托管飞书消息处理失败");
          }
        },
        "card.action.trigger": async (data: unknown) => {
          try {
            const raw = data as RawCardActionEvent;
            const value = raw.action?.value;
            const streamKey = typeof value?.streamKey === "string" ? value.streamKey : undefined;
            const interruptId =
              typeof value?.interruptId === "string" ? value.interruptId : undefined;
            const decision = toPermissionDecision(value?.decision);
            if (streamKey === undefined || interruptId === undefined || decision === undefined) {
              log.warn({ agentId: input.agentId }, "待批卡片回调载荷不合法,忽略");
              return { toast: { type: "error", content: "卡片数据不合法" } };
            }
            const openId = raw.operator?.open_id;
            if (openId === undefined) {
              log.warn({ agentId: input.agentId }, "卡片回调缺操作者 open_id,忽略");
              return { toast: { type: "error", content: "卡片数据不合法" } };
            }
            return await input.onCardAction({
              eventId: raw.event_id ?? `card:${interruptId}`,
              createTime: parseTimestamp(raw.create_time),
              userId: openId,
              streamKey,
              interruptId,
              decision,
            });
          } catch (error) {
            log.error({ error, agentId: input.agentId }, "托管待批回调处理失败");
            return { toast: { type: "error", content: "处理失败,请稍后重试" } };
          }
        },
      });

      const wsClient = new Lark.WSClient({
        appId: input.appId,
        appSecret: input.appSecret,
        loggerLevel: Lark.LoggerLevel.warn,
        autoReconnect: true,
        source: "agent-workbench",
      });

      const started = wsClient.start({ eventDispatcher: dispatcher });
      void started
        .then(async () => {
          botOpenId = await fetchBotOpenId(client);
          if (botOpenId === undefined) {
            log.warn({ agentId: input.agentId }, "取不到 bot 身份,群聊 @ 判定按不拦处理");
          }
        })
        .catch((error: unknown) => {
          log.error({ error, agentId: input.agentId }, "托管飞书长连接启动失败");
        });

      return {
        close() {
          wsClient.close({ force: true });
        },
      };
    },
  };
}
