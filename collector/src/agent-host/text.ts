/**
 * 宿主后端适配器共用的文本 / JSON 归一化小工具
 * （codex / acp 协议解析共用，不各自维护一份）。
 */

export function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function capped(text: string, max = 4000): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function compactJson(value: unknown, max = 4000): string {
  return capped(JSON.stringify(value ?? {}), max);
}
