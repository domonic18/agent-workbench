/**
 * 会话屏的显示事实源：AG-UI 帧 → 会话视图模型的纯归约。
 *
 * 显示不走 assistant-ui 的消息层（实测结论见 arch/03 §4.11）：
 * - 它不认 user 角色——user 消息会被渲染成 assistant；
 * - MESSAGES_SNAPSHOT 只覆盖与新增、**不删**：上游撤预览再重发正文会显示两遍；
 * - reasoning 事件不落文本。
 * 而正文与过程行必须靠上游原帧类型分（`reply` 才是正文），原帧只挂在帧的首个事件上，
 * assistant-ui 的消息层拿不到。所以归约放这里，assistant-ui 只负责待批协议。
 */
export interface AgUiFrame {
  type: string;
  [key: string]: unknown;
}

/** 会话里的一条可见内容 */
export type SessionItemKind = "user" | "process" | "reply";

export interface SessionItem {
  id: string;
  kind: SessionItemKind;
  text: string;
  /** 所属轮次 */
  runId?: string;
  /** 本地已发、服务端还没回执 */
  pending?: boolean;
}

export interface SessionView {
  items: SessionItem[];
  /** 有轮次在跑 */
  running: boolean;
  /** 最近一轮 */
  runId?: string;
  /** 最近一轮以待批收尾 */
  awaiting: boolean;
}

