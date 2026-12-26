const META_KEYS = [
  "text",
  "title",
  "detail",
  "toolName",
  "input",
  "requestId",
  "options",
  "questions",
  "status",
  "output",
  "decision",
  "answers",
  "exitCode",
];

function normalizeStatus(status) {
  return typeof status === "string" && status.length > 0 ? status : "running";
}

// 从已落库的规范事件重建时间线：user 气泡与条目按到达顺序排列；未 final 的条目视为中断。
export function createTimeline() {
  const entries = [];
  const items = new Map();
  let turn = "idle";

  function patchItem(itemId, patch) {
    const item = items.get(itemId);
    if (item === undefined || patch === null || typeof patch !== "object") return undefined;
    for (const key of META_KEYS) {
      if (patch[key] !== undefined) item[key] = patch[key];
    }
    if (patch.status !== undefined) item.status = normalizeStatus(patch.status);
    return item;
  }

  function apply(event) {
    if (event === null || typeof event !== "object" || typeof event.type !== "string") return;
    switch (event.type) {
      case "user-message": {
        entries.push({ type: "user", text: typeof event.text === "string" ? event.text : "" });
        return;
      }
      case "turn-start": {
        turn = "running";
        return;
      }
      case "turn-end": {
        turn = "idle";
        return;
      }
      case "item-start": {
        if (typeof event.itemId !== "string" || event.itemId.length === 0) return;
        const kind = typeof event.kind === "string" ? event.kind : "notice";
        const item = { itemId: event.itemId, kind, status: normalizeStatus(event.status) };
        for (const key of META_KEYS) {
          if (key !== "status" && event[key] !== undefined) item[key] = event[key];
        }
        if (kind === "assistant" || kind === "reasoning") {
          item.text = typeof item.text === "string" ? item.text : "";
        }
        if (kind === "notice" || kind === "error") {
          item.text = typeof item.text === "string" ? item.text : "";
          item.finished = true;
        }
        items.set(item.itemId, item);
        entries.push({ type: "item", item });
        return;
      }
      case "item-update": {
        patchItem(event.itemId, event.patch);
        return;
      }
      case "item-final": {
        const patch = event.patch === null || typeof event.patch !== "object" ? {} : event.patch;
        const item = patchItem(event.itemId, { ...patch, status: patch.status ?? "done" });
        if (item !== undefined) item.finished = true;
        return;
      }
      case "item-delta": {
        const item = items.get(event.itemId);
        if (item === undefined) return;
        const field = event.field === "input" ? "input" : "text";
        const current = typeof item[field] === "string" ? item[field] : "";
        item[field] = current + (typeof event.delta === "string" ? event.delta : "");
        return;
      }
      default:
        return;
    }
  }

  function finalize() {
    for (const item of items.values()) {
      if (item.finished) continue;
      item.finished = true;
      if (item.kind === "approval" || item.kind === "question") {
        if (item.status === "pending") item.status = "cancelled";
      } else if (item.kind === "assistant" || item.kind === "reasoning") {
        item.status = "interrupted";
      } else {
        item.status = "interrupted";
      }
    }
    if (turn === "running") turn = "idle";
  }

  return { apply, finalize, entries, items, get turn() { return turn; } };
}

export function projectEvents(events) {
  const timeline = createTimeline();
  for (const event of events) {
    timeline.apply(event);
  }
  timeline.finalize();
  return { entries: timeline.entries, turn: timeline.turn };
}
