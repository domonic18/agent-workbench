import { summarize, truncate } from "../text.js";

export const MAX_TEXT = 20000;
export const MAX_OUTPUT = 8000;

export function mapAcpStatus(status) {
  if (status === "pending" || status === "in_progress") return "running";
  if (status === "completed") return "done";
  if (status === "failed") return "failed";
  return undefined;
}

export function extractText(content) {
  if (typeof content === "string") return content;
  if (content !== null && typeof content === "object" && typeof content.text === "string") return content.text;
  return "";
}

export function summarizeAcpContent(content) {
  if (content === undefined || content === null) return "";
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.filter((item) => item !== null && item !== undefined).map(summarizeAcpContent).join("\n");
  }
  if (typeof content === "object") {
    if (typeof content.text === "string") return content.text;
    if (content.content !== undefined) return summarizeAcpContent(content.content);
    if (content.type === "diff" && typeof content.path === "string") return `diff ${content.path}`;
    return summarize(content);
  }
  return String(content);
}

export function normalizePermissionOptions(options) {
  if (!Array.isArray(options)) return [];
  return options
    .filter((option) => option !== null && typeof option === "object" && typeof option.optionId === "string" && option.optionId.length > 0)
    .map((option) => ({
      id: option.optionId,
      label: typeof option.name === "string" && option.name.length > 0 ? option.name : option.optionId,
      kind: typeof option.kind === "string" && option.kind.length > 0 ? option.kind : "allow_once",
    }));
}

export function toolCallStart(update) {
  const toolCallId = typeof update.toolCallId === "string" ? update.toolCallId : "";
  if (toolCallId.length === 0) return undefined;
  const title =
    typeof update.title === "string" && update.title.length > 0 ? update.title : typeof update.kind === "string" ? update.kind : "tool";
  return {
    toolCallId,
    meta: {
      toolName: typeof update.kind === "string" && update.kind.length > 0 ? update.kind : "tool",
      title,
      status: mapAcpStatus(update.status) ?? "running",
      ...(update.rawInput !== undefined ? { input: summarize(update.rawInput) } : {}),
    },
  };
}

export function toolCallPatch(update) {
  const toolCallId = typeof update.toolCallId === "string" ? update.toolCallId : "";
  if (toolCallId.length === 0) return undefined;
  const status = mapAcpStatus(update.status);
  const output = summarizeAcpContent(update.content ?? update.rawOutput);
  const patch = {};
  if (status !== undefined) patch.status = status;
  if (typeof update.title === "string" && update.title.length > 0) patch.title = update.title;
  if (output.length > 0) patch.output = truncate(output, MAX_OUTPUT);
  if (Object.keys(patch).length === 0) return undefined;
  return { toolCallId, status, patch };
}