export function emptySessionView(): SessionView {
  return { items: [], running: false, awaiting: false };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** 上游原帧类型；服务端把原帧挂在帧的首个事件上（arch/08 §4.5） */
export function rawFrameType(frame: AgUiFrame): string | undefined {
  return isRecord(frame.rawEvent) ? str(frame.rawEvent.type) : undefined;
}

/** 帧的流内游标（metadata.aw.seq） */
export function frameSeq(frame: AgUiFrame): number | undefined {
  if (!isRecord(frame.metadata)) {
    return undefined;
  }
  const aw = frame.metadata.aw;
  if (!isRecord(aw)) {
    return undefined;
  }
  return typeof aw.seq === "number" ? aw.seq : undefined;
}

/** 帧所属轮次 */
export function frameRunId(frame: AgUiFrame): string | undefined {
  return str(frame.runId);
}

/** 本地乐观消息：服务端回执到达后由 RUN_STARTED 接管 */
export function optimisticUserItem(runId: string, text: string): SessionItem {
  return { id: `pending:${runId}`, kind: "user", text, runId, pending: true };
}

/**
 * 轮次级事件：assistant-ui 运行时只吃这两个。
 * 正文与过程行不进运行时——它只负责待批协议，显示由本模块归约。
 */
export function isRunLevelFrame(frame: AgUiFrame): boolean {
  return frame.type === "RUN_STARTED" || frame.type === "RUN_FINISHED";
}

/**
 * 历史里**最后一轮**的轮次级事件（回放用）。
 *
 * 只回放**完整**的一轮（RUN_STARTED + RUN_FINISHED）：
 * - 残缺的一轮（只有 RUN_STARTED）不能回放——AG-UI 客户端校验「轮次未结束时
 *   不得再来 RUN_STARTED」，回放了残缺轮会把下一轮的真帧挡掉。
 * - 只回放最后一轮：更早的轮次只是显示用的正文；未决待批只可能出现在最后一轮
 *   （未决待批会挡住新轮，见 session/input 的判定链）。
 */
export function lastRunFrames(frames: readonly AgUiFrame[]): AgUiFrame[] {
  let started: AgUiFrame | undefined;
  let finished: AgUiFrame | undefined;
  for (const frame of frames) {
    if (frame.type === "RUN_STARTED") {
      started = frame;
      finished = undefined;
    } else if (frame.type === "RUN_FINISHED") {
      finished = frame;
    }
  }
  if (started === undefined || finished === undefined) {
    return [];
  }
  return [started, finished];
}

function upsert(items: SessionItem[], next: SessionItem, overwriteText: boolean): SessionItem[] {
  const index = items.findIndex((item) => item.id === next.id);
  const previous = index === -1 ? undefined : items[index];
  if (previous === undefined) {
    return [...items, next];
  }
  const merged: SessionItem = {
    ...previous,
    ...next,
    text: overwriteText || next.text !== "" ? next.text : previous.text,
  };
  const copy = items.slice();
  copy[index] = merged;
  return copy;
}

function reduceRunStarted(view: SessionView, frame: AgUiFrame): SessionView {
  const runId = frameRunId(frame);
  const input = isRecord(frame.input) ? frame.input : undefined;
  const messages = input !== undefined && Array.isArray(input.messages) ? input.messages : [];
  let items = view.items;
  for (const raw of messages) {
    if (!isRecord(raw)) {
      continue;
    }
    const id = str(raw.id);
    const content = str(raw.content);
    if (id === undefined || content === undefined) {
      continue;
    }
    const kind: SessionItemKind = str(raw.role) === "user" ? "user" : "reply";
    const item: SessionItem = { id, kind, text: content };
    if (runId !== undefined) {
      item.runId = runId;
    }
    items = upsert(items, item, true);
  }
  // 乐观消息由服务端消息接管
  if (runId !== undefined) {
    items = items.filter((item) => item.pending !== true || item.runId !== runId);
  }
  return { ...view, items, running: true, awaiting: false, ...(runId === undefined ? {} : { runId }) };
}

function reduceTextStart(view: SessionView, frame: AgUiFrame): SessionView {
  const id = str(frame.messageId);
  if (id === undefined) {
    return view;
  }
  const role = str(frame.role);
  const kind: SessionItemKind =
    role === "user" ? "user" : rawFrameType(frame) === "reply" ? "reply" : "process";
  return { ...view, items: upsert(view.items, { id, kind, text: "" }, false) };
}

function reduceTextContent(view: SessionView, frame: AgUiFrame): SessionView {
  const id = str(frame.messageId);
  const delta = str(frame.delta);
  if (id === undefined || delta === undefined) {
    return view;
  }
  const index = view.items.findIndex((item) => item.id === id);
  if (index === -1) {
    // 没有 START（补齐的历史里可能缺首帧）：按过程行补一条
    return { ...view, items: [...view.items, { id, kind: "process", text: delta }] };
  }
  const copy = view.items.slice();
  const previous = copy[index];
  if (previous !== undefined) {
    copy[index] = { ...previous, text: previous.text + delta };
  }
  return { ...view, items: copy };
}

/**
 * 快照整表回写：上游撤预览时用它把预览撤掉，正文随后以新消息 id 重发。
 * assistant-ui 的快照不删消息，这里要删——否则同一段正文显示两遍。
 */
function reduceSnapshot(view: SessionView, frame: AgUiFrame): SessionView {
  const messages = Array.isArray(frame.messages) ? frame.messages : [];
  const alive = new Map<string, { role: string | undefined; content: string }>();
  for (const raw of messages) {
    if (!isRecord(raw)) {
      continue;
    }
    const id = str(raw.id);
    if (id === undefined) {
      continue;
    }
    alive.set(id, { role: str(raw.role), content: str(raw.content) ?? "" });
  }
  let items = view.items.filter((item) => item.pending === true || alive.has(item.id));
  items = items.map((item) => {
    const record = alive.get(item.id);
    return record === undefined ? item : { ...item, text: record.content };
  });
  for (const [id, record] of alive) {
    if (items.some((item) => item.id === id)) {
      continue;
    }
    const kind: SessionItemKind = record.role === "user" ? "user" : "reply";
    items = [...items, { id, kind, text: record.content }];
  }
  return { ...view, items };
}

/**
 * 活动快照：上游的提问（按钮）落在活动消息上。
 * 输入态与附件不进消息流（它们是状态，不是正文）。
 */
function reduceActivity(view: SessionView, frame: AgUiFrame): SessionView {
  const id = str(frame.messageId);
  const activityType = str(frame.activityType);
  if (id === undefined || activityType !== "buttons") {
    return view;
  }
  const content = isRecord(frame.content) ? frame.content : undefined;
  const text = content === undefined ? undefined : str(content.content);
  if (text === undefined) {
    return view;
  }
  return { ...view, items: upsert(view.items, { id, kind: "process", text }, true) };
}

function reduceRunFinished(view: SessionView, frame: AgUiFrame): SessionView {
  const outcome = isRecord(frame.outcome) ? frame.outcome : undefined;
  const outcomeType = outcome === undefined ? undefined : str(outcome.type);
  return { ...view, running: false, awaiting: outcomeType === "interrupt" };
}

/** 归约一个帧 */
export function reduceFrame(view: SessionView, frame: AgUiFrame): SessionView {
  switch (frame.type) {
    case "RUN_STARTED":
      return reduceRunStarted(view, frame);
    case "TEXT_MESSAGE_START":
      return reduceTextStart(view, frame);
    case "TEXT_MESSAGE_CONTENT":
      return reduceTextContent(view, frame);
    case "MESSAGES_SNAPSHOT":
      return reduceSnapshot(view, frame);
    case "ACTIVITY_SNAPSHOT":
      return reduceActivity(view, frame);
    case "RUN_FINISHED":
      return reduceRunFinished(view, frame);
    default:
      return view;
  }
}

/** 归约一串帧（历史回放用） */
export function reduceFrames(view: SessionView, frames: readonly AgUiFrame[]): SessionView {
  return frames.reduce(reduceFrame, view);
}
