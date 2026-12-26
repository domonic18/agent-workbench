export function createEventLog({ store, iso }) {
  const listeners = new Map();
  const seqCounters = new Map();
  const chains = new Map();

  function broadcast(conversationId, payload) {
    const set = listeners.get(conversationId);
    if (set === undefined) return;
    for (const listener of set) {
      try {
        listener(payload);
      } catch {
        /* 订阅方已断 */
      }
    }
  }

  function notice(conversationId, text) {
    broadcast(conversationId, { kind: "notice", text });
  }

  // delta 走同一条串行链，保证晚于前一条 item-start 到达订阅方（itemId 会跨回合复用）。
  function delta(conversationId, payload) {
    return enqueue(conversationId, async () => {
      broadcast(conversationId, payload);
    });
  }

  function enqueue(conversationId, task) {
    const previous = chains.get(conversationId) ?? Promise.resolve();
    const next = previous.then(task).catch(() => undefined);
    chains.set(conversationId, next);
    next.then(() => {
      if (chains.get(conversationId) === next) chains.delete(conversationId);
    });
    return next;
  }

  function nextSeq(conversationId) {
    let seq = seqCounters.get(conversationId);
    if (seq === undefined) seq = store.nextSeq(conversationId);
    seqCounters.set(conversationId, seq + 1);
    return seq;
  }

  async function applyTurnEnd(conversationId, event) {
    const conversation = store.getConversation(conversationId);
    if (conversation === undefined) return;
    const updated = { ...conversation, status: event.status === "error" ? "error" : "idle", updatedAt: iso() };
    try {
      await store.putConversation(updated);
    } catch {
      notice(conversationId, "对话状态写入存储失败");
      return;
    }
    broadcast(conversationId, { kind: "status", conversation: updated });
  }

  function emitEvent(conversationId, event) {
    const seq = nextSeq(conversationId);
    const at = iso();
    return enqueue(conversationId, async () => {
      let persisted = true;
      try {
        await store.appendEvent({ conversationId, seq, at, event });
      } catch {
        persisted = false;
      }
      broadcast(conversationId, { kind: "event", seq, at, event });
      if (!persisted) notice(conversationId, "事件写入存储失败，刷新后可能缺失该条");
      if (event.type === "turn-end") await applyTurnEnd(conversationId, event);
    });
  }

  function applyMeta(conversationId, patch) {
    return enqueue(conversationId, async () => {
      const conversation = store.getConversation(conversationId);
      if (conversation === undefined) return;
      const updated = { ...conversation };
      let changed = false;
      if (typeof patch.sessionRef === "string" && patch.sessionRef.length > 0 && updated.agentSessionRef !== patch.sessionRef) {
        updated.agentSessionRef = patch.sessionRef;
        changed = true;
      }
      if (typeof patch.model === "string" && patch.model.length > 0 && updated.resolvedModel !== patch.model) {
        updated.resolvedModel = patch.model;
        changed = true;
      }
      if (!changed) return;
      try {
        await store.putConversation(updated);
      } catch {
        notice(conversationId, "会话信息写入存储失败");
        return;
      }
      broadcast(conversationId, { kind: "status", conversation: updated });
    });
  }

  function subscribe(conversationId, listener) {
    let set = listeners.get(conversationId);
    if (set === undefined) {
      set = new Set();
      listeners.set(conversationId, set);
    }
    set.add(listener);
    return () => {
      const current = listeners.get(conversationId);
      if (current === undefined) return;
      current.delete(listener);
      if (current.size === 0) listeners.delete(conversationId);
    };
  }

  function awaitChain(conversationId) {
    return chains.get(conversationId);
  }

  function forget(conversationId) {
    seqCounters.delete(conversationId);
    chains.delete(conversationId);
    notice(conversationId, "对话已删除");
    listeners.delete(conversationId);
  }

  function clearListeners() {
    listeners.clear();
  }

  return { broadcast, notice, delta, enqueue, emitEvent, applyMeta, subscribe, awaitChain, forget, clearListeners };
}
