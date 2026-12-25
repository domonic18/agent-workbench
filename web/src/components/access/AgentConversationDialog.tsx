import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CONVERSATION_MODES } from "@shared/constants.js";
import type { ConversationMode } from "@shared/constants.js";
import { HOSTED_BACKENDS, hostedResumeCommand } from "@shared/hosted-backends.js";
import type { HostedBackend } from "@shared/hosted-backends.js";
import { ApiError } from "../../api/client.js";
import { fetchAgentBackends, type HostedBackendAvailability } from "../../api/hosted.js";
import {
  fetchAgentConversation,
  setAgentConversation,
  type AgentConversation,
} from "../../api/identity.js";
import { CONVERSATION_MODE_LABEL, hostedBackendLabel } from "../../shared/labels.js";
import { Button } from "../ui/Button.js";
import { Dialog } from "../ui/Dialog.js";
import { Field, Select } from "../ui/Field.js";
import { LoadingState } from "../ui/LoadingState.js";
import { useToast } from "../ui/Toast.js";
import { NativeSessionCatalog } from "./NativeSessionCatalog.js";

export interface AgentConversationDialogProps {
  agent: { id: string; displayName: string; machineId: string | null };
  onClose: () => void;
}

const MODE_HINT: Record<ConversationMode, string> = {
  classic: "不走控制台会话面；控制台只做观测，飞书入口仍由 cc-connect 自己处理。",
  managed: "控制台接管该 Agent 的飞书入口；需把 cc-connect 的 platforms 换成 cloud_web 指向控制台网关。",
  hosted: "由该 Agent 所在机器的 aw-node 拉起后端 CLI 进程；飞书与 Web 走同一条判定链、同一条会话流。",
};

function availabilityHint(
  machineId: string | null,
  pending: boolean,
  failed: boolean,
  item: HostedBackendAvailability | undefined,
  backend: HostedBackend,
): string {
  if (machineId === null) {
    return "该 Agent 未绑定宿主机器，无法探测本机后端可用性";
  }
  if (pending) {
    return "正在探测所在机器的可用后端…";
  }
  if (failed) {
    return "所在机器后端探测结果加载失败，不影响保存";
  }
  const label = hostedBackendLabel(backend);
  if (item === undefined) {
    return `所在机器未上报 ${label} 可用`;
  }
  return item.available
    ? `所在机器已探测到 ${label}`
    : `所在机器未探测到 ${label}（确认已安装并加入 PATH）`;
}

export function AgentConversationDialog({ agent, onClose }: AgentConversationDialogProps) {
  const query = useQuery({
    queryKey: ["agent-conversation", agent.id],
    queryFn: () => fetchAgentConversation(agent.id),
  });
  return (
    <Dialog title={`会话形态 · ${agent.displayName}`} onClose={onClose}>
      {query.isError ? (
        <p className="m-0 text-sm text-danger" role="alert">
          {query.error instanceof ApiError ? query.error.message : "会话形态加载失败"}
        </p>
      ) : query.data === undefined ? (
        <LoadingState label="加载会话形态…" />
      ) : (
        <ConversationForm agent={agent} initial={query.data.conversation} onClose={onClose} />
      )}
    </Dialog>
  );
}

function ConversationForm({
  agent,
  initial,
  onClose,
}: {
  agent: { id: string; displayName: string; machineId: string | null };
  initial: AgentConversation;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<ConversationMode>(initial.mode);
  const [backend, setBackend] = useState<HostedBackend>(initial.backend);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const queryClient = useQueryClient();
  const backends = useQuery({
    queryKey: ["agent-backends", agent.machineId],
    queryFn: () => fetchAgentBackends(agent.machineId),
  });
  const availability = backends.data?.items ?? [];
  const options: HostedBackend[] = [...HOSTED_BACKENDS];
  for (const item of availability) {
    if (!options.includes(item.id)) {
      options.push(item.id);
    }
  }
  for (const existing of [initial.backend, backend]) {
    if (!options.includes(existing)) {
      options.push(existing);
    }
  }
  const selected = availability.find((item) => item.id === backend);
  const backendChanged = backend !== initial.backend;
  const resumeCommand = hostedResumeCommand(initial.backend, initial.backendSessionId);

  const save = useMutation({
    mutationFn: () =>
      setAgentConversation(agent.id, {
        mode,
        ...(mode === "hosted" ? { backend } : {}),
      }),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ["agents"] });
      void queryClient.invalidateQueries({ queryKey: ["agent-conversation", agent.id] });
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      toast.push(
        `${agent.displayName} 的会话形态已切为「${CONVERSATION_MODE_LABEL[result.conversation.mode]}」`,
        "positive",
      );
      onClose();
    },
    onError: (caught) => {
      setError(caught instanceof ApiError ? caught.message : "会话形态保存失败");
    },
  });

  return (
    <div className="flex flex-col gap-4">
      <Field label="会话形态" htmlFor="agent-conversation-mode" hint={MODE_HINT[mode]}>
        <Select
          id="agent-conversation-mode"
          value={mode}
          onChange={(event) => {
            setMode(event.target.value as ConversationMode);
            setError(null);
          }}
        >
          {CONVERSATION_MODES.map((item) => (
            <option key={item} value={item}>
              {CONVERSATION_MODE_LABEL[item]}
            </option>
          ))}
        </Select>
      </Field>

      {mode === "hosted" ? (
        <>
          <Field
            label="后端 CLI"
            htmlFor="agent-conversation-backend"
            hint={availabilityHint(
              agent.machineId,
              backends.isPending,
              backends.isError,
              selected,
              backend,
            )}
          >
            <Select
              id="agent-conversation-backend"
              value={backend}
              onChange={(event) => {
                setBackend(event.target.value as HostedBackend);
                setError(null);
              }}
            >
              {options.map((item) => (
                <option key={item} value={item}>
                  {hostedBackendLabel(item)}
                </option>
              ))}
            </Select>
          </Field>

          {backendChanged ? (
            <p className="m-0 text-xs text-warning" role="status">
              切换后端会清空既有原生会话 id，并把该 Agent 在途轮次判截断。
            </p>
          ) : null}

          {initial.backendSessionId === "" ? null : (
            <div className="flex flex-col gap-1 rounded-md border border-border bg-surface-2 p-3 text-xs text-muted">
              <span className="font-medium text-foreground">当前原生会话</span>
              <span className="[overflow-wrap:anywhere]">
                后端原生会话：<code className="text-foreground">{initial.backendSessionId}</code>
              </span>
              {resumeCommand === null ? (
                <span>该后端暂无已知的原生 CLI 接管命令。</span>
              ) : (
                <>
                  <pre className="m-0 overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-border bg-surface p-2 font-mono text-foreground">
                    <code>{resumeCommand}</code>
                  </pre>
                  <span>在 Agent 所在机器的终端执行该命令，即按顺序接管该后端会话。</span>
                </>
              )}
            </div>
          )}

          {initial.mode === "hosted" && !backendChanged ? (
            <NativeSessionCatalog
              agentId={agent.id}
              backend={initial.backend}
              currentSessionId={initial.backendSessionId}
            />
          ) : null}
        </>
      ) : null}

      {error === null ? null : (
        <p className="m-0 text-sm text-danger" role="alert">
          {error}
        </p>
      )}

      <div className="mt-1 flex justify-end gap-2 max-md:flex-col-reverse">
        <Button variant="secondary" onClick={onClose}>
          取消
        </Button>
        <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>
          保存
        </Button>
      </div>
    </div>
  );
}
