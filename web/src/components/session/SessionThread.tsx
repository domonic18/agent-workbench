/**
 * 会话屏的对话面：消息流、过程行、状态行、待批卡片与输入框。
 *
 * 消息流用 assistant-ui 的**无样式原语**（`ThreadPrimitive.Messages` +
 * `MessagePrimitive.Parts`），皮肤是本项目自己的 Tailwind 令牌，不引 assistant-ui
 * 自带主题（arch/03 §10）：
 * - 用户消息与助手消息各走一个组件槽，过程行是助手消息里的推理段（可折叠）。
 * - 过程行由 `ReasoningGroup` 折叠：渲染器只给起止下标，行数由此得出。
 */
import { useState, type FormEvent, type KeyboardEvent } from "react";
import { ChevronDown, ChevronRight, FileDown } from "lucide-react";
import {
  MessagePrimitive,
  ThreadPrimitive,
  type DataMessagePartComponent,
  type ReasoningGroupProps,
} from "@assistant-ui/react";
import type { SessionDecision } from "../../api/sessions.js";
import { formatBytes } from "../../shared/format.js";
import { Badge } from "../ui/Badge.js";
import { Button } from "../ui/Button.js";
import { EmptyState } from "../ui/EmptyState.js";
import { Textarea } from "../ui/Field.js";
import { useSession } from "./runtime.js";
import type { ConnectionState } from "./transport.js";

export function SessionThread() {
  const { session, running, connection, interrupts, send, decide, error, clearError } =
    useSession();
  const awaiting = interrupts.length > 0;
  // 镜像识别看形态，不看来源：飞书起源的宿主/托管会话由控制台注入，不是镜像
  const mirror = session.surface === "mirror";

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <SessionStatusBar connection={connection} running={running} awaiting={awaiting} mirror={mirror} />
      {mirror ? (
        <p className="m-0 text-xs text-muted" role="note">
          这是飞书会话的镜像：两边内容同源；权限待批请在飞书里处理。
        </p>
      ) : null}
      <SessionMessages />
      {awaiting ? (
        <SessionInterruptCard interrupts={interrupts} onDecide={decide} />
      ) : null}
      {error === null ? null : (
        <div
          className="flex items-center gap-3 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-sm text-danger"
          role="alert"
        >
          <span className="flex-1">{error}</span>
          <Button size="sm" variant="ghost" onClick={clearError}>
            知道了
          </Button>
        </div>
      )}
      <SessionComposer
        onSend={send}
        disabled={awaiting || running}
        placeholder={
          awaiting ? "有待批事项待处置" : running ? "上一轮还在跑" : "给 Agent 发消息"
        }
      />
    </div>
  );
}

function SessionStatusBar({
  connection,
  running,
  awaiting,
  mirror,
}: {
  connection: ConnectionState;
  running: boolean;
  awaiting: boolean;
  mirror: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2" role="status" aria-label="会话状态">
      {connection === "connected" ? (
        <Badge tone="muted" text="已连接" />
      ) : connection === "connecting" ? (
        <Badge tone="info" text="连接中" />
      ) : (
        <Badge tone="danger" text="连接中断" />
      )}
      {mirror ? <Badge tone="info" text="镜像会话" /> : null}
      {awaiting ? <Badge tone="warning" text="待批" /> : null}
      {running ? <Badge tone="info" text="运行中" /> : null}
      {connection === "connected" && !awaiting && !running ? (
        <Badge tone="muted" text="就绪" />
      ) : null}
    </div>
  );
}

function SessionMessages() {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto rounded-lg border border-border bg-surface p-4">
      <ThreadPrimitive.Empty>
        <EmptyState
          title="还没有消息"
          description="在下面发一条，Agent 的回应会出现在这里"
        />
      </ThreadPrimitive.Empty>
      <ThreadPrimitive.Messages
        components={{
          UserMessage: () => (
            <div className="flex justify-end">
              <div className="max-w-[85%] whitespace-pre-wrap rounded-lg bg-accent px-3 py-2 text-sm text-on-accent">
                <MessagePrimitive.Parts
                  components={{ Text: ({ text }) => <span>{text}</span> }}
                />
              </div>
            </div>
          ),
          AssistantMessage: () => (
            <div className="flex justify-start">
              <div className="max-w-[85%] whitespace-pre-wrap rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm text-foreground">
                <MessagePrimitive.If hasContent>
                  <MessagePrimitive.Parts components={partComponents} />
                </MessagePrimitive.If>
              </div>
            </div>
          ),
        }}
      />
    </div>
  );
}

/** 过程行：助手消息里的推理段，收起时只留一行标题 */
function ProcessGroup({ children, startIndex, endIndex }: ReasoningGroupProps) {
  const [open, setOpen] = useState(false);
  return (
    <div className="my-1 rounded-md border border-dashed border-border px-3 py-2">
      <button
        type="button"
        className="flex w-full items-center gap-1 border-none bg-transparent p-0 text-xs font-semibold text-muted"
        aria-expanded={open}
        onClick={() => {
          setOpen((previous) => !previous);
        }}
      >
        {open ? (
          <ChevronDown size={14} aria-hidden="true" />
        ) : (
          <ChevronRight size={14} aria-hidden="true" />
        )}
        过程 {endIndex - startIndex + 1} 行
      </button>
      {open ? <div className="mt-2 flex flex-col gap-1">{children}</div> : null}
    </div>
  );
}

