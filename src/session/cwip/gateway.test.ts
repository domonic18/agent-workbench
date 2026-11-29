import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { createCwipGateway } from "./gateway.js";
import { connect, connectRegistered, nextFrame, REGISTER, startHarness, TOKEN } from "./test-support.js";

describe("CWIP 网关 · 鉴权与握手", () => {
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

  it("无令牌与错令牌都回 401 且不升级", async () => {
    const harness = await startHarness();
    harnesses.push(harness);

    for (const token of [undefined, "wrong-token"]) {
      const status = await new Promise<number | undefined>((resolve) => {
        const socket = new WebSocket(
          token === undefined ? harness.url : `${harness.url}?token=${token}`,
        );
        socket.on("unexpected-response", (_request, response) => {
          resolve(response.statusCode);
          socket.close();
        });
        socket.on("error", (error) => {
          const matched = /Unexpected server response: (\d+)/.exec(error.message);
          resolve(matched === null ? undefined : Number(matched[1]));
        });
      });
      expect(status).toBe(401);
    }
  });

  it("注册后第一条回帧就是 register_ack,能力集显式列出", async () => {
    const harness = await startHarness();
    harnesses.push(harness);
    const socket = await connect(harness.url, TOKEN);
    opened.push(socket);

    const ackPromise = nextFrame(socket);
    socket.send(JSON.stringify(REGISTER));
    const ack = await ackPromise;

    expect(ack.type).toBe("register_ack");
    expect(ack.ok).toBe(true);
    expect(ack.capabilities).toEqual([
      "text",
      "buttons",
      "preview",
      "update_message",
      "typing",
      "delete_message",
    ]);
    expect(harness.events.some((event) => event.kind === "registered")).toBe(true);
  });

  it("项目与令牌绑定不符时 register_ack 失败并断开", async () => {
    const harness = await startHarness({ identity: { agentId: "ag-1", project: "other" } });
    harnesses.push(harness);
    const socket = await connect(harness.url, TOKEN);
    opened.push(socket);

    const ackPromise = nextFrame(socket);
    socket.send(JSON.stringify(REGISTER));
    const ack = await ackPromise;

    expect(ack.ok).toBe(false);
    expect(harness.events.some((event) => event.kind === "registered")).toBe(false);
  });

  it("未注册先发业务帧不被受理", async () => {
    const harness = await startHarness();
    harnesses.push(harness);
    const socket = await connect(harness.url, TOKEN);
    opened.push(socket);

    socket.send(
      JSON.stringify({ type: "reply", session_key: "cw:spike-1", content: "偷跑", format: "text" }),
    );
    socket.send(JSON.stringify(REGISTER));
    const ack = await nextFrame(socket);

    expect(ack.type).toBe("register_ack");
    expect(harness.events.some((event) => event.kind === "reply")).toBe(false);
  });

  it("非法帧不打断连接,后续帧照常处理", async () => {
    const harness = await startHarness();
    harnesses.push(harness);
    const socket = await connectRegistered(harness.url, TOKEN);
    opened.push(socket);

    socket.send("{not json");
    socket.send(
      JSON.stringify({ type: "reply", session_key: "cw:spike-1", content: "仍在", format: "text" }),
    );

    await vi.waitFor(() => {
      expect(harness.events.some((event) => event.kind === "reply")).toBe(true);
    });
  });

  it("没有连入的 Agent 注入与回注都返回 false", () => {
    const gateway = createCwipGateway({ authenticate: async () => undefined });
    expect(gateway.injectMessage({ agentId: "ag-x", sessionKey: "s", content: "c" })).toBe(false);
    expect(
      gateway.sendCardAction({ agentId: "ag-x", sessionKey: "s", action: "perm:allow" }),
    ).toBe(false);
    expect(gateway.isConnected("ag-x")).toBe(false);
    gateway.close();
  });
});
