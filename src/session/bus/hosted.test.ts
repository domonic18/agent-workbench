import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventType } from "@ag-ui/core";
import type { HostedEvent, HostedFrame } from "../../shared/hosted-wire.js";
import { openDatabase, type Db } from "../../store/database.js";
import { SessionBus } from "./service.js";

const STREAM = "console:web-ag_1:admin";

function frame(
  seq: number,
  event: HostedEvent,
  overrides: { run_id?: string; reply_ctx?: string; raw?: unknown } = {},
): HostedFrame {
  return {
    run_id: overrides.run_id ?? "run_1",
    reply_ctx: overrides.reply_ctx ?? "rc_1",
    seq,
    event,
    ...(overrides.raw === undefined ? {} : { raw: overrides.raw }),
  };
}

describe("会话事件总线的宿主帧入口", () => {
  let db: Db;
  let bus: SessionBus;

  beforeEach(async () => {
    db = await openDatabase();
    bus = new SessionBus({ db, now: () => 1_000 });
  });

  afterEach(async () => {
    await db.close();
  });

  function ingest(frames: HostedFrame[]) {
    return bus.ingestHosted({ agentId: "ag_1", streamKey: STREAM, frames });
  }

  it("逐帧映射落库并收轮；重投同一帧按 host:<run>:<seq> 跳重", async () => {
    const frames = [
      frame(0, { kind: "text_delta", text: "你" }),
      frame(1, { kind: "tool_call_start", call_id: "call_1", name: "Bash" }),
      frame(2, { kind: "tool_call_end", call_id: "call_1" }),
      frame(3, { kind: "turn_outcome", outcome: "success" }),
    ];
    expect(await ingest(frames)).toEqual({ ingested: 4, ignored: 0 });

    const rows = await bus.replay(STREAM);
    expect(rows.map((row) => row.type)).toEqual([
      EventType.TEXT_MESSAGE_START,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_END,
      EventType.TOOL_CALL_START,
      EventType.TOOL_CALL_END,
      EventType.RUN_FINISHED,
    ]);
    expect(rows.map((row) => row.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(rows.at(-1)!.payload).toMatchObject({
      threadId: STREAM,
      runId: "run_1",
      outcome: { type: "success" },
    });
    expect(bus.runStatus(STREAM, "run_1")).toBe("finished");

    expect(await ingest(frames)).toEqual({ ingested: 0, ignored: 4 });
    expect(await bus.replay(STREAM)).toHaveLength(6);
  });

  it("原帧只挂该帧首个事件", async () => {
    await ingest([
      frame(0, { kind: "text_delta", text: "你" }, { raw: { type: "assistant", n: 1 } }),
      frame(1, { kind: "turn_outcome", outcome: "success" }, { raw: { type: "result" } }),
    ]);
    const rows = await bus.replay(STREAM);
    const rawEvents = rows.map((row) => row.payload.rawEvent);
    expect(rows[0]!.payload.rawEvent).toEqual({ type: "assistant", n: 1 });
    // text_delta 帧两个事件只有首个带原帧
    expect(rows[1]!.payload.rawEvent).toBeUndefined();
    // 终态帧先收开着的过程段(原帧挂该帧首个事件 TEXT_MESSAGE_END),RUN_FINISHED 不带
    expect(rows.at(-2)!.type).toBe(EventType.TEXT_MESSAGE_END);
    expect(rows.at(-2)!.payload.rawEvent).toEqual({ type: "result" });
    expect(rows.at(-1)!.type).toBe(EventType.RUN_FINISHED);
    expect(rows.at(-1)!.payload.rawEvent).toBeUndefined();
    expect(rawEvents.filter((raw) => raw !== undefined)).toHaveLength(2);
  });

  it("approval_request 以 interrupt 结局收轮并进待批；收尾后到的帧忽略", async () => {
    const result = await ingest([
      frame(0, {
        kind: "approval_request",
        request_id: "req_1",
        title: "Bash 需要授权",
        detail: "执行命令",
        call_id: "call_1",
      }),
    ]);
    expect(result).toEqual({ ingested: 1, ignored: 0 });

    const rows = await bus.replay(STREAM);
    expect(rows.at(-1)!.payload.outcome).toMatchObject({
      type: "interrupt",
      interrupts: [{ id: "run_1:req_1", reason: "permission_request" }],
    });
    const pending = await bus.pendingInterrupts(STREAM);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      id: "run_1:req_1",
      runId: "run_1",
      streamKey: STREAM,
      replyCtx: "rc_1",
    });

    const rejected = await bus.startRun({
      streamKey: STREAM,
      origin: "web",
      agentId: "ag_1",
      message: "继续",
    });
    expect(rejected.ok).toBe(false);
    if (rejected.ok) {
      return;
    }
    expect(rejected.missing).toEqual(["run_1:req_1"]);

    expect(await ingest([frame(1, { kind: "text_delta", text: "多余" })])).toEqual({
      ingested: 0,
      ignored: 1,
    });
    expect(await bus.replay(STREAM)).toHaveLength(rows.length);
  });

  it("截断的轮次不再收帧；不补 RUN_FINISHED", async () => {
    await ingest([frame(0, { kind: "text_delta", text: "半截" }, { run_id: "run_x" })]);
    bus.markTruncated(STREAM, "run_x");

    expect(
      await ingest([frame(1, { kind: "turn_outcome", outcome: "success" }, { run_id: "run_x" })]),
    ).toEqual({ ingested: 0, ignored: 1 });
    const rows = await bus.replay(STREAM);
    expect(rows.some((row) => row.type === EventType.RUN_FINISHED)).toBe(false);
    expect(bus.runStatus(STREAM, "run_x")).toBe("truncated");
  });

  it("控制台重启后内存无该轮：登记占位轮续写事件", async () => {
    const fresh = new SessionBus({ db, now: () => 2_000 });
    const result = await fresh.ingestHosted({
      agentId: "ag_1",
      streamKey: STREAM,
      frames: [frame(1, { kind: "turn_outcome", outcome: "success" }, { reply_ctx: "rc_9" })],
    });
    expect(result).toEqual({ ingested: 1, ignored: 0 });
    expect(fresh.runStatus(STREAM, "run_1")).toBe("finished");
    const rows = await fresh.replay(STREAM);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload).toMatchObject({
      threadId: STREAM,
      runId: "run_1",
      metadata: { aw: { replyCtx: "rc_9" } },
    });
  });

  it("error 结局落 success 终态，取消结局为 cancelled", async () => {
    await ingest([
      frame(0, { kind: "turn_outcome", outcome: "error", error: "网关超时" }, { run_id: "run_e" }),
      frame(1, { kind: "turn_outcome", outcome: "cancelled" }, { run_id: "run_c" }),
    ]);
    const finished = (await bus.replay(STREAM)).filter(
      (row) => row.type === EventType.RUN_FINISHED,
    );
    expect(finished.map((row) => row.payload.outcome)).toEqual([
      { type: "success" },
      { type: "cancelled" },
    ]);
  });

  it("空帧批不入库", async () => {
    expect(await ingest([])).toEqual({ ingested: 0, ignored: 0 });
    expect(await bus.replay(STREAM)).toEqual([]);
  });
});
