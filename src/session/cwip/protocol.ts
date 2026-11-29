/**
 * CWIP v1（cc-connect `cloud_web` 平台）帧契约。
 *
 * 协议事实源：docs/arch/08 §3（钉 cc-connect commit 61a3391d）。
 * 本文件只放「协议长什么样」：schema 与由 schema 推出的类型；编解码在 codec.ts，网关在 gateway.ts。
 *
 * 解码一律用 looseObject：上游随时可能追加字段，认不出的成员原样放过，
 * 不能因为多一个字段就把整帧判成非法。
 */
import { z } from "zod";

/** 网关可声明的能力（arch/08 §3.3）；`text` 必含，`card` / `reconstruct_reply` 不可达故不声明 */
export const CWIP_CAPABILITY_NAMES = [
  "text",
  "buttons",
  "preview",
  "update_message",
  "typing",
  "delete_message",
] as const;

export type CwipCapability = (typeof CWIP_CAPABILITY_NAMES)[number];

/** 上游全部能力名；网关声明的集必须是它的子集 */
export const CWIP_ALL_CAPABILITIES = [
  "text",
  "image",
  "file",
  "audio",
  "card",
  "buttons",
  "typing",
  "update_message",
  "preview",
  "delete_message",
  "reconstruct_reply",
] as const;

export const cwipRegisterSchema = z.looseObject({
  type: z.literal("register"),
  platform: z.string().min(1),
  client: z.string().min(1),
  project: z.string().min(1),
  transport: z.string().min(1),
  metadata: z
    .looseObject({ protocol_version: z.number().optional() })
    .optional(),
});

export const cwipReplySchema = z.looseObject({
  type: z.literal("reply"),
  session_key: z.string().min(1),
  reply_ctx: z.string().optional(),
  content: z.string(),
  format: z.string(),
});

export const cwipPreviewStartSchema = z.looseObject({
  type: z.literal("preview_start"),
  session_key: z.string().min(1),
  ref_id: z.string().min(1),
  reply_ctx: z.string().optional(),
  content: z.string(),
});

export const cwipUpdateMessageSchema = z.looseObject({
  type: z.literal("update_message"),
  session_key: z.string().min(1),
  preview_handle: z.string().min(1),
  content: z.string(),
});

/** 按钮字段是 `Text` / `Data`（首字母大写），`Data` 取 `perm:allow｜deny｜allow_all` */
export const cwipButtonSchema = z.looseObject({
  Text: z.string().optional(),
  Data: z.string().optional(),
});

export const cwipButtonsSchema = z.looseObject({
  type: z.literal("buttons"),
  session_key: z.string().min(1),
  reply_ctx: z.string().optional(),
  content: z.string(),
  buttons: z.array(z.array(cwipButtonSchema)),
});

export const cwipTypingSchema = z.looseObject({
  type: z.enum(["typing_start", "typing_stop"]),
  session_key: z.string().min(1),
  reply_ctx: z.string().optional(),
});

export const cwipDeleteMessageSchema = z.looseObject({
  type: z.literal("delete_message"),
  session_key: z.string().min(1),
  preview_handle: z.string().min(1),
});

export const cwipCapabilitiesChangedSchema = z.looseObject({
  type: z.literal("capabilities_changed"),
  capabilities: z.array(z.string()),
});

export const cwipAttachmentSchema = z.looseObject({
  type: z.enum(["image", "file", "audio"]),
  session_key: z.string().min(1),
  reply_ctx: z.string().optional(),
  data: z.string(),
  mime_type: z.string().optional(),
  file_name: z.string().optional(),
});

export const cwipPongSchema = z.looseObject({
  type: z.literal("pong"),
  ts: z.number().optional(),
});

/** 卡片路径在 cloud_web 上不可达（arch/08 §3.2），但帧仍要能解，不得依赖 */
export const cwipCardSchema = z.looseObject({
  type: z.literal("card"),
  session_key: z.string().min(1),
  reply_ctx: z.string().optional(),
  card: z.unknown(),
});

export const cwipInboundSchema = z.discriminatedUnion("type", [
  cwipRegisterSchema,
  cwipReplySchema,
  cwipPreviewStartSchema,
  cwipUpdateMessageSchema,
  cwipButtonsSchema,
  cwipTypingSchema,
  cwipDeleteMessageSchema,
  cwipCapabilitiesChangedSchema,
  cwipAttachmentSchema,
  cwipPongSchema,
  cwipCardSchema,
]);

export type CwipRegisterFrame = z.infer<typeof cwipRegisterSchema>;
export type CwipReplyFrame = z.infer<typeof cwipReplySchema>;
export type CwipPreviewStartFrame = z.infer<typeof cwipPreviewStartSchema>;
export type CwipUpdateMessageFrame = z.infer<typeof cwipUpdateMessageSchema>;
export type CwipButtonsFrame = z.infer<typeof cwipButtonsSchema>;
export type CwipButton = z.infer<typeof cwipButtonSchema>;
export type CwipTypingFrame = z.infer<typeof cwipTypingSchema>;
export type CwipDeleteMessageFrame = z.infer<typeof cwipDeleteMessageSchema>;
export type CwipCapabilitiesChangedFrame = z.infer<typeof cwipCapabilitiesChangedSchema>;
export type CwipAttachmentFrame = z.infer<typeof cwipAttachmentSchema>;
export type CwipPongFrame = z.infer<typeof cwipPongSchema>;
export type CwipCardFrame = z.infer<typeof cwipCardSchema>;
export type CwipInboundFrame = z.infer<typeof cwipInboundSchema>;

/** 网关 → cc-connect */
export interface CwipRegisterAckFrame {
  type: "register_ack";
  ok: boolean;
  capabilities: string[];
  server: { name: string; version: string; protocol_version: number };
  error?: string;
}

export interface CwipMessageFrame {
  type: "message";
  msg_id: string;
  session_key: string;
  chat_id: string;
  user_id: string;
  user_name: string;
  content: string;
  reply_ctx?: string;
  chat_type: string;
  mentioned: boolean;
}

export interface CwipCardActionFrame {
  type: "card_action";
  session_key: string;
  action: string;
  reply_ctx?: string;
}

export interface CwipPreviewAckFrame {
  type: "preview_ack";
  ref_id: string;
  preview_handle: string;
}

export interface CwipMessageRecallFrame {
  type: "message_recall";
  session_key: string;
  msg_id: string;
}

export interface CwipPingFrame {
  type: "ping";
  ts: number;
}

export type CwipOutboundFrame =
  | CwipRegisterAckFrame
  | CwipMessageFrame
  | CwipCardActionFrame
  | CwipPreviewAckFrame
  | CwipMessageRecallFrame
  | CwipPingFrame;
