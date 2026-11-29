/**
 * 会话事件的飞书侧渲染（arch/08 §5）。
 *
 * 只渲染**实际存在的信号**：正文收尾（TEXT_MESSAGE_END）与待批（RUN_FINISHED 的
 * interrupt 结局）。预览过程行不进飞书——上游收尾会撤预览再重发全文，
 * 发了就是重复。
 */
import type { Interrupt } from "@ag-ui/core";

export interface SessionTextMessage {
  kind: "text";
  text: string;
}

export interface SessionInterruptCard {
  kind: "card";
  card: Record<string, unknown>;
}

export type SessionFeishuMessage = SessionTextMessage | SessionInterruptCard;

/** 正文：飞书侧一条消息 */
export function renderSessionText(text: string): SessionTextMessage {
  return { kind: "text", text };
}

/**
 * 待批卡片：schema 2.0，按钮回调带流键、interruptId 与处置取值。
 * 流键要带上：回调从飞书侧回来时得知道处置的是哪条会话的待批。
 */
export function renderSessionInterrupt(
  interrupts: readonly Interrupt[],
  streamKey: string,
): SessionInterruptCard {
  const lines = interrupts.map((item) => {
    const text = item.message ?? item.reason;
    return `**待批**:${text}\n**编号**:${item.id}`;
  });
  return {
    kind: "card",
    card: {
      schema: "2.0",
      config: { update_multi: true },
      header: {
        title: { tag: "plain_text", content: "需要你确认" },
        template: "orange",
      },
      body: {
        elements: [
          { tag: "markdown", content: lines.join("\n\n") },
          ...interrupts.flatMap((item) => [
            {
              tag: "button",
              text: { tag: "plain_text", content: "允许" },
              type: "primary",
              behaviors: [
                {
                  type: "callback",
                  value: { streamKey, interruptId: item.id, decision: "allow" },
                },
              ],
            },
            {
              tag: "button",
              text: { tag: "plain_text", content: "拒绝" },
              type: "danger",
              behaviors: [
                {
                  type: "callback",
                  value: { streamKey, interruptId: item.id, decision: "deny" },
                },
              ],
            },
          ]),
        ],
      },
    },
  };
}
