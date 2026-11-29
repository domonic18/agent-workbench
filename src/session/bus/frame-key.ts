/**
 * 上游帧的自然标识：按帧内容算去重键。
 *
 * 同一帧重复投递（上游重连补发、网关重放）必须得到同一个键，否则会重复落库、
 * 重复渲染。取原帧的规范化 JSON 摘要——键入不同、键序不同也归一。
 */
import { createHash } from "node:crypto";

export function frameKey(event: { raw: unknown }): string {
  return createHash("sha256").update(canonicalJson(event.raw)).digest("hex");
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  return `{${entries
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
    .join(",")}}`;
}
