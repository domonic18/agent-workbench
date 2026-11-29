/**
 * 托管长连接的纯函数部分：@ 判定与占位符剥离。
 * 口径与上游 cc-connect 的飞书平台一致（`stripMentions` / 触发条件）。
 */
import { describe, expect, it } from "vitest";
import { shouldTrigger, stripMentions } from "./agent-connection.js";

const BOT = "ou_bot";

describe("stripMentions", () => {
  it("删掉 @bot 的占位符,别人的还原成 @名字", () => {
    const text = stripMentions(
      "@_user_1 你好 @_user_2 看一下",
      [
        { key: "@_user_1", id: { open_id: BOT }, name: "机器人" },
        { key: "@_user_2", id: { open_id: "ou_other" }, name: "张三" },
      ],
      BOT,
    );

    expect(text).toBe("你好 @张三 看一下");
  });

  it("残留占位符清成空格并压掉多余空白", () => {
    expect(stripMentions("@_user_9  内容", [], BOT)).toBe("内容");
  });
});

describe("shouldTrigger", () => {
  it("私聊一律处理", () => {
    expect(shouldTrigger("p2p", "在吗", [], undefined)).toBe(true);
  });

  it("群里必须 @ 到本 bot", () => {
    const botMention = [{ key: "@_user_1", id: { open_id: BOT }, name: "机器人" }];
    const otherMention = [{ key: "@_user_2", id: { open_id: "ou_other" }, name: "张三" }];
    expect(shouldTrigger("group", "@_user_1 在吗", botMention, BOT)).toBe(true);
    expect(shouldTrigger("group", "@_user_2 在吗", otherMention, BOT)).toBe(false);
  });

  it("@所有人 直接处理", () => {
    expect(shouldTrigger("group", "@_all 在吗", [], BOT)).toBe(true);
  });

  it("取不到 bot 身份时按不拦处理", () => {
    expect(shouldTrigger("group", "在吗", [], undefined)).toBe(true);
  });
});