/** 上游的提问落成活动数据段 */
const ActivityButtons: DataMessagePartComponent = ({ data }) => {
  const content =
    typeof data === "object" && data !== null && "content" in data
      ? (data as { content?: unknown }).content
      : undefined;
  if (typeof content !== "string" || content.trim() === "") {
    return null;
  }
  return (
    <div className="my-1 whitespace-pre-wrap rounded-md border border-border px-3 py-2 text-xs text-foreground">
      {content}
    </div>
  );
};

/** 镜像附件：图片直接渲染，文件/音频落成下载卡片 */
const ActivityAttachment: DataMessagePartComponent = ({ data }) => {
  if (typeof data !== "object" || data === null) {
    return null;
  }
  const item = data as { kind?: unknown; fileName?: unknown; url?: unknown; size?: unknown };
  if (typeof item.url !== "string" || item.url === "") {
    return null;
  }
  const name = typeof item.fileName === "string" && item.fileName !== "" ? item.fileName : "附件";
  if (item.kind === "image") {
    return (
      <a href={item.url} target="_blank" rel="noreferrer" className="my-1 block">
        <img
          src={item.url}
          alt={name}
          className="max-h-64 rounded-md border border-border"
          loading="lazy"
        />
      </a>
    );
  }
  return (
    <a
      href={item.url}
      target="_blank"
      rel="noreferrer"
      className="my-1 flex items-center gap-2 rounded-md border border-border px-3 py-2 text-xs text-foreground no-underline hover:bg-surface-2"
    >
      <FileDown size={14} aria-hidden="true" />
      <span className="flex-1 truncate">{name}</span>
      {typeof item.size === "number" ? (
        <span className="text-muted">{formatBytes(item.size)}</span>
      ) : null}
    </a>
  );
};

const partComponents = {
  Text: ({ text }: { text: string }) => <span>{text}</span>,
  Reasoning: ({ text }: { text: string }) => (
    <p className="whitespace-pre-wrap text-xs text-muted">{text}</p>
  ),
  ReasoningGroup: ProcessGroup,
  data: {
    by_name: {
      "agui-activity/buttons": ActivityButtons,
      "agui-activity/attachment": ActivityAttachment,
    },
    Fallback: () => null,
  },
};

function SessionInterruptCard({
  interrupts,
  onDecide,
}: {
  interrupts: readonly { id: string; message?: string }[];
  onDecide: (interruptId: string, decision: SessionDecision) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  async function decide(interruptId: string, decision: SessionDecision): Promise<void> {
    setBusy(true);
    try {
      await onDecide(interruptId, decision);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      className="rounded-lg border border-warning-border bg-warning-soft px-4 py-3"
      aria-label="待批"
    >
      <h3 className="m-0 text-sm font-bold text-foreground">待批</h3>
      {interrupts.map((item) => (
        <div key={item.id} className="mt-2">
          <p className="m-0 text-sm text-text-secondary">
            {item.message ?? "Agent 请求执行受控操作，需要你确认"}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="primary"
              disabled={busy}
              onClick={() => {
                void decide(item.id, "allow");
              }}
            >
              允许
            </Button>
            <Button
              size="sm"
              disabled={busy}
              onClick={() => {
                void decide(item.id, "allow_all");
              }}
            >
              本会话全部允许
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={busy}
              onClick={() => {
                void decide(item.id, "deny");
              }}
            >
              拒绝
            </Button>
          </div>
        </div>
      ))}
    </section>
  );
}

function SessionComposer({
  onSend,
  disabled,
  placeholder,
}: {
  onSend: (content: string) => Promise<void>;
  disabled: boolean;
  placeholder: string;
}) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  async function submit(): Promise<void> {
    const content = text.trim();
    if (disabled || sending || content === "") {
      return;
    }
    setSending(true);
    try {
      await onSend(content);
      setText("");
    } finally {
      setSending(false);
    }
  }

  function handleSubmit(event: FormEvent): void {
    event.preventDefault();
    void submit();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key !== "Enter" || event.shiftKey) {
      return;
    }
    event.preventDefault();
    void submit();
  }

  return (
    <form className="flex items-end gap-2" onSubmit={handleSubmit}>
      <Textarea
        aria-label="消息"
        className="min-h-[64px]"
        value={text}
        disabled={disabled}
        placeholder={placeholder}
        onChange={(event) => {
          setText(event.target.value);
        }}
        onKeyDown={handleKeyDown}
      />
      <Button type="submit" variant="primary" loading={sending} disabled={disabled}>
        发送
      </Button>
    </form>
  );
}
