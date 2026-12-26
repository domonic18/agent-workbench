import { randomUUID } from "node:crypto";
import { createBackoff } from "./backoff.js";
import { normalizeConfig } from "./config.js";
import { evaluateGates } from "./gates.js";
import { normalizeError, normalizeItemInput } from "./prompt.js";
import { resolveSessionActivity } from "./session-activity.js";
import { HOLD_REASONS } from "./store-records.js";

export const AGENTS_UNAVAILABLE = "外部 Agent 服务（aw-plugin-agents）未就绪";

export function createDispatchManager({
  store,
  getAgents,
  config,
  probeDirty,
  sampleSessions,
  now = () => Date.now(),
  newId = () => randomUUID(),
  warn = () => {},
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
}) {
  const cfg = normalizeConfig(config);
  const backoff = createBackoff({ rounds: cfg.backoffRounds, backoffMs: cfg.backoffMs });
  const subscribers = new Map();
  let prevSample;
  let round = null;
  let timer;
  let started = false;

  function iso() {
    return new Date(now()).toISOString();
  }

  function currentAgents() {
    try {
      const agents = getAgents();
      return agents === undefined || agents === null ? undefined : agents;
    } catch {
      return undefined;
    }
  }

  async function saveItem(updated) {
    try {
      await store.putItem(updated);
      return true;
    } catch {
      warn("工作项写入存储失败", { id: updated.id });
      return false;
    }
  }

  function clearHold(record) {
    const copy = { ...record };
    delete copy.holdReason;
    delete copy.heldAt;
    return copy;
  }

  function releaseSubscription(conversationId) {
    const unsubscribe = subscribers.get(conversationId);
    if (unsubscribe === undefined) return;
    subscribers.delete(conversationId);
    try {
      unsubscribe();
    } catch {
      /* 订阅方已断开 */
    }
  }

  function listItems() {
    return store.listItems();
  }

  async function addItem(input) {
    const normalized = normalizeItemInput(input);
    if (normalized.error !== undefined) return { ok: false, error: normalized.error };
    const agents = currentAgents();
    if (agents === undefined) return { ok: false, error: AGENTS_UNAVAILABLE };
    let workspaces;
    try {
      workspaces = await agents.listWorkspaces();
    } catch {
      return { ok: false, error: "工作区列表读取失败" };
    }
    if (!workspaces.some((workspace) => workspace.id === normalized.value.workspaceId)) {
      return { ok: false, error: "工作区不存在", notFound: true };
    }
    const at = iso();
    const item = { id: newId(), ...normalized.value, state: "pending", createdAt: at, updatedAt: at };
    try {
      await store.putItem(item);
    } catch {
      return { ok: false, error: "工作项写入失败" };
    }
    return { ok: true, item };
  }

  async function cancelItem(id) {
    if (typeof id !== "string" || id.length === 0) return { ok: false, error: "缺少 id" };
    const item = store.getItem(id);
    if (item === undefined) return { ok: false, error: "工作项不存在", notFound: true };
    if (item.state === "cancelled") return { ok: true };
    if (item.state !== "pending" && item.state !== "running") return { ok: false, error: "工作项已结束" };
    const updated = { ...clearHold(item), state: "cancelled", updatedAt: iso() };
    if (!(await saveItem(updated))) return { ok: false, error: "工作项写入失败" };
    if (item.conversationId !== undefined) releaseSubscription(item.conversationId);
    if (item.state === "running" && item.conversationId !== undefined) {
      const agents = currentAgents();
      if (agents !== undefined) {
        try {
          await agents.cancel(item.conversationId);
        } catch {
          /* 对话可能已结束 */
        }
      }
    }
    return { ok: true };
  }

  async function holdItem(item, reason) {
    if (item.holdReason === reason && item.heldAt !== undefined) return;
    const at = iso();
    await saveItem({ ...item, holdReason: reason, heldAt: at, updatedAt: at });
  }

  async function failItem(item, error) {
    const updated = { ...clearHold(item), state: "failed", error: normalizeError(error), updatedAt: iso() };
    await saveItem(updated);
  }

  function settleTurn(runtime, event) {
    if (runtime.settled) return;
    runtime.settled = true;
    releaseSubscription(runtime.conversationId);
    const current = store.getItem(runtime.itemId);
    if (current === undefined || current.state !== "running") return;
    const ok = event.status === "ok";
    const updated = { ...current, state: ok ? "done" : "failed", updatedAt: iso() };
    if (!ok) updated.error = normalizeError(`回合结束：${typeof event.status === "string" ? event.status : "error"}`);
    saveItem(updated);
  }

  async function startItem(item, ctx) {
    const created = await ctx.agents.createConversation({ workspaceId: item.workspaceId, agentId: item.agentId });
    if (!created.ok) {
      await failItem(item, created.error ?? "创建对话失败");
      return "failed";
    }
    const conversationId = created.conversation.id;
    const updated = { ...clearHold(item), state: "running", conversationId, updatedAt: iso() };
    if (!(await saveItem(updated))) return "failed";
    ctx.running.push(created.conversation);
    const runtime = { itemId: item.id, conversationId, settled: false };
    let unsubscribe;
    try {
      unsubscribe = await ctx.agents.subscribe(conversationId, (payload) => {
        if (payload?.kind !== "event" || payload.event?.type !== "turn-end") return;
        settleTurn(runtime, payload.event);
      });
    } catch {
      await failItem(updated, "订阅对话事件失败");
      return "failed";
    }
    subscribers.set(conversationId, unsubscribe);
    const prompted = await ctx.agents.prompt(conversationId, item.prompt);
    if (!prompted.ok) {
      releaseSubscription(conversationId);
      await failItem(updated, prompted.error ?? "发送消息失败");
      return "failed";
    }
    return "dispatched";
  }

  async function processItem(item, ctx) {
    if (!backoff.eligible(item.agentId, ctx.nowMs)) return "skipped";
    const workspace = ctx.workspaces.find((candidate) => candidate.id === item.workspaceId);
    if (workspace === undefined) {
      await failItem(item, "工作区不存在");
      return "failed";
    }
    const outcome = await evaluateGates(
      {
        runningConversations: ctx.running,
        activity: ctx.activity,
        probeDirty,
        maxMachineSessions: cfg.maxMachineSessions,
        timeoutMs: cfg.gitTimeoutMs,
        warn,
      },
      { agentId: item.agentId, workspaceId: item.workspaceId, cwd: workspace.path },
    );
    if (outcome === "busy") return "skipped";
    if (HOLD_REASONS.includes(outcome)) {
      await holdItem(item, outcome);
      backoff.recordBlocked(item.agentId, ctx.nowMs);
      return "held";
    }
    if (outcome === "machine_limit") {
      backoff.recordBlocked(item.agentId, ctx.nowMs);
      return "held";
    }
    backoff.recordIdle(item.agentId);
    return startItem(item, ctx);
  }

  async function executeRound() {
    const agents = currentAgents();
    if (agents === undefined) return { ok: false, error: AGENTS_UNAVAILABLE };
    const nowMs = now();
    let sample;
    try {
      sample = sampleSessions();
    } catch {
      sample = new Map();
    }
    const activity = resolveSessionActivity(prevSample, sample, nowMs, cfg.busySessionWindowMs);
    prevSample = sample;
    const allItems = store.listItems();
    const pendingItems = allItems.filter((item) => item.state === "pending");
    const pendingAgents = new Set(pendingItems.map((item) => item.agentId));
    for (const item of allItems) {
      if (!pendingAgents.has(item.agentId)) backoff.recordIdle(item.agentId);
    }
    const summary = { ok: true, dispatched: 0, held: 0, failed: 0, skipped: 0 };
    if (pendingItems.length === 0) return summary;
    let workspaces;
    let running;
    try {
      workspaces = await agents.listWorkspaces();
      running = (await agents.listConversations()).filter((conversation) => conversation.status === "running");
    } catch {
      return { ok: false, error: "外部 Agent 状态读取失败" };
    }
    const ctx = { agents, workspaces, running, activity, nowMs };
    for (const item of pendingItems) {
      const current = store.getItem(item.id);
      if (current === undefined || current.state !== "pending") {
        summary.skipped += 1;
        continue;
      }
      let result;
      try {
        result = await processItem(current, ctx);
      } catch (error) {
        warn("派工轮处理工作项失败", {
          id: current.id,
          error: error instanceof Error ? error.message : String(error),
        });
        result = "failed";
      }
      if (result === "dispatched") summary.dispatched += 1;
      else if (result === "held") summary.held += 1;
      else if (result === "failed") summary.failed += 1;
      else summary.skipped += 1;
    }
    return summary;
  }

  function runRound() {
    if (round !== null) return round;
    round = executeRound().finally(() => {
      round = null;
    });
    return round;
  }

  function start() {
    if (started) return;
    started = true;
    runRound().catch(() => undefined);
    timer = setIntervalFn(() => {
      runRound().catch(() => undefined);
    }, cfg.tickMs);
    timer?.unref?.();
  }

  function stop() {
    started = false;
    if (timer !== undefined) {
      clearIntervalFn(timer);
      timer = undefined;
    }
  }

  function dispose() {
    stop();
    for (const conversationId of [...subscribers.keys()]) releaseSubscription(conversationId);
  }

  return { listItems, addItem, cancelItem, runRound, start, stop, dispose };
}
