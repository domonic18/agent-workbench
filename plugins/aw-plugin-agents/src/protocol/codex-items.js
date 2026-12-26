import { truncate } from "../text.js";
import { reasoningText, toolPatch, toolStartMeta } from "./codex-helpers.js";

const MAX_TEXT = 20000;
const KNOWN_TOOLS = ["commandExecution", "mcpToolCall", "webSearch", "fileChange"];

// Codex item 生命周期：item/started / item/completed / 增量与回合收尾，状态为单进程单协议实例所有。
export function createCodexItems({ emit, delta }) {
  const openItems = new Map();
  const startedItems = new Set();

  function startItem(itemId, kind, extra = {}) {
    if (startedItems.has(itemId)) return;
    startedItems.add(itemId);
    emit({ type: "item-start", itemId, kind, ...extra });
  }

  function finishItem(itemId, patch) {
    startedItems.add(itemId);
    openItems.delete(itemId);
    emit({ type: "item-final", itemId, patch });
  }

  function markStarted(itemId) {
    startedItems.add(itemId);
  }

  function toolStart(item, itemId) {
    startItem(itemId, "tool", toolStartMeta(item));
    openItems.set(itemId, { kind: "tool" });
  }

  function handleItemStarted(params) {
    const item = params?.item ?? params;
    const itemId = typeof item?.id === "string" && item.id.length > 0 ? item.id : undefined;
    if (itemId === undefined || startedItems.has(itemId)) return;
    if (item.type === "agentMessage") {
      startItem(itemId, "assistant");
      openItems.set(itemId, { kind: "assistant", text: "" });
    } else if (item.type === "reasoning") {
      startItem(itemId, "reasoning");
      openItems.set(itemId, { kind: "reasoning", text: "" });
    } else {
      toolStart(item, itemId);
    }
  }

  function handleItemCompleted(params) {
    const item = params?.item ?? params;
    const itemId = typeof item?.id === "string" && item.id.length > 0 ? item.id : undefined;
    if (itemId === undefined) return;
    const entry = openItems.get(itemId);
    if (item.type === "agentMessage") {
      const text = typeof item.text === "string" ? item.text : (entry?.text ?? "");
      startItem(itemId, "assistant");
      finishItem(itemId, { text: truncate(text, MAX_TEXT) });
      return;
    }
    if (item.type === "reasoning") {
      const text = reasoningText(item) ?? entry?.text ?? "";
      startItem(itemId, "reasoning");
      finishItem(itemId, { text: truncate(text, MAX_TEXT) });
      return;
    }
    if (entry?.kind !== "tool") {
      if (!KNOWN_TOOLS.includes(item.type) && !startedItems.has(itemId)) return;
      if (!startedItems.has(itemId)) toolStart(item, itemId);
    }
    finishItem(itemId, toolPatch(item));
  }

  function handleDelta(method, params) {
    const itemId = typeof params?.itemId === "string" ? params.itemId : "";
    if (itemId.length === 0) return;
    if (method === "item/agentMessage/delta" || method.startsWith("item/reasoning/")) {
      const text = params.delta ?? params.textDelta ?? params.text;
      if (typeof text !== "string" || text.length === 0) return;
      const entry = openItems.get(itemId);
      if (entry !== undefined) entry.text = `${entry.text ?? ""}${text}`;
      delta(itemId, "text", text);
      return;
    }
    if (method === "item/commandExecution/outputDelta" || method === "item/fileChange/outputDelta") {
      const text = params.delta;
      if (typeof text !== "string" || text.length === 0) return;
      delta(itemId, "output", text);
    }
  }

  function closeTurn() {
    for (const [itemId, entry] of openItems) {
      if (entry.kind === "assistant" || entry.kind === "reasoning") {
        emit({ type: "item-final", itemId, patch: { text: truncate(entry.text ?? "", MAX_TEXT) } });
      } else {
        emit({ type: "item-final", itemId, patch: { status: "interrupted" } });
      }
    }
    openItems.clear();
  }

  function reset() {
    openItems.clear();
    startedItems.clear();
  }

  return { handleItemStarted, handleItemCompleted, handleDelta, closeTurn, reset, markStarted };
}
