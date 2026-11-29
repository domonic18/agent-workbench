import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, type Db } from "../database.js";
import { appendSessionEvents, listSessionEvents } from "./session-event.js";

describe("session-event 仓储", () => {
  let db: Db;

  beforeEach(async () => {
    db = await openDatabase();
  });

  afterEach(async () => {
    await db.close();
  });

  const event = (type: string, payload: Record<string, unknown> = {}) => ({ type, payload });

  it("seq 从 1 起连号递增,流内无洞", async () => {
    const first = await appendSessionEvents(db, {
      streamKey: "console:s:u1",
      dedupeKey: "f1",
      events: [event("RUN_STARTED"), event("TEXT_MESSAGE_START")],
      createdAt: 1,
    });
    const second = await appendSessionEvents(db, {
      streamKey: "console:s:u1",
      dedupeKey: "f2",
      events: [event("RUN_FINISHED")],
      createdAt: 2,
    });

    expect(first).toEqual({ seqs: [1, 2] });
    expect(second).toEqual({ seqs: [3] });

    const rows = await listSessionEvents(db, { streamKey: "console:s:u1" });
    expect(rows.map((row) => row.seq)).toEqual([1, 2, 3]);
    expect(rows.map((row) => row.type)).toEqual([
      "RUN_STARTED",
      "TEXT_MESSAGE_START",
      "RUN_FINISHED",
    ]);
  });

  it("不同流各自从 1 起算", async () => {
    await appendSessionEvents(db, {
      streamKey: "console:s:u1",
      dedupeKey: "f1",
      events: [event("RUN_STARTED")],
      createdAt: 1,
    });
    const other = await appendSessionEvents(db, {
      streamKey: "console:s:u2",
      dedupeKey: "f1",
      events: [event("RUN_STARTED")],
      createdAt: 1,
    });

    expect(other).toEqual({ seqs: [1] });
  });

  it("重复投递同一帧不重复落库", async () => {
    const input = {
      streamKey: "console:s:u1",
      dedupeKey: "same",
      events: [event("TEXT_MESSAGE_CONTENT", { delta: "你好" })],
      createdAt: 1,
    };
    await appendSessionEvents(db, input);
    const again = await appendSessionEvents(db, input);

    expect(again).toEqual({ duplicate: true });
    const rows = await listSessionEvents(db, { streamKey: "console:s:u1" });
    expect(rows).toHaveLength(1);
  });

  it("被去重挡下时不占用 seq(后续事件不出现空洞)", async () => {
    await appendSessionEvents(db, {
      streamKey: "console:s:u1",
      dedupeKey: "f1",
      events: [event("RUN_STARTED")],
      createdAt: 1,
    });
    const duplicate = await appendSessionEvents(db, {
      streamKey: "console:s:u1",
      dedupeKey: "f1",
      events: [event("RUN_STARTED")],
      createdAt: 2,
    });
    const next = await appendSessionEvents(db, {
      streamKey: "console:s:u1",
      dedupeKey: "f2",
      events: [event("RUN_FINISHED")],
      createdAt: 3,
    });

    expect(duplicate).toEqual({ duplicate: true });
    expect(next).toEqual({ seqs: [2] });
  });

  it("afterSeq 之后补发续传事件", async () => {
    await appendSessionEvents(db, {
      streamKey: "console:s:u1",
      dedupeKey: "f1",
      events: [event("RUN_STARTED"), event("TEXT_MESSAGE_CONTENT")],
      createdAt: 1,
    });
    await appendSessionEvents(db, {
      streamKey: "console:s:u1",
      dedupeKey: "f2",
      events: [event("RUN_FINISHED")],
      createdAt: 2,
    });

    const rows = await listSessionEvents(db, { streamKey: "console:s:u1", afterSeq: 1 });
    expect(rows.map((row) => row.seq)).toEqual([2, 3]);
  });

  it("payload 原样回读(含嵌套结构)", async () => {
    await appendSessionEvents(db, {
      streamKey: "console:s:u1",
      dedupeKey: "f1",
      events: [event("ACTIVITY_SNAPSHOT", { messageId: "m1", content: { active: true } })],
      createdAt: 1,
    });

    const rows = await listSessionEvents(db, { streamKey: "console:s:u1" });
    expect(rows[0]?.payload).toMatchObject({
      messageId: "m1",
      content: { active: true },
    });
  });
});
