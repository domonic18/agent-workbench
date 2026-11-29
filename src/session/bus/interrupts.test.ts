import { describe, expect, it } from "vitest";
import { checkResumeCoverage, derivePendingInterrupts, type EventLike } from "./interrupts.js";

function finishedWithInterrupt(
  interruptId: string,
  options: { answered?: boolean } = {},
): EventLike[] {
  const events: EventLike[] = [
    {
      type: "RUN_FINISHED",
      payload: {
        threadId: "console:s:u1",
        runId: "run-1",
        outcome: {
          type: "interrupt",
          interrupts: [{ id: interruptId, reason: "permission_request", message: "允许?" }],
        },
        metadata: { aw: { replyCtx: "rc-1" } },
      },
    },
  ];
  if (options.answered === true) {
    events.push({
      type: "RUN_STARTED",
      payload: {
        threadId: "console:s:u1",
        runId: "run-2",
        input: { resume: [{ interruptId, status: "resolved" }] },
      },
    });
  }
  return events;
}

describe("interrupt / resume 模型", () => {
  it("宣告后未答复的 interrupt 是未决", () => {
    const pending = derivePendingInterrupts(finishedWithInterrupt("it-1"));

    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      id: "it-1",
      reason: "permission_request",
      runId: "run-1",
      streamKey: "console:s:u1",
      replyCtx: "rc-1",
    });
  });

  it("resume 覆盖后不再是未决", () => {
    const pending = derivePendingInterrupts(finishedWithInterrupt("it-1", { answered: true }));

    expect(pending).toEqual([]);
  });

  it("成功结局的 RUN_FINISHED 不产生未决", () => {
    const pending = derivePendingInterrupts([
      {
        type: "RUN_FINISHED",
        payload: { threadId: "t", runId: "r", outcome: { type: "success" } },
      },
    ]);

    expect(pending).toEqual([]);
  });

  it("同一 id 再次宣告视为重新提出", () => {
    const events: EventLike[] = [
      ...finishedWithInterrupt("it-1", { answered: true }),
      {
        type: "RUN_FINISHED",
        payload: {
          threadId: "console:s:u1",
          runId: "run-3",
          outcome: { type: "interrupt", interrupts: [{ id: "it-1", reason: "permission_request" }] },
        },
      },
    ];

    expect(derivePendingInterrupts(events).map((item) => item.id)).toEqual(["it-1"]);
  });

  it("resume 必须覆盖全部未决 interrupt", () => {
    const pending = derivePendingInterrupts([
      ...finishedWithInterrupt("it-1"),
      {
        type: "RUN_FINISHED",
        payload: {
          threadId: "console:s:u1",
          runId: "run-2",
          outcome: { type: "interrupt", interrupts: [{ id: "it-2", reason: "permission_request" }] },
        },
      },
    ]);

    expect(checkResumeCoverage(pending, [])).toEqual({ ok: false, missing: ["it-1", "it-2"] });
    expect(
      checkResumeCoverage(pending, [{ interruptId: "it-1", status: "resolved" }]),
    ).toEqual({ ok: false, missing: ["it-2"] });
    expect(
      checkResumeCoverage(pending, [
        { interruptId: "it-1", status: "resolved" },
        { interruptId: "it-2", status: "cancelled" },
      ]),
    ).toEqual({ ok: true });
  });
});
