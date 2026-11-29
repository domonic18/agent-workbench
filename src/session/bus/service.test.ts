import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventType } from "@ag-ui/core";
import { openDatabase, type Db } from "../../store/database.js";
import type { CwipEvent } from "../cwip/events.js";
import { frameKey } from "./frame-key.js";
import { SessionBus } from "./service.js";
import { toWireFrame } from "./wire.js";

const STREAM = "console:s:u1";

function reply(content: string, replyCtx: string): CwipEvent {
  return {
    kind: "reply",
    agentId: "ag-1",
    sessionKey: STREAM,
    replyCtx,
    content,
    raw: { type: "reply", session_key: STREAM, reply_ctx: replyCtx, content, format: "text" },
  };
}

function typing(active: boolean, replyCtx: string): CwipEvent {
  return {
    kind: "typing",
    agentId: "ag-1",
    sessionKey: STREAM,
    replyCtx,
    active,
    raw: { type: active ? "typing_start" : "typing_stop", session_key: STREAM, reply_ctx: replyCtx },
  };
}

function permissionButtons(replyCtx: string): CwipEvent {
  return {
    kind: "buttons",
    agentId: "ag-1",
    sessionKey: STREAM,
    replyCtx,
    content: "是否允许执行工具",
    rows: [[{ Text: "允许", Data: "perm:allow" }]],
    request: { id: "perm_1", message: "是否允许执行工具", actions: { allow: "perm:allow" } },
    raw: {
      type: "buttons",
      session_key: STREAM,
      reply_ctx: replyCtx,
      content: "是否允许执行工具",
      buttons: [[{ Text: "允许", Data: "perm:allow" }]],
    },
  };
}

