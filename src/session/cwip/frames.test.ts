import { afterEach, describe, expect, it, vi } from "vitest";
import type { WebSocket } from "ws";
import type { CwipEvent } from "./events.js";
import { CWIP_CAPABILITY_NAMES } from "./protocol.js";
import { connectRegistered, nextFrame, startHarness, TOKEN } from "./test-support.js";

describe("CWIP 网关 · 帧分发与出站注入", () => {
  const opened: WebSocket[] = [];
  const harnesses: { close: () => Promise<void> }[] = [];

  afterEach(async () => {
    for (const socket of opened.splice(0)) {
      socket.close();
    }
    for (const harness of harnesses.splice(0)) {
      await harness.close();
    }
  });

  it("preview_start 立即回 preview_ack,并带上网关生成的 preview_handle", async () => {
    const harness = await startHarness();
    harnesses.push(harness);
    const socket = await connectRegistered(harness.url, TOKEN);
    opened.push(socket);

    const previewAckPromise = nextFrame(socket);
    socket.send(
      JSON.stringify({
        type: "preview_start",
        session_key: "cw:spike-1",
        ref_id: "r1",
        reply_ctx: "rc-1",
        content: "草稿",
      }),
    );
    const previewAck = await previewAckPromise;

    expect(previewAck.type).toBe("preview_ack");
    expect(previewAck.ref_id).toBe("r1");
    expect(previewAck.preview_handle).toEqual(expect.any(String));

    const started = harness.events.find((event) => event.kind === "preview_started");
    expect(started).toBeDefined();
    expect(started?.kind === "preview_started" && started.previewHandle).toBe(
      previewAck.preview_handle,
    );
  });

  it("权限待批帧产出待批事件,id 稳定", async () => {
    const harness = await startHarness();
    harnesses.push(harness);
    const socket = await connectRegistered(harness.url, TOKEN);
    opened.push(socket);

    const buttons = {
      type: "buttons",
      session_key: "cw:spike-1",
      reply_ctx: "rc-1",
      content: "是否允许执行工具",
      buttons: [[{ Text: "允许", Data: "perm:allow" }]],
    };
    socket.send(JSON.stringify(buttons));
    socket.send(JSON.stringify(buttons));

    await vi.waitFor(() => {
      expect(harness.events.filter((event) => event.kind === "buttons")).toHaveLength(2);
    });
    const [first, second] = harness.events.filter(
      (event): event is Extract<CwipEvent, { kind: "buttons" }> => event.kind === "buttons",
    );
    expect(first?.request?.id).toBe(second?.request?.id);
    expect(first?.request?.actions.allow).toBe("perm:allow");
    expect(first?.rows).toEqual([[{ Text: "允许", Data: "perm:allow" }]]);
  });

  it("少声明 buttons 时待批帧认不出来(降级为无待批)", async () => {
    const harness = await startHarness({
      capabilities: CWIP_CAPABILITY_NAMES.filter((name) => name !== "buttons"),
    });
    harnesses.push(harness);
    const socket = await connectRegistered(harness.url, TOKEN);
    opened.push(socket);

    socket.send(
      JSON.stringify({
        type: "buttons",
        session_key: "cw:spike-1",
        content: "是否允许执行工具",
        buttons: [[{ Text: "允许", Data: "perm:allow" }]],
      }),
    );
    socket.send(
      JSON.stringify({ type: "reply", session_key: "cw:spike-1", content: "完成", format: "text" }),
    );

    await vi.waitFor(() => {
      expect(harness.events.some((event) => event.kind === "reply")).toBe(true);
    });
    expect(harness.events.some((event) => event.kind === "buttons")).toBe(false);
  });

  it("少声明 preview 时预览帧不回 preview_ack", async () => {
    const harness = await startHarness({
      capabilities: CWIP_CAPABILITY_NAMES.filter((name) => name !== "preview"),
    });
    harnesses.push(harness);
    const socket = await connectRegistered(harness.url, TOKEN);
    opened.push(socket);

    socket.send(
      JSON.stringify({
        type: "preview_start",
        session_key: "cw:spike-1",
        ref_id: "r1",
        content: "草稿",
      }),
    );

    await vi.waitFor(() => {
      expect(harness.events.length).toBeGreaterThan(0);
    });
    expect(harness.events.some((event) => event.kind === "preview_started")).toBe(false);
  });

  it("注入的 message 帧 session_key 原样透传", async () => {
    const harness = await startHarness();
    harnesses.push(harness);
    const socket = await connectRegistered(harness.url, TOKEN);
    opened.push(socket);

    const messagePromise = nextFrame(socket);
    const sent = harness.gateway.injectMessage({
      agentId: "ag-1",
      sessionKey: "cw:spike-1",
      content: "来自 Web 的一句",
    });
    expect(sent).toBe(true);
    const message = await messagePromise;

    expect(message.type).toBe("message");
    expect(message.session_key).toBe("cw:spike-1");
    expect(message.content).toBe("来自 Web 的一句");
  });

  it("注入时必带 reply_ctx:上游不附时拿 session_key 顶替,多次注入就分不清", async () => {
    const harness = await startHarness();
    harnesses.push(harness);
    const socket = await connectRegistered(harness.url, TOKEN);
    opened.push(socket);

    const firstPromise = nextFrame(socket);
    harness.gateway.injectMessage({
      agentId: "ag-1",
      sessionKey: "cw:spike-1",
      content: "第一句",
    });
    const first = await firstPromise;

    const secondPromise = nextFrame(socket);
    harness.gateway.injectMessage({
      agentId: "ag-1",
      sessionKey: "cw:spike-1",
      content: "第二句",
    });
    const second = await secondPromise;

    expect(first.reply_ctx).toEqual(expect.any(String));
    expect(second.reply_ctx).toEqual(expect.any(String));
    expect(first.reply_ctx).not.toBe(second.reply_ctx);
  });

  it("审批回注带 action 与 reply_ctx", async () => {
    const harness = await startHarness();
    harnesses.push(harness);
    const socket = await connectRegistered(harness.url, TOKEN);
    opened.push(socket);

    const actionPromise = nextFrame(socket);
    harness.gateway.sendCardAction({
      agentId: "ag-1",
      sessionKey: "cw:spike-1",
      action: "perm:allow",
      replyCtx: "rc-1",
    });
    const action = await actionPromise;

    expect(action).toEqual({
      type: "card_action",
      session_key: "cw:spike-1",
      action: "perm:allow",
      reply_ctx: "rc-1",
    });
  });
});
