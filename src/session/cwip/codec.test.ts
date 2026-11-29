import { describe, expect, it } from "vitest";
import {
  buildCardActionFrame,
  buildMessageFrame,
  buildPingFrame,
  buildPreviewAckFrame,
  buildRegisterAck,
  decodeInboundFrame,
  encodeOutboundFrame,
  readPermissionRequest,
} from "./codec.js";
import { CWIP_CAPABILITY_NAMES, type CwipButtonsFrame } from "./protocol.js";

describe("CWIP 帧解码", () => {
  it("解出 cc-connect 实测形状的 reply 帧", () => {
    const decoded = decodeInboundFrame(
      JSON.stringify({
        type: "reply",
        session_key: "cw:spike-1",
        reply_ctx: "rc-1",
        content: "hi",
        format: "text",
      }),
    );
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) {
      return;
    }
    expect(decoded.frame.type).toBe("reply");
    expect(decoded.frame).toMatchObject({ session_key: "cw:spike-1", content: "hi" });
  });

  it("上游追加的未知成员原样放过", () => {
    const decoded = decodeInboundFrame(
      JSON.stringify({ type: "pong", ts: 1, future_field: "x" }),
    );
    expect(decoded.ok).toBe(true);
    if (decoded.ok && decoded.frame.type === "pong") {
      expect(decoded.frame.future_field).toBe("x");
    }
  });

  it("非法 JSON 与未知帧类型都判非法,且不抛异常", () => {
    expect(decodeInboundFrame("{not json").ok).toBe(false);
    expect(decodeInboundFrame(JSON.stringify({ type: "reply_stream" })).ok).toBe(false);
    expect(decodeInboundFrame(JSON.stringify({ type: "reply" })).ok).toBe(false);
  });
});

describe("CWIP 出站帧构造", () => {
  it("register_ack 成功时带能力集与 server 标识", () => {
    const ack = buildRegisterAck({
      capabilities: CWIP_CAPABILITY_NAMES,
      server: { name: "aw", version: "0.1.0", protocol_version: 1 },
    });
    expect(ack).toMatchObject({ type: "register_ack", ok: true });
    expect(ack.capabilities).toEqual([...CWIP_CAPABILITY_NAMES]);
  });

  it("register_ack 失败时带 error 且 ok 为 false", () => {
    const ack = buildRegisterAck({
      capabilities: [],
      server: { name: "aw", version: "0.1.0", protocol_version: 1 },
      error: "项目与令牌绑定不符",
    });
    expect(ack.ok).toBe(false);
    expect(ack.error).toBe("项目与令牌绑定不符");
  });

  it("message 帧的 session_key 原样透传,不加工前缀", () => {
    const frame = buildMessageFrame({
      msgId: "m1",
      sessionKey: "cw:spike-1",
      chatId: "cw:spike-1",
      userId: "u1",
      userName: "某人",
      content: "hello",
      replyCtx: "rc-1",
    });
    expect(frame.session_key).toBe("cw:spike-1");
    expect(frame.reply_ctx).toBe("rc-1");
    expect(frame.mentioned).toBe(true);
  });

  it("未给 reply_ctx 时字段整个不出现,不留空串", () => {
    const frame = buildMessageFrame({
      msgId: "m1",
      sessionKey: "s",
      chatId: "s",
      userId: "u",
      userName: "n",
      content: "c",
    });
    expect("reply_ctx" in frame).toBe(false);
  });

  it("card_action / preview_ack / ping 的字段名与协议一致", () => {
    expect(buildCardActionFrame({ sessionKey: "s", action: "perm:allow", replyCtx: "rc" })).toEqual({
      type: "card_action",
      session_key: "s",
      action: "perm:allow",
      reply_ctx: "rc",
    });
    expect(buildPreviewAckFrame({ refId: "r1", previewHandle: "ph1" })).toEqual({
      type: "preview_ack",
      ref_id: "r1",
      preview_handle: "ph1",
    });
    expect(buildPingFrame(7)).toEqual({ type: "ping", ts: 7 });
  });

  it("出站帧编码后可被 JSON 解析回来", () => {
    const encoded = encodeOutboundFrame(buildPingFrame(1));
    expect(JSON.parse(encoded)).toEqual({ type: "ping", ts: 1 });
  });
});

describe("待批识别", () => {
  const buttonsFrame = (data: string[]): CwipButtonsFrame => ({
    type: "buttons",
    session_key: "cw:spike-1",
    reply_ctx: "rc-1",
    content: "是否允许执行工具",
    buttons: data.map((item) => [{ Text: "允许", Data: item }]),
  });

  it("按钮 Data 带 perm: 前缀才算待批", () => {
    const request = readPermissionRequest(buttonsFrame(["perm:allow", "perm:deny"]));
    expect(request).toBeDefined();
    expect(request?.actions).toEqual({ allow: "perm:allow", deny: "perm:deny" });
    expect(request?.message).toBe("是否允许执行工具");
  });

  it("非 perm 按钮不是待批项", () => {
    expect(readPermissionRequest(buttonsFrame(["other:action"]))).toBeUndefined();
  });

  it("待批 id 由内容派生:同一请求重复到达是同一个 id", () => {
    const first = readPermissionRequest(buttonsFrame(["perm:allow"]));
    const second = readPermissionRequest(buttonsFrame(["perm:allow"]));
    expect(first?.id).toBe(second?.id);
    expect(first?.id).toMatch(/^perm_[0-9a-f]{16}$/);
  });

  it("内容不同的待批 id 不同", () => {
    const other: CwipButtonsFrame = {
      ...buttonsFrame(["perm:allow"]),
      content: "是否允许执行另一个工具",
    };
    expect(readPermissionRequest(other)?.id).not.toBe(readPermissionRequest(buttonsFrame(["perm:allow"]))?.id);
  });
});