describe("会话事件总线", () => {
  let db: Db;
  let bus: SessionBus;

  beforeEach(async () => {
    db = await openDatabase();
    bus = new SessionBus({ db, now: () => 1_000 });
  });

  afterEach(async () => {
    await db.close();
  });

  it("一次执行只产生一份事件流,seq 严格递增无洞", async () => {
    const started = await bus.startRun({ streamKey: STREAM, origin: "web", agentId: "ag-1", message: "在吗" });
    expect(started.ok).toBe(true);
    if (!started.ok) {
      return;
    }

    await bus.ingest(reply("答复正文", started.replyCtx));
    await bus.ingest(typing(false, started.replyCtx));

    const rows = await bus.replay(STREAM);
    expect(rows.map((row) => row.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(rows.map((row) => row.type)).toEqual([
      EventType.RUN_STARTED,
      EventType.TEXT_MESSAGE_START,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_END,
      EventType.ACTIVITY_SNAPSHOT,
      EventType.RUN_FINISHED,
    ]);
  });

  it("RUN_* 事件带 threadId 与 runId", async () => {
    const started = await bus.startRun({ streamKey: STREAM, origin: "web", agentId: "ag-1", message: "在吗" });
    if (!started.ok) {
      return;
    }
    await bus.ingest(reply("答复", started.replyCtx));
    await bus.ingest(typing(false, started.replyCtx));

    const rows = await bus.replay(STREAM);
    const runStarted = rows.find((row) => row.type === EventType.RUN_STARTED);
    const runFinished = rows.find((row) => row.type === EventType.RUN_FINISHED);
    expect(runStarted?.payload.threadId).toBe(STREAM);
    expect(runStarted?.payload.runId).toBe(started.runId);
    expect(runFinished?.payload.threadId).toBe(STREAM);
    expect(runFinished?.payload.runId).toBe(started.runId);
  });

  it("重复投递同一帧不重复落库", async () => {
    const started = await bus.startRun({ streamKey: STREAM, origin: "web", agentId: "ag-1", message: "在吗" });
    if (!started.ok) {
      return;
    }
    const frame = reply("答复正文", started.replyCtx);

    await bus.ingest(frame);
    await bus.ingest(frame);

    const rows = await bus.replay(STREAM);
    expect(rows.filter((row) => row.type === EventType.TEXT_MESSAGE_CONTENT)).toHaveLength(1);
    expect(rows.map((row) => row.seq)).toEqual([1, 2, 3, 4]);
  });

  it("上游断开且无终态时不补 RUN_FINISHED(截断流)", async () => {
    const started = await bus.startRun({ streamKey: STREAM, origin: "web", agentId: "ag-1", message: "在吗" });
    if (!started.ok) {
      return;
    }
    await bus.ingest(reply("半句", started.replyCtx));
    await bus.ingest({ kind: "disconnected", agentId: "ag-1", reason: "closed" });

    const rows = await bus.replay(STREAM);
    expect(rows.some((row) => row.type === EventType.RUN_FINISHED)).toBe(false);
    expect(bus.runStatus(STREAM, started.runId)).toBe("truncated");
  });

  it("权限待批以 interrupt 结局收尾,并留下未决项", async () => {
    const started = await bus.startRun({ streamKey: STREAM, origin: "web", agentId: "ag-1", message: "动手" });
    if (!started.ok) {
      return;
    }
    await bus.ingest(permissionButtons(started.replyCtx));

    const rows = await bus.replay(STREAM);
    const finished = rows.find((row) => row.type === EventType.RUN_FINISHED);
    expect(finished?.payload.outcome).toMatchObject({
      type: "interrupt",
      interrupts: [{ reason: "permission_request" }],
    });

    const pending = await bus.pendingInterrupts(STREAM);
    expect(pending.map((item) => item.id)).toEqual([`${started.runId}:perm_1`]);
  });

  it("未覆盖未决 interrupt 的 resume 被拒(不开轮)", async () => {
    const started = await bus.startRun({ streamKey: STREAM, origin: "web", agentId: "ag-1", message: "动手" });
    if (!started.ok) {
      return;
    }
    await bus.ingest(permissionButtons(started.replyCtx));
    const before = (await bus.replay(STREAM)).length;

    const rejected = await bus.startRun({ streamKey: STREAM, origin: "web", agentId: "ag-1", message: "继续" });
    expect(rejected.ok).toBe(false);
    if (rejected.ok) {
      return;
    }
    expect(rejected.missing).toEqual([`${started.runId}:perm_1`]);
    expect((await bus.replay(STREAM)).length).toBe(before);
  });

  it("覆盖未决 interrupt 的 resume 开新轮并把答复带进 input.resume", async () => {
    const started = await bus.startRun({ streamKey: STREAM, origin: "web", agentId: "ag-1", message: "动手" });
    if (!started.ok) {
      return;
    }
    await bus.ingest(permissionButtons(started.replyCtx));

    const resumed = await bus.startRun({
      streamKey: STREAM,
      origin: "web",
      agentId: "ag-1",
      resume: [{ interruptId: `${started.runId}:perm_1`, status: "resolved", payload: { decision: "allow" } }],
    });
    expect(resumed.ok).toBe(true);
    if (!resumed.ok) {
      return;
    }
    expect(resumed.runId).not.toBe(started.runId);

    const rows = await bus.replay(STREAM);
    const runStarted = rows.filter((row) => row.type === EventType.RUN_STARTED).at(-1);
    const input = runStarted?.payload.input as { resume?: unknown[] };
    expect(input.resume).toEqual([
      { interruptId: `${started.runId}:perm_1`, status: "resolved", payload: { decision: "allow" } },
    ]);
    expect(await bus.pendingInterrupts(STREAM)).toEqual([]);
  });

  it("订阅者收到落库事件,帧里带 seq 游标", async () => {
    const seen: number[] = [];
    const unsubscribe = bus.subscribe(STREAM, (row) => seen.push(row.seq));

    const started = await bus.startRun({ streamKey: STREAM, origin: "web", agentId: "ag-1", message: "在吗" });
    if (!started.ok) {
      return;
    }
    await bus.ingest(reply("答复", started.replyCtx));
    unsubscribe();
    await bus.ingest(typing(false, started.replyCtx));

    expect(seen).toEqual([1, 2, 3, 4]);
    const rows = await bus.replay(STREAM);
    const frame = toWireFrame(rows[1]!);
    expect(frame.metadata).toMatchObject({ aw: { seq: 2, streamKey: STREAM } });
  });

  it("没有预开轮时:typing_start 开轮,typing_stop 收尾", async () => {
    await bus.ingest(typing(true, "rc-9"));
    await bus.ingest(typing(false, "rc-9"));

    const rows = await bus.replay(STREAM);
    expect(rows.map((row) => row.type)).toEqual([
      EventType.RUN_STARTED,
      EventType.ACTIVITY_SNAPSHOT,
      EventType.ACTIVITY_SNAPSHOT,
      EventType.RUN_FINISHED,
    ]);
  });

  it("去重键与原帧的字段顺序无关", () => {
    const first = frameKey({
      raw: { type: "reply", session_key: STREAM, content: "x", format: "text" },
    });
    const second = frameKey({
      raw: { format: "text", content: "x", session_key: STREAM, type: "reply" },
    });
    expect(first).toBe(second);
    expect(
      frameKey({ raw: { type: "reply", session_key: STREAM, content: "y", format: "text" } }),
    ).not.toBe(first);
  });

  it("续传按 afterSeq 补发缺口", async () => {
    const started = await bus.startRun({ streamKey: STREAM, origin: "web", agentId: "ag-1", message: "在吗" });
    if (!started.ok) {
      return;
    }
    await bus.ingest(reply("答复", started.replyCtx));

    const rows = await bus.replay(STREAM, 1);
    expect(rows.map((row) => row.seq)).toEqual([2, 3, 4]);
  });
});
