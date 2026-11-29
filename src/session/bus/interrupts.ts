/**
 * 待批（interrupt / resume）模型（arch/08 §4.3）。
 *
 * AG-UI 1.0 的规定：run 不是挂起而是以 interrupt 结局收尾，未决 interrupt
 * 必须被下一轮的 resume[] 全部覆盖（"Omission is not abandonment"）。
 * 本模块从事件流推导未决集合，并检查 resume 的覆盖性。
 */
import type { Interrupt, ResumeEntry } from "@ag-ui/core";

/** 未决 interrupt：AG-UI 字段 + 定位所需的轮次与流键 */
export interface PendingInterrupt extends Interrupt {
  /** 宣告该 interrupt 的轮次 */
  runId: string;
  /** 所属会话流键 */
  streamKey: string;
  /** 回注所需的 reply_ctx（上游按它把答复送回同一轮） */
  replyCtx?: string;
}

/** 事件流里够用的一段：类型 + 载荷 */
export interface EventLike {
  type: string;
  payload: Record<string, unknown>;
}

function readString(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key];
  return typeof value === "string" ? value : undefined;
}

function isInterrupt(value: unknown): value is Interrupt {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return typeof candidate.id === "string" && typeof candidate.reason === "string";
}

function readInterrupts(payload: Record<string, unknown>): Interrupt[] {
  const outcome = payload.outcome;
  if (typeof outcome !== "object" || outcome === null) {
    return [];
  }
  const interrupts = (outcome as Record<string, unknown>).interrupts;
  if (!Array.isArray(interrupts)) {
    return [];
  }
  return interrupts.filter(isInterrupt);
}

function readResumeEntries(payload: Record<string, unknown>): ResumeEntry[] {
  const input = payload.input;
  if (typeof input !== "object" || input === null) {
    return [];
  }
  const resume = (input as Record<string, unknown>).resume;
  if (!Array.isArray(resume)) {
    return [];
  }
  return resume.filter((entry): entry is ResumeEntry => {
    if (typeof entry !== "object" || entry === null) {
      return false;
    }
    const candidate = entry as Record<string, unknown>;
    return typeof candidate.interruptId === "string";
  });
}

/**
 * 从事件流推导未决 interrupt：已宣告（RUN_FINISHED 的 interrupt 结局）
 * 且未被 resume 覆盖的。同 id 再次宣告视为重新提出。
 */
export function derivePendingInterrupts(events: readonly EventLike[]): PendingInterrupt[] {
  const declared = new Map<string, PendingInterrupt>();
  for (const event of events) {
    if (event.type === "RUN_FINISHED") {
      for (const interrupt of readInterrupts(event.payload)) {
        const replyCtx = readReplyCtx(event.payload);
        declared.set(interrupt.id, {
          ...interrupt,
          runId: readString(event.payload, "runId") ?? "",
          streamKey: readString(event.payload, "threadId") ?? "",
          ...(replyCtx === undefined ? {} : { replyCtx }),
        });
      }
      continue;
    }
    if (event.type === "RUN_STARTED") {
      for (const entry of readResumeEntries(event.payload)) {
        declared.delete(entry.interruptId);
      }
    }
  }
  return [...declared.values()];
}

function readReplyCtx(payload: Record<string, unknown>): string | undefined {
  const metadata = payload.metadata;
  if (typeof metadata !== "object" || metadata === null) {
    return undefined;
  }
  const aw = (metadata as Record<string, unknown>).aw;
  if (typeof aw !== "object" || aw === null) {
    return undefined;
  }
  const replyCtx = (aw as Record<string, unknown>).replyCtx;
  return typeof replyCtx === "string" ? replyCtx : undefined;
}

/**
 * resume 覆盖性检查：未决 interrupt 必须被逐一回答。
 * 缺一个就是非法输入（规范：consumer 必须覆盖全部未决 interrupt）。
 */
export function checkResumeCoverage(
  pending: readonly PendingInterrupt[],
  resume: readonly ResumeEntry[],
): { ok: true } | { ok: false; missing: string[] } {
  const answered = new Set(resume.map((entry) => entry.interruptId));
  const missing = pending
    .filter((item) => !answered.has(item.id))
    .map((item) => item.id);
  return missing.length === 0 ? { ok: true } : { ok: false, missing };
}
