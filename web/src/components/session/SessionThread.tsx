/**
 * 会话屏的对话面：消息流、过程行、状态行、待批卡片与输入框。
 *
 * 皮肤是本项目自己的 Tailwind 令牌，不引 assistant-ui 自带主题（arch/03 §10）。
 */
import { useMemo, useState, type FormEvent, type KeyboardEvent } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { SessionDecision } from "../../api/sessions.js";
import { cn } from "../../lib/utils.js";
import { Badge } from "../ui/Badge.js";
import { Button } from "../ui/Button.js";
import { EmptyState } from "../ui/EmptyState.js";
import { Textarea } from "../ui/Field.js";
import type { SessionItem } from "./protocol.js";
import { useSession } from "./runtime.js";
import type { ConnectionState } from "./transport.js";

type Segment =
  | { kind: "item"; item: SessionItem }
  | { kind: "process"; items: SessionItem[] };

/** 连续的过程行并成一段，可展开 */
function segmentItems(items: readonly SessionItem[]): Segment[] {
  const segments: Segment[] = [];
  for (const item of items) {
    const last = segments.at(-1);
    if (item.kind === "process" && last?.kind === "process") {
      last.items.push(item);
      continue;
    }
    if (item.kind === "process") {
      segments.push({ kind: "process", items: [item] });
      continue;
    }
    segments.push({ kind: "item", item });
  }
  return segments;
}

export function SessionThread() {
  const { view, connection, interrupts, send, decide, error, clearError } = useSession();
  const awaiting = interrupts.length > 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <SessionStatusBar connection={connection} running={view.running} awaiting={awaiting} />
      <SessionMessages items={view.items} />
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
      <SessionComposer onSend={send} disabled={awaiting} />
    </div>
  );
}

function SessionStatusBar({
  connection,
  running,
  awaiting,
}: {
  connection: ConnectionState;
  running: boolean;
  awaiting: boolean;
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
      {awaiting ? <Badge tone="warning" text="待批" /> : null}
      {running ? <Badge tone="info" text="运行中" /> : null}
      {connection === "connected" && !awaiting && !running ? (
        <Badge tone="muted" text="就绪" />
      ) : null}
    </div>
  );
}

function SessionMessages({ items }: { items: readonly SessionItem[] }) {
  const segments = useMemo(() => segmentItems(items), [items]);
  if (items.length === 0) {
    return (
      <EmptyState
        title="还没有消息"
        description="在下面发一条，Agent 的回应会出现在这里"
      />
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto rounded-lg border border-border bg-surface p-4">
      {segments.map((segment, index) =>
        segment.kind === "process" ? (
          <ProcessGroup key={`process-${index}`} items={segment.items} />
        ) : (
          <MessageBubble key={segment.item.id} item={segment.item} />
        ),
      )}
    </div>
  );
}

function MessageBubble({ item }: { item: SessionItem }) {
  const isUser = item.kind === "user";
  return (
    <div className={cn("flex", isUser ? "justify-end" : "justify-start")}>
      <div
        className={cn(
          "max-w-[85%] whitespace-pre-wrap rounded-lg px-3 py-2 text-sm",
          isUser
            ? "bg-accent text-on-accent"
            : "border border-border bg-surface-2 text-foreground",
          item.pending === true && "opacity-70",
        )}
      >
        {item.text}
      </div>
    </div>
  );
}

function ProcessGroup({ items }: { items: readonly SessionItem[] }) {
  const [open, setOpen] = useState(false);
  const latest = items.at(-1)?.text ?? "";
  return (
    <div className="rounded-md border border-dashed border-border bg-surface-2 px-3 py-2">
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
        过程 {items.length} 行
      </button>
      {open ? (
        <ul className="mt-2 flex flex-col gap-1">
          {items.map((item) => (
            <li key={item.id} className="whitespace-pre-wrap text-xs text-muted">
              {item.text}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 truncate text-xs text-muted">{latest}</p>
      )}
    </div>
  );
}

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
}: {
  onSend: (content: string) => Promise<void>;
  disabled: boolean;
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
        placeholder={disabled ? "有待批事项待处置" : "给 Agent 发消息"}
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
