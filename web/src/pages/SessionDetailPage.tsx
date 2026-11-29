import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import { fetchAgents } from "../api/identity.js";
import { SessionThread } from "../components/session/SessionThread.js";
import { SessionRuntimeProvider, useSession } from "../components/session/runtime.js";
import { Badge } from "../components/ui/Badge.js";
import { ErrorState } from "../components/ui/ErrorState.js";
import { agentNameMap } from "../shared/agent-label.js";
import { SESSION_ORIGIN_LABEL, SESSION_ORIGIN_TONE } from "../shared/labels.js";

export function SessionDetailPage() {
  const params = useParams();
  const streamKey = params.key ?? "";
  if (streamKey === "") {
    return <ErrorState message="会话键缺失" />;
  }
  return (
    <SessionRuntimeProvider streamKey={streamKey}>
      <SessionDetailBody />
    </SessionRuntimeProvider>
  );
}

function SessionDetailBody() {
  const { session } = useSession();
  const agents = useQuery({ queryKey: ["agents"], queryFn: fetchAgents });
  const names = agentNameMap(agents.data ?? []);

  return (
    <div className="flex h-[calc(100dvh-var(--topbar-h)-3rem)] min-h-[560px] flex-col gap-3">
      <header className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface px-4 py-3">
        <h2 className="m-0 text-md font-bold text-foreground">
          {names.get(session.agentId) ?? session.agentId}
        </h2>
        <Badge
          tone={SESSION_ORIGIN_TONE[session.origin]}
          text={SESSION_ORIGIN_LABEL[session.origin]}
        />
        <span className="truncate font-mono text-xs text-muted">{session.streamKey}</span>
        <Link
          to="/sessions"
          className="ml-auto text-sm text-accent no-underline hover:underline"
        >
          返回会话列表
        </Link>
      </header>
      <SessionThread />
    </div>
  );
}
