import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, type Db } from "../../store/database.js";
import { listSessionEvents } from "../../store/repositories/session-event.js";
import { SessionBus } from "../bus/service.js";
import { MirrorAssembler } from "./assemble.js";

const STREAM = "feishu:oc_chat1:ou_me";
const AGENT = "ag-1";

function types(rows: { type: string }[]): string[] {
  return rows.map((row) => row.type);
}

describe("镜像装配", () => {
  let db: Db;
  let bus: SessionBus;
  let assembler: MirrorAssembler;
  let now: number;

  beforeEach(async () => {
    db = await openDatabase();
    now = 1_000_000;
    bus = new SessionBus({ db, now: () => now });
    assembler = new MirrorAssembler({
      bus,
      now: () => now,
      attachmentGraceMs: 8_000,
      injectionTimeoutMs: 60_000,
    });
  });

  afterEach(async () => {
    await db.close();
  });

  function advance(ms: number): void {
    now += ms;
  }

  async function frames(): Promise<{ seq: number; type: string; payload: Record<string, unknown> }[]> {
    const rows = await listSessionEvents(db, { streamKey: STREAM });
    return rows.map((row) => ({ seq: row.seq, type: row.type, payload: row.payload }));
  }

  it("user 条目开轮带用户文本，assistant 落正文，宽限窗口后收轮", async () => {
    await assembler.acceptEntry({
      streamKey: STREAM,
      agentId: AGENT,
      fingerprint: "f1",
      entry: { role: "user", content: "在吗", timestamp: "2026-11-30T10:00:00+08:00" },
    });
    await assembler.acceptEntry({
      streamKey: STREAM,
      agentId: AGENT,
      fingerprint: "f2",
      entry: { role: "assistant", content: "在的", timestamp: "2026-11-30T10:00:05+08:00" },
    });
    // 宽限窗口内：还没收轮
    advance(5_000);
    await assembler.tick();
    expect(types(await frames())).toEqual([
      "RUN_STARTED",
      "TEXT_MESSAGE_START",
      "TEXT_MESSAGE_CONTENT",
      "TEXT_MESSAGE_END",
    ]);

    advance(4_000);
    await assembler.tick();
    expect(types(await frames())).toEqual([
      "RUN_STARTED",
      "TEXT_MESSAGE_START",
      "TEXT_MESSAGE_CONTENT",
      "TEXT_MESSAGE_END",
      "RUN_FINISHED",
    ]);

    const started = (await frames())[0]!;
    const input = started.payload.input as { messages: { role: string; content: string }[] };
    expect(input.messages).toEqual([{ id: expect.any(String), role: "user", content: "在吗" }]);
    const finished = (await frames()).at(-1)!.payload;
    expect(finished.outcome).toEqual({ type: "success" });
    // 镜像帧不带原帧：扇出没有可认的 reply 类型，不会把内容复读回飞书
    for (const frame of await frames()) {
      expect(frame.payload.rawEvent).toBeUndefined();
    }
  });

  it("控制台注入的轮不重开：镜像 user 条目被跳过，答复续写同一轮", async () => {
    // 与注入链同构：先本地开轮（RUN_STARTED 带回显文本），再登记注入轮
    const started = await bus.startRun({ streamKey: STREAM, origin: "web", agentId: AGENT, message: "帮我看下" });
    if (!started.ok) {
      throw new Error(started.error);
    }
    assembler.beginInjectedTurn(STREAM, started.runId);
    await assembler.acceptEntry({
      streamKey: STREAM,
      agentId: AGENT,
      fingerprint: "f1",
      entry: { role: "user", content: "帮我看下", timestamp: "2026-11-30T10:00:00+08:00" },
    });
    await assembler.acceptEntry({
      streamKey: STREAM,
      agentId: AGENT,
      fingerprint: "f2",
      entry: { role: "assistant", content: "看完了", timestamp: "2026-11-30T10:00:10+08:00" },
    });
    const rows = await frames();
    // 镜像没有重开轮：全程只有本地开轮那一次 RUN_STARTED，答复续在同一轮
    expect(types(rows)).toEqual([
      "RUN_STARTED",
      "TEXT_MESSAGE_START",
      "TEXT_MESSAGE_CONTENT",
      "TEXT_MESSAGE_END",
    ]);
    const input = rows[0]!.payload.input as { messages: { role: string; content: string }[] };
    expect(input.messages).toEqual([{ id: expect.any(String), role: "user", content: "帮我看下" }]);
    expect(bus.runStatus(STREAM, started.runId)).toBe("open");
  });

  it("注入后超时无答复按截断收口，不补 RUN_FINISHED", async () => {
    const started = await bus.startRun({ streamKey: STREAM, origin: "web", agentId: AGENT, message: "查一下" });
    if (!started.ok) {
      throw new Error(started.error);
    }
    assembler.beginInjectedTurn(STREAM, started.runId);
    advance(61_000);
    await assembler.tick();
    // 截断不补终态：库里只有开轮那一帧
    expect(types(await frames())).toEqual(["RUN_STARTED"]);
    expect(bus.runStatus(STREAM, started.runId)).toBe("truncated");
  });

  it("多段 assistant 落多条 TEXT 消息；同一指纹重投不重复", async () => {
    await assembler.acceptEntry({
      streamKey: STREAM,
      agentId: AGENT,
      fingerprint: "f1",
      entry: { role: "user", content: "讲讲", timestamp: "2026-11-30T10:00:00+08:00" },
    });
    await assembler.acceptEntry({
      streamKey: STREAM,
      agentId: AGENT,
      fingerprint: "f2",
      entry: { role: "assistant", content: "第一段", timestamp: "2026-11-30T10:00:05+08:00" },
    });
    await assembler.acceptEntry({
      streamKey: STREAM,
      agentId: AGENT,
      fingerprint: "f3",
      entry: { role: "assistant", content: "第二段", timestamp: "2026-11-30T10:00:09+08:00" },
    });
    advance(10_000);
    await assembler.tick();
    const ids = (await frames())
      .filter((row) => row.type === "TEXT_MESSAGE_START")
      .map((row) => row.payload.messageId);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);

    // 重投同一指纹：事件层按 dedupeKey 去重，不产生新帧
    const before = (await frames()).length;
    await assembler.acceptEntry({
      streamKey: STREAM,
      agentId: AGENT,
      fingerprint: "f2",
      entry: { role: "assistant", content: "第一段", timestamp: "2026-11-30T10:00:05+08:00" },
    });
    expect((await frames()).length).toBe(before);
  });

  it("附件先于正文到达时攒着，轮开了再补进那一轮", async () => {
    await assembler.acceptAttachment({
      streamKey: STREAM,
      agentId: AGENT,
      attachment: {
        messageId: "om_1",
        createdAt: now,
        content: {
          kind: "image",
          fileName: "a.png",
          mimeType: "image/png",
          url: `/api/sessions/${STREAM}/attachments/om_1`,
          size: 3,
        },
      },
    });
    // 还没有轮：帧没落
    expect(await frames()).toEqual([]);

    await assembler.acceptEntry({
      streamKey: STREAM,
      agentId: AGENT,
      fingerprint: "f1",
      entry: { role: "user", content: "看图", timestamp: "2026-11-30T10:00:00+08:00" },
    });
    await assembler.acceptEntry({
      streamKey: STREAM,
      agentId: AGENT,
      fingerprint: "f2",
      entry: { role: "assistant", content: "图上是个方块", timestamp: "2026-11-30T10:00:05+08:00" },
    });
    advance(10_000);
    await assembler.tick();
    const rows = await frames();
    const activity = rows.find((row) => row.type === "ACTIVITY_SNAPSHOT");
    expect(activity).toBeDefined();
    expect(activity!.payload.activityType).toBe("attachment");
    expect(activity!.payload.content).toMatchObject({ kind: "image", fileName: "a.png" });
    // 附件帧在正文之后、收轮之前
    expect(activity!.seq).toBeLessThan(rows.at(-1)!.seq);
    expect(rows.at(-1)!.type).toBe("RUN_FINISHED");
  });

  it("下一个 user 条目把带正文的旧轮收掉再开新轮", async () => {
    await assembler.acceptEntry({
      streamKey: STREAM,
      agentId: AGENT,
      fingerprint: "f1",
      entry: { role: "user", content: "第一问", timestamp: "2026-11-30T10:00:00+08:00" },
    });
    await assembler.acceptEntry({
      streamKey: STREAM,
      agentId: AGENT,
      fingerprint: "f2",
      entry: { role: "assistant", content: "第一答", timestamp: "2026-11-30T10:00:05+08:00" },
    });
    await assembler.acceptEntry({
      streamKey: STREAM,
      agentId: AGENT,
      fingerprint: "f3",
      entry: { role: "user", content: "第二问", timestamp: "2026-11-30T10:01:00+08:00" },
    });
    const rows = await frames();
    const starts = rows.filter((row) => row.type === "RUN_STARTED");
    expect(starts).toHaveLength(2);
    // 第一轮已收尾，第二轮才开：满足「轮次未结束不得再来 RUN_STARTED」
    expect(rows.findIndex((row) => row.type === "RUN_FINISHED")).toBeLessThan(
      rows.findIndex((row) => row.type === "RUN_STARTED" && row.seq > starts[0]!.seq),
    );
  });

  it("镜像中途接入（没有 user 条目）懒开轮接正文", async () => {
    await assembler.acceptEntry({
      streamKey: STREAM,
      agentId: AGENT,
      fingerprint: "f2",
      entry: { role: "assistant", content: "答复", timestamp: "2026-11-30T10:00:05+08:00" },
    });
    advance(10_000);
    await assembler.tick();
    const rows = await frames();
    expect(types(rows)).toEqual([
      "RUN_STARTED",
      "TEXT_MESSAGE_START",
      "TEXT_MESSAGE_CONTENT",
      "TEXT_MESSAGE_END",
      "RUN_FINISHED",
    ]);
    const input = rows[0]!.payload.input as { messages: unknown[] };
    expect(input.messages).toEqual([]);
  });
});
