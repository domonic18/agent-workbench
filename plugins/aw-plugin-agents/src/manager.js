import { randomUUID } from "node:crypto";
import { projectEvents } from "./conversation.js";
import { createEventLog } from "./event-log.js";
import { describeExit, parseModel, parsePermissionMode } from "./manager-input.js";
import { normalizeWorkspacePath, workspaceId, workspaceName } from "./store-records.js";
import { firstLine, truncate } from "./text.js";

const MAX_TITLE = 200;
const MAX_PROMPT = 20000;
const CANCEL_GRACE_MS = 5000;

export function createAgentsManager({ store, startDriver, resolveAgent, now = () => Date.now(), newId = () => randomUUID() }) {
  const runtimes = new Map();
  const pendingPrompts = new Set();

  function iso() {
    return new Date(now()).toISOString();
  }

  const log = createEventLog({ store, iso });

  function killRuntime(conversationId) {
    const runtime = runtimes.get(conversationId);
    if (runtime === undefined) return;
    runtimes.delete(conversationId);
    runtime.alive = false;
    if (runtime.cancelTimer !== undefined) {
      clearTimeout(runtime.cancelTimer);
      runtime.cancelTimer = undefined;
    }
    try {
      runtime.dispose();
    } catch {
      /* ignore */
    }
  }

  function handleExit(conversationId, runtime, info) {
    runtime.alive = false;
    if (runtimes.get(conversationId) !== runtime) return;
    runtimes.delete(conversationId);
    const conversation = store.getConversation(conversationId);
    if (conversation === undefined || conversation.status !== "running") return;
    if (runtime.cancelling) {
      log.emitEvent(conversationId, { type: "turn-end", status: "cancelled" });
      return;
    }
    const reason = describeExit(info);
    const detail = info.stderrTail ? `${reason}\n${truncate(info.stderrTail, 2000)}` : reason;
    const itemId = `error-${newId()}`;
    log.emitEvent(conversationId, { type: "item-start", itemId, kind: "error", text: truncate(detail, 4000), status: "failed" });
    log.emitEvent(conversationId, { type: "turn-end", status: "error", error: truncate(firstLine(reason), 500) });
  }

  function startRuntime(conversation, workspace, entry) {
    const conversationId = conversation.id;
    const runtime = { protocol: undefined, dispose: () => {}, alive: true, cancelling: false, cancelTimer: undefined };
    const hooks = {
      write: () => {},
      emit: (event) => log.emitEvent(conversationId, event),
      delta: (itemId, field, delta) => log.broadcast(conversationId, { kind: "delta", itemId, field, delta }),
      meta: (patch) => log.applyMeta(conversationId, patch),
    };
    runtimes.set(conversationId, runtime);
    const started = startDriver({
      entry,
      conversation,
      cwd: workspace.path,
      hooks,
      onExit: (info) => handleExit(conversationId, runtime, info),
    });
    runtime.protocol = started.protocol;
    runtime.dispose = started.dispose;
    return runtime;
  }

  function listWorkspaces() {
    return store.listWorkspaces().sort((a, b) => a.addedAt.localeCompare(b.addedAt));
  }

  async function addWorkspace(inputPath) {
    const path = normalizeWorkspacePath(inputPath);
    if (path === undefined) return { ok: false, error: "路径须为绝对路径" };
    const existing = store.findWorkspaceByPath(path);
    if (existing !== undefined) return { ok: true, workspace: existing, existing: true };
    const workspace = { id: workspaceId(path), path, name: workspaceName(path), addedAt: iso() };
    try {
      await store.putWorkspace(workspace);
    } catch {
      return { ok: false, error: "工作区写入失败" };
    }
    return { ok: true, workspace };
  }

  async function removeWorkspace(id) {
    const workspace = store.getWorkspace(id);
    if (workspace === undefined) return { ok: false, error: "工作区不存在", notFound: true };
    for (const conversation of store.listConversations()) {
      if (conversation.workspaceId === id) await deleteConversation(conversation.id);
    }
    try {
      await store.removeWorkspace(id);
    } catch {
      return { ok: false, error: "工作区删除失败" };
    }
    return { ok: true };
  }

  function listConversations(workspaceId) {
    return store
      .listConversations()
      .filter((record) => workspaceId === undefined || record.workspaceId === workspaceId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async function createConversation(input = {}) {
    const workspace = store.getWorkspace(input.workspaceId);
    if (workspace === undefined) return { ok: false, error: "工作区不存在", notFound: true };
    const resolved = resolveAgent(input.agentId);
    if (resolved === undefined) return { ok: false, error: "Agent 不存在" };
    if (!resolved.item.available) return { ok: false, error: `Agent ${resolved.item.label} 在本机不可用` };
    const model = parseModel(input.model);
    if (model.error !== undefined) return { ok: false, error: model.error };
    const permissionMode = parsePermissionMode(resolved, input.permissionMode);
    if (permissionMode.error !== undefined) return { ok: false, error: permissionMode.error };
    const at = iso();
    const record = {
      id: newId(),
      workspaceId: workspace.id,
      agentId: resolved.item.id,
      kind: resolved.item.kind,
      title: "",
      createdAt: at,
      updatedAt: at,
      status: "idle",
    };
    if (model.value) record.model = model.value;
    if (permissionMode.value) record.permissionMode = permissionMode.value;
    try {
      await store.putConversation(record);
    } catch {
      return { ok: false, error: "对话写入失败" };
    }
    return { ok: true, conversation: record };
  }

  async function updateConversation(conversationId, updated, errorText) {
    try {
      await store.putConversation(updated);
    } catch {
      return { ok: false, error: errorText };
    }
    log.broadcast(conversationId, { kind: "status", conversation: updated });
    return { ok: true, conversation: updated };
  }

  async function configureConversation(conversationId, input = {}) {
    const conversation = store.getConversation(conversationId);
    if (conversation === undefined) return { ok: false, error: "对话不存在", notFound: true };
    if (conversation.status === "running" || pendingPrompts.has(conversationId)) {
      return { ok: false, error: "对话运行中，暂不能修改配置", conflict: true };
    }
    const resolved = resolveAgent(conversation.agentId);
    if (resolved === undefined) return { ok: false, error: "Agent 不存在" };
    const model = parseModel(input.model);
    if (model.error !== undefined) return { ok: false, error: model.error };
    const permissionMode = parsePermissionMode(resolved, input.permissionMode);
    if (permissionMode.error !== undefined) return { ok: false, error: permissionMode.error };
    const updated = { ...conversation, updatedAt: iso() };
    if (!model.skip) {
      if (model.value) updated.model = model.value;
      else delete updated.model;
    }
    if (!permissionMode.skip) {
      if (permissionMode.value) updated.permissionMode = permissionMode.value;
      else delete updated.permissionMode;
    }
    const result = await updateConversation(conversationId, updated, "对话配置写入失败");
    if (result.ok) killRuntime(conversationId);
    return result;
  }

  async function renameConversation(conversationId, title) {
    const trimmed = typeof title === "string" ? title.trim() : "";
    if (trimmed.length === 0 || trimmed.length > MAX_TITLE) return { ok: false, error: "标题须为 1-200 字符" };
    const conversation = store.getConversation(conversationId);
    if (conversation === undefined) return { ok: false, error: "对话不存在", notFound: true };
    const updated = { ...conversation, title: trimmed, updatedAt: iso() };
    return updateConversation(conversationId, updated, "对话写入失败");
  }

  async function deleteConversation(conversationId) {
    const conversation = store.getConversation(conversationId);
    if (conversation === undefined) return { ok: false, error: "对话不存在", notFound: true };
    killRuntime(conversationId);
    const chain = log.awaitChain(conversationId);
    if (chain !== undefined) await chain;
    try {
      await store.removeEvents(conversationId);
      await store.removeConversation(conversationId);
    } catch {
      return { ok: false, error: "对话删除失败" };
    }
    log.forget(conversationId);
    return { ok: true };
  }

  async function prompt(conversationId, text) {
    const trimmed = typeof text === "string" ? text.trim() : "";
    if (trimmed.length === 0) return { ok: false, error: "消息不能为空" };
    if (trimmed.length > MAX_PROMPT) return { ok: false, error: "消息过长" };
    const conversation = store.getConversation(conversationId);
    if (conversation === undefined) return { ok: false, error: "对话不存在", notFound: true };
    if (conversation.status === "running" || pendingPrompts.has(conversationId)) {
      return { ok: false, error: "当前对话正在运行，请等待或取消", conflict: true };
    }
    const workspace = store.getWorkspace(conversation.workspaceId);
    if (workspace === undefined) return { ok: false, error: "工作区不存在" };
    const resolved = resolveAgent(conversation.agentId);
    if (resolved === undefined) return { ok: false, error: "Agent 不存在" };
    if (!resolved.item.available) return { ok: false, error: `Agent ${resolved.item.label} 在本机不可用` };
    pendingPrompts.add(conversationId);
    try {
      const updated = { ...conversation, status: "running", updatedAt: iso() };
      if (updated.title === "") updated.title = firstLine(trimmed, 60) || "新对话";
      try {
        await store.putConversation(updated);
      } catch {
        return { ok: false, error: "对话状态写入失败" };
      }
      log.broadcast(conversationId, { kind: "status", conversation: updated });
      log.emitEvent(conversationId, { type: "user-message", text: trimmed });
      log.emitEvent(conversationId, { type: "turn-start" });
      let runtime = runtimes.get(conversationId);
      if (runtime === undefined || !runtime.alive) runtime = startRuntime(updated, workspace, resolved.entry);
      if (runtime.cancelTimer !== undefined) {
        clearTimeout(runtime.cancelTimer);
        runtime.cancelTimer = undefined;
      }
      runtime.cancelling = false;
      runtime.protocol?.prompt(trimmed);
      return { ok: true };
    } finally {
      pendingPrompts.delete(conversationId);
    }
  }

  function cancel(conversationId) {
    const conversation = store.getConversation(conversationId);
    if (conversation === undefined) return { ok: false, error: "对话不存在", notFound: true };
    if (conversation.status !== "running") return { ok: false, error: "当前没有运行中的回合" };
    const runtime = runtimes.get(conversationId);
    if (runtime === undefined || !runtime.alive || runtime.protocol === undefined) {
      log.emitEvent(conversationId, { type: "turn-end", status: "cancelled" });
      return { ok: true };
    }
    runtime.cancelling = true;
    runtime.protocol.cancel();
    if (runtime.cancelTimer === undefined) {
      runtime.cancelTimer = setTimeout(() => {
        runtime.cancelTimer = undefined;
        if (!runtime.alive) return;
        const current = store.getConversation(conversationId);
        if (current === undefined || current.status !== "running") return;
        log.notice(conversationId, "Agent 未响应取消，已终止进程");
        log.emitEvent(conversationId, { type: "turn-end", status: "cancelled" });
        killRuntime(conversationId);
      }, CANCEL_GRACE_MS);
      runtime.cancelTimer.unref?.();
    }
    return { ok: true };
  }

  function respond(conversationId, requestId, decision) {
    const conversation = store.getConversation(conversationId);
    if (conversation === undefined) return { ok: false, error: "对话不存在", notFound: true };
    const runtime = runtimes.get(conversationId);
    if (runtime === undefined || !runtime.alive || runtime.protocol === undefined) {
      return { ok: false, error: "对话未在运行" };
    }
    return runtime.protocol.respond(String(requestId ?? ""), decision ?? {});
  }

  function snapshot(conversationId, since) {
    const conversation = store.getConversation(conversationId);
    if (conversation === undefined) return undefined;
    const records = store.listEvents(conversationId);
    const timeline = projectEvents(records.map((record) => record.event));
    const events =
      typeof since === "number" && Number.isFinite(since) ? records.filter((record) => record.seq > since) : records;
    const lastSeq = records.length > 0 ? records[records.length - 1].seq : 0;
    return { conversation, events, timeline, lastSeq };
  }

  async function repairStale() {
    for (const conversation of store.listConversations()) {
      if (conversation.status !== "running") continue;
      const updated = { ...conversation, status: "idle", updatedAt: iso() };
      try {
        await store.putConversation(updated);
      } catch {
        /* 下次启动再修 */
      }
    }
  }

  function dispose() {
    for (const conversationId of [...runtimes.keys()]) killRuntime(conversationId);
    log.clearListeners();
  }

  return {
    listWorkspaces,
    addWorkspace,
    removeWorkspace,
    listConversations,
    createConversation,
    configureConversation,
    renameConversation,
    deleteConversation,
    prompt,
    cancel,
    respond,
    snapshot,
    subscribe: log.subscribe,
    repairStale,
    dispose,
  };
}
