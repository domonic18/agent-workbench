/**
 * 飞书群消息只读：拉群里的消息、下载 bot 发出的图片/文件。
 *
 * 只读不写——不代替 cc-connect 发任何消息，也不接管它的飞书入口。
 * 凭据来自本机 cc-connect 配置里的飞书应用，只在本机内存流转。
 */
import type { FeishuTokenProvider, FetchLike } from "./feishu-token.js";

const MESSAGE_URL = "https://open.feishu.cn/open-apis/im/v1/messages";
const RESOURCE_URL = "https://open.feishu.cn/open-apis/im/v1/messages";

/** 飞书消息里的富媒体类型 */
export type FeishuMediaKind = "image" | "file" | "audio" | "media";

export interface FeishuMessage {
  messageId: string;
  msgType: string;
  /** 消息创建时间（epoch ms） */
  createTime: number;
  /** 发送者类型：app=机器人，user=人 */
  senderType: string;
  /** 发送者 id（机器人时是 bot 的 open_id） */
  senderId: string;
  /** 媒体资源的 key；文本消息没有 */
  fileKey?: string | undefined;
  /** 媒体文件名（media 消息自带；file 消息从下载响应头取） */
  fileName?: string | undefined;
}

export interface FeishuResource {
  bytes: Buffer;
  mime: string;
  name?: string | undefined;
}

export interface FeishuMessagesReader {
  /**
   * 拉群里的消息（按创建时间倒序，最多一页）。
   *
   * sinceMs 之前的不要；只返回机器人发的消息。
   * error 带飞书的错误摘要（权限不足等）——调用方记日志、跳过本轮。
   */
  listBotMessages(
    chatId: string,
    sinceMs?: number,
  ): Promise<{ messages: FeishuMessage[]; error?: string | undefined }>;
  /** 下载消息里的媒体资源；取不到返回 undefined */
  download(
    messageId: string,
    fileKey: string,
    kind: FeishuMediaKind,
  ): Promise<FeishuResource | undefined>;
}

export interface FeishuMessagesReaderOptions {
  appId: string;
  appSecret: string;
  tokens: FeishuTokenProvider;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  /** 单页条数上限，飞书最大 50 */
  pageSize?: number;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** 消息体里的媒体 key：image/file/audio/media 各自字段名不同 */
function mediaOf(msgType: string, body: Record<string, unknown> | undefined): {
  fileKey?: string | undefined;
  fileName?: string | undefined;
} {
  if (body === undefined) {
    return {};
  }
  if (msgType === "image") {
    return { fileKey: asString(body.image_key) };
  }
  if (msgType === "file" || msgType === "audio") {
    return { fileKey: asString(body.file_key) };
  }
  if (msgType === "media") {
    return { fileKey: asString(body.file_key), fileName: asString(body.file_name) };
  }
  return {};
}

/** 从 Content-Disposition 里取文件名 */
function filenameOf(header: string | null): string | undefined {
  if (header === null) {
    return undefined;
  }
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (utf8?.[1] !== undefined) {
    try {
      return decodeURIComponent(utf8[1]);
    } catch {
      return utf8[1];
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(header);
  return plain?.[1];
}

export function createFeishuMessagesReader(
  options: FeishuMessagesReaderOptions,
): FeishuMessagesReader {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const pageSize = options.pageSize ?? 50;

  async function authHeaders(): Promise<Record<string, string> | undefined> {
    const token = await options.tokens.token(options.appId, options.appSecret);
    if (token === undefined) {
      return undefined;
    }
    return { authorization: `Bearer ${token}` };
  }

  return {
    async listBotMessages(chatId, sinceMs) {
      const headers = await authHeaders();
      if (headers === undefined) {
        return { messages: [] };
      }
      const query = new URLSearchParams({
        container_id_type: "chat",
        container_id: chatId,
        sort_type: "ByCreateTimeDesc",
        page_size: String(pageSize),
      });
      if (sinceMs !== undefined) {
        // 起点往前挪一秒：同一秒内的消息不能漏
        query.set("start_time", String(Math.floor(sinceMs / 1000) - 1));
      }
      let payload: unknown;
      try {
        const response = await fetchImpl(`${MESSAGE_URL}?${query.toString()}`, {
          headers,
          signal: AbortSignal.timeout(timeoutMs),
        });
        payload = await response.json();
      } catch (error) {
        return { messages: [], error: error instanceof Error ? error.message : String(error) };
      }
      const root = asRecord(payload);
      if (root?.code !== 0) {
        return { messages: [], error: asString(root?.msg) ?? `code=${String(root?.code)}` };
      }
      const items = asRecord(root.data)?.items;
      if (!Array.isArray(items)) {
        return { messages: [] };
      }
      const messages: FeishuMessage[] = [];
      for (const raw of items) {
        const item = asRecord(raw);
        if (item === undefined) {
          continue;
        }
        const sender = asRecord(item.sender);
        const senderType = asString(sender?.sender_type) ?? "";
        if (senderType !== "app") {
          continue;
        }
        const msgType = asString(item.msg_type) ?? "";
        const messageId = asString(item.message_id);
        if (messageId === undefined) {
          continue;
        }
        const createTime = Number(item.create_time);
        const content = asString(asRecord(item.body)?.content);
        let body: Record<string, unknown> | undefined;
        if (content !== undefined) {
          try {
            body = asRecord(JSON.parse(content));
          } catch {
            body = undefined;
          }
        }
        const media = mediaOf(msgType, body);
        messages.push({
          messageId,
          msgType,
          createTime: Number.isFinite(createTime) ? createTime : 0,
          senderType,
          senderId: asString(sender?.id) ?? "",
          ...(media.fileKey === undefined ? {} : { fileKey: media.fileKey }),
          ...(media.fileName === undefined ? {} : { fileName: media.fileName }),
        });
      }
      return { messages };
    },

    async download(messageId, fileKey, kind) {
      const headers = await authHeaders();
      if (headers === undefined) {
        return undefined;
      }
      const url = `${RESOURCE_URL}/${encodeURIComponent(messageId)}/resources/${encodeURIComponent(fileKey)}?type=${kind}`;
      try {
        const response = await fetchImpl(url, {
          headers,
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!response.ok) {
          return undefined;
        }
        const bytes = Buffer.from(await response.arrayBuffer());
        const mime = response.headers.get("content-type") ?? "application/octet-stream";
        const name = filenameOf(response.headers.get("content-disposition"));
        return { bytes, mime, ...(name === undefined ? {} : { name }) };
      } catch {
        return undefined;
      }
    },
  };
}
