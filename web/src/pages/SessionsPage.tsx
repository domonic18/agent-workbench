import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router";
import { MessageSquarePlus } from "lucide-react";
import { ApiError } from "../api/client.js";
import { fetchAgents } from "../api/identity.js";
import { createSession, listSessions, type SessionSummary } from "../api/sessions.js";
import { Badge } from "../components/ui/Badge.js";
import { Button } from "../components/ui/Button.js";
import { Dialog } from "../components/ui/Dialog.js";
import { EmptyState } from "../components/ui/EmptyState.js";
import { ErrorState } from "../components/ui/ErrorState.js";
import { Field, Select } from "../components/ui/Field.js";
import { LoadingState } from "../components/ui/LoadingState.js";
import { Panel } from "../components/ui/Panel.js";
import { Table } from "../components/ui/Table.js";
import { useToast } from "../components/ui/Toast.js";
import { agentNameMap } from "../shared/agent-label.js";
import { formatDateTime } from "../shared/format.js";
import { SESSION_ORIGIN_LABEL, SESSION_ORIGIN_TONE } from "../shared/labels.js";

export function SessionsPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [creating, setCreating] = useState(false);

  const sessions = useQuery({ queryKey: ["sessions"], queryFn: () => listSessions() });
  const agents = useQuery({ queryKey: ["agents"], queryFn: fetchAgents });
  const names = agentNameMap(agents.data ?? []);

  const create = useMutation({
    mutationFn: (agentId: string) => createSession(agentId),
    onSuccess: (streamKey) => {
      setCreating(false);
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      navigate(`/sessions/${encodeURIComponent(streamKey)}`);
    },
    onError: (error) => {
      toast.push(error instanceof ApiError ? error.message : "会话创建失败", "danger");
    },
  });

  return (
    <div className="flex flex-col gap-4">
      <Panel
        title="会话"
        actions={
          <Button
            variant="primary"
            icon={<MessageSquarePlus size={16} aria-hidden="true" />}
            onClick={() => {
              setCreating(true);
            }}
          >
            新建会话
          </Button>
        }
      >
        {sessions.isLoading ? (
          <LoadingState label="加载会话…" />
        ) : sessions.data === undefined ? (
          <ErrorState
            message={sessions.error === null ? "会话加载失败" : String(sessions.error.message)}
            onRetry={() => {
              void sessions.refetch();
            }}
          />
        ) : (
          <Table
            rows={sessions.data}
            rowKey={(row) => row.streamKey}
            onRowClick={(row) => {
              navigate(`/sessions/${encodeURIComponent(row.streamKey)}`);
            }}
            empty={
              <EmptyState
                title="还没有会话"
                description="新建一条会话，或在飞书里给开启镜像或托管/宿主形态的 Agent 发一条消息——飞书侧的会话会自动出现在这里"
              />
            }
            columns={[
              {
                key: "agent",
                header: "Agent",
                plain: true,
                render: (row) => (
                  <Link
                    to={`/sessions/${encodeURIComponent(row.streamKey)}`}
                    className="text-accent no-underline hover:underline"
                    onClick={(event) => {
                      event.stopPropagation();
                    }}
                  >
                    {names.get(row.agentId) ?? row.agentId}
                  </Link>
                ),
              },
              {
                key: "origin",
                header: "起源",
                nowrap: true,
                render: (row) => (
                  <Badge tone={SESSION_ORIGIN_TONE[row.origin]} text={SESSION_ORIGIN_LABEL[row.origin]} />
                ),
              },
              {
                key: "status",
                header: "状态",
                nowrap: true,
                render: (row) => <SessionStatusBadge session={row} />,
              },
              {
                key: "updatedAt",
                header: "最近更新",
                nowrap: true,
                render: (row) => <span className="text-muted">{formatDateTime(row.updatedAt)}</span>,
              },
            ]}
          />
        )}
      </Panel>

      {creating ? (
        <CreateSessionDialog
          agents={agents.data ?? []}
          busy={create.isPending}
          onCancel={() => {
            setCreating(false);
          }}
          onSubmit={(agentId) => {
            create.mutate(agentId);
          }}
        />
      ) : null}
    </div>
  );
}

/** 会话状态：连接中断 > 运行中 > 空闲；另有未决待批角标 */
function SessionStatusBadge({ session }: { session: SessionSummary }) {
  const status = !session.connected
    ? { tone: "danger" as const, text: "连接中断" }
    : session.running
      ? { tone: "info" as const, text: "运行中" }
      : { tone: "muted" as const, text: "空闲" };
  return (
    <span className="flex items-center gap-1">
      <Badge tone={status.tone} text={status.text} />
      {session.pendingInterrupts > 0 ? (
        <Badge tone="warning" text={`待批 ${session.pendingInterrupts}`} />
      ) : null}
    </span>
  );
}

interface CreateSessionDialogProps {
  agents: readonly { id: string; displayName: string; status: string }[];
  busy: boolean;
  onCancel: () => void;
  onSubmit: (agentId: string) => void;
}

function CreateSessionDialog({ agents, busy, onCancel, onSubmit }: CreateSessionDialogProps) {
  const [agentId, setAgentId] = useState("");
  return (
    <Dialog
      title="新建会话"
      onClose={onCancel}
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>
            取消
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={agentId === ""}
            onClick={() => {
              onSubmit(agentId);
            }}
          >
            创建
          </Button>
        </>
      }
    >
      <Field label="Agent" htmlFor="session-agent" hint="只有开启托管或宿主会话的 Agent 能接控制台的输入">
        <Select
          id="session-agent"
          value={agentId}
          onChange={(event) => {
            setAgentId(event.target.value);
          }}
        >
          <option value="">选择 Agent</option>
          {agents.map((agent) => (
            <option key={agent.id} value={agent.id}>
              {agent.displayName}
            </option>
          ))}
        </Select>
      </Field>
    </Dialog>
  );
}
