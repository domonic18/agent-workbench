import { summarize, truncate } from "../text.js";

const MAX_OUTPUT = 8000;

export const APPROVAL_OPTIONS = [
  { id: "allow", label: "允许", kind: "allow_once" },
  { id: "deny", label: "拒绝", kind: "deny" },
];

export function blockKey(index) {
  return `b${String(index)}`;
}

export function summarizeToolResult(content) {
  if (typeof content === "string") return truncate(content, MAX_OUTPUT);
  if (Array.isArray(content)) {
    const parts = [];
    for (const part of content) {
      if (typeof part === "string") parts.push(part);
      else if (part !== null && typeof part === "object" && part.type === "text" && typeof part.text === "string") {
        parts.push(part.text);
      } else if (part !== null && typeof part === "object" && typeof part.type === "string") {
        parts.push(`[${part.type}]`);
      }
    }
    return truncate(parts.join("\n"), MAX_OUTPUT);
  }
  return truncate(summarize(content), MAX_OUTPUT);
}
