import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { HostedBackend } from "@shared/hosted-backends.js";
import { ApiError } from "../../api/client.js";
import {
  fetchNativeSessions,
  refreshNativeSessions,
  type NativeSessionCatalog as Catalog,
} from "../../api/hosted.js";
import { setAgentConversation } from "../../api/identity.js";
import { formatDateTime } from "../../shared/format.js";
import { Button } from "../ui/Button.js";
import { useToast } from "../ui/Toast.js";

export interface NativeSessionCatalogProps {
  agentId: string;
  /** 已保存的后端；列举与交接都按它生效 */
  backend: HostedBackend;
  currentSessionId: string;
}

const PENDING_POLL_MS = 1000;

function message(caught: unknown, fallback: string): string {
  return caught instanceof ApiError ? caught.message : fallback;
}

/** 宿主形态的原生会话目录：列举本机既有会话，按 id 交接（控制台改绑，aw-node 下轮按新 id 恢复） */
export function NativeSessionCatalog({
  agentId,
  backend,
  currentSessionId,
}: NativeSessionCatalogProps) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const queryKey = ["agent-native-sessions", agentId, backend] as const;
  const catalog = useQuery({
    queryKey,
    queryFn: () => fetchNativeSessions(agentId),
    refetchInterval: (current) =>
      current.state.data?.nativeSessions.pending === true ? PENDING_POLL_MS : false,
  });
  const view: Catalog | undefined = catalog.data?.nativeSessions;

  const refresh = useMutation({
    mutationFn: () => refreshNativeSessions(agentId),
    onSuccess: (result) => {
      queryClient.setQueryData(queryKey, result);
    },
  });

  const adopt = useMutation({
    mutationFn: (sessionId: string) => setAgentConversation(agentId, { backendSessionId: sessionId }),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ["agent-conversation", agentId] });
      void queryClient.invalidateQueries({ queryKey: ["agents"] });
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      const bound = result.conversation.backendSessionId;
      toast.push(
        bound === "" ? "已清空原生会话绑定" : `已交接给原生会话 ${bound}`,
        "positive",
      );
    },
  });

  const pending = view?.pending === true || refresh.isPending;
  const error =
    catalog.error !== null
      ? message(catalog.error, "原生会话目录加载失败")
      : refresh.error !== null
        ? message(refresh.error, "列举请求登记失败")
        : adopt.error !== null
          ? message(adopt.error, "原生会话交接失败")
          : (view?.error ?? "");

  return (
    <section className="flex flex-col gap-2 rounded-md border border-border bg-surface-2 p-3 text-xs text-muted">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-foreground">本机既有原生会话</span>
        <Button size="sm" loading={refresh.isPending} onClick={() => refresh.mutate()}>
          列举
        </Button>
      </div>

      <span>
        交接后控制台把该 Agent 的在途注入作废、开着的轮次判截断，aw-node 下一轮按新 id 恢复会话。
      </span>

      {error === "" ? null : (
        <p className="m-0 text-danger" role="alert">
          {error}
        </p>
      )}

      {pending ? (
        <span role="status">正在向执行机请求列举本机会话…</span>
      ) : view === undefined ? null : view.entries.length === 0 ? (
        <span>
          {view.fetchedAt === 0
            ? "尚未列举：点「列举」让执行机回报本机既有会话。"
            : "本机没有可恢复的原生会话。"}
        </span>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {view.entries.map((entry) => {
            const current = entry.session_id === currentSessionId;
            return (
              <li
                key={entry.session_id}
                className="flex items-start justify-between gap-2 rounded-md border border-border bg-surface p-2"
              >
                <div className="flex min-w-0 flex-col gap-1">
                  <span className="font-medium text-foreground [overflow-wrap:anywhere]">
                    {entry.title === "" ? entry.session_id : entry.title}
                  </span>
                  <code className="[overflow-wrap:anywhere] text-foreground">{entry.session_id}</code>
                  <span className="[overflow-wrap:anywhere]">{entry.cwd}</span>
                  <span>
                    {entry.updated_at === 0
                      ? "最近更新时间未知"
                      : `最近更新 ${formatDateTime(entry.updated_at)}`}
                  </span>
                </div>
                {current ? (
                  <span className="shrink-0 text-foreground">当前绑定</span>
                ) : (
                  <Button
                    size="sm"
                    loading={adopt.isPending}
                    onClick={() => adopt.mutate(entry.session_id)}
                  >
                    使用此会话
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {currentSessionId === "" ? null : (
        <Button size="sm" variant="ghost" loading={adopt.isPending} onClick={() => adopt.mutate("")}>
          清空绑定
        </Button>
      )}
    </section>
  );
}
