/**
 * WS 绑定契约的组帧（arch/08 §4.5）。
 *
 * 一帧 = 一个 AG-UI 事件对象，不另造信封；游标 seq 放事件自带的 metadata.aw
 * （事件顶层是封闭对象，不能塞未知成员）。
 */
import type { SessionEventRow } from "../../store/repositories/session-event.js";

/** 本项目在事件 metadata 里的命名空间 */
export const AW_METADATA_KEY = "aw";

export interface AwMetadata {
  /** 流内游标 */
  seq: number;
  /** 会话流键 */
  streamKey: string;
  /** 该轮与上游的关联键（= 注入时带的 reply_ctx） */
  replyCtx?: string;
}

/** 把库里的事件行还原成可上线的帧：补齐 metadata.aw 的游标 */
export function toWireFrame(row: SessionEventRow): Record<string, unknown> {
  const metadata = isRecord(row.payload.metadata) ? row.payload.metadata : {};
  const aw = isRecord(metadata[AW_METADATA_KEY]) ? metadata[AW_METADATA_KEY] : {};
  return {
    ...row.payload,
    metadata: {
      ...metadata,
      [AW_METADATA_KEY]: { ...aw, seq: row.seq, streamKey: row.streamKey },
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
