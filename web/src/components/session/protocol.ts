/**
 * 会话帧的契约：一帧一个 AG-UI 事件对象（arch/08 §4.5）。
 *
 * 这里只放帧的形状与读法。帧怎么变成消息由 history.ts（历史）与 agent.ts（线上）负责。
 */
export interface AgUiFrame {
  type: string;
  [key: string]: unknown;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** 帧的流内游标（metadata.aw.seq） */
export function frameSeq(frame: AgUiFrame): number | undefined {
  if (!isRecord(frame.metadata)) {
    return undefined;
  }
  const aw = frame.metadata.aw;
  if (!isRecord(aw)) {
    return undefined;
  }
  return typeof aw.seq === "number" ? aw.seq : undefined;
}

/** 输入态活动：只是「正在打字」的状态，不是消息 */
export function isTypingActivity(frame: AgUiFrame): boolean {
  return frame.type === "ACTIVITY_SNAPSHOT" && frame.activityType === "typing";
}
