/**
 * 网关的入站事件：CWIP 帧的归一化形态。
 *
 * 这一层刻意**不碰 AG-UI**：AG-UI 事件契约由事件总线（M3.13-3）负责映射，
 * 网关只负责「协议帧 → 领域事件」这一步，保持传输与前端契约解耦。
 */
import type { PermissionRequest } from "./codec.js";
import type { CwipInboundFrame } from "./protocol.js";

export type CwipAttachmentKind = "image" | "file" | "audio";

export type CwipEvent =
  | {
      kind: "registered";
      agentId: string;
      project: string;
      platform: string;
      capabilities: readonly string[];
      raw: CwipInboundFrame;
    }
  | {
      kind: "reply";
      agentId: string;
      sessionKey: string;
      replyCtx?: string;
      content: string;
      raw: CwipInboundFrame;
    }
  | {
      kind: "preview_started";
      agentId: string;
      sessionKey: string;
      refId: string;
      replyCtx?: string;
      content: string;
      previewHandle: string;
      raw: CwipInboundFrame;
    }
  | {
      kind: "preview_updated";
      agentId: string;
      sessionKey: string;
      previewHandle: string;
      content: string;
      raw: CwipInboundFrame;
    }
  | {
      kind: "permission_requested";
      agentId: string;
      sessionKey: string;
      replyCtx?: string;
      request: PermissionRequest;
      raw: CwipInboundFrame;
    }
  | {
      kind: "typing";
      agentId: string;
      sessionKey: string;
      active: boolean;
      raw: CwipInboundFrame;
    }
  | {
      kind: "message_deleted";
      agentId: string;
      sessionKey: string;
      previewHandle: string;
      raw: CwipInboundFrame;
    }
  | {
      kind: "attachment";
      agentId: string;
      sessionKey: string;
      attachmentKind: CwipAttachmentKind;
      data: string;
      mimeType?: string;
      fileName?: string;
      raw: CwipInboundFrame;
    }
  | {
      kind: "capabilities_changed";
      agentId: string;
      capabilities: readonly string[];
      raw: CwipInboundFrame;
    }
  | {
      kind: "disconnected";
      agentId: string;
      reason: string;
    };
