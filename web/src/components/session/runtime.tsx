/**
 * 会话屏的运行时接线。
 *
 * 分工（arch/03 §4.11）：
 * - assistant-ui 运行时只管**待批协议**：待批对象来自 useAgUiInterrupts，
 *   处置走 useAgUiSubmitInterruptResponses（resume），不自造待批对象；
 * - 显示由本模块的视图模型负责（protocol.ts）；
 * - 传输是自写的 AG-UI over WebSocket（transport.ts）。
 *
 * 运行时、事件解码、WS 连接都只出现在 components/session/ 里，页面不碰这些类型。
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { AssistantRuntimeProvider, type ThreadHistoryAdapter } from "@assistant-ui/react";
import {
  useAgUiInterrupts,
  useAgUiRuntime,
  useAgUiSubmitInterruptResponses,
  type AgUiAssistantRuntime,
  type AgUiInterrupt,
  type AgUiResumeEntry,
} from "@assistant-ui/react-ag-ui";
import { ApiError } from "../../api/client.js";
import {
  getSession,
  sendSessionAction,
  sendSessionMessage,
  type SessionBinding,
  type SessionDecision,
  type SessionDetail,
} from "../../api/sessions.js";
import { ErrorState } from "../ui/ErrorState.js";
import { LoadingState } from "../ui/LoadingState.js";
import { SessionAgent } from "./agent.js";
import {
  emptySessionView,
  optimisticUserItem,
  reduceFrame,
  reduceFrames,
  type AgUiFrame,
  type SessionView,
} from "./protocol.js";
import { SessionTransport, type ConnectionState } from "./transport.js";

export interface SessionContextValue {
  session: SessionBinding;
  view: SessionView;
  connection: ConnectionState;
  interrupts: readonly AgUiInterrupt[];
  send: (content: string) => Promise<void>;
  decide: (interruptId: string, decision: SessionDecision) => Promise<void>;
  error: string | null;
  clearError: () => void;
}

const SessionContext = createContext<SessionContextValue | null>(null);

/** 会话屏上下文；必须在 SessionRuntimeProvider 内使用 */
export function useSession(): SessionContextValue {
  const value = useContext(SessionContext);
  if (value === null) {
    throw new Error("useSession 必须在 SessionRuntimeProvider 内使用");
  }
  return value;
}

function messageOf(failure: unknown): string {
  if (failure instanceof ApiError) {
    return failure.message;
  }
  if (failure instanceof Error) {
    return failure.message;
  }
  return String(failure);
}

export interface SessionRuntimeProviderProps {
  streamKey: string;
  children: ReactNode;
}

/** 会话屏的运行时容器：先取历史事件，再挂运行时与传输 */
export function SessionRuntimeProvider({ streamKey, children }: SessionRuntimeProviderProps) {
  const detail = useQuery({
    queryKey: ["session", streamKey],
    queryFn: () => getSession(streamKey),
    retry: false,
  });

  if (detail.isLoading) {
    return <LoadingState label="加载会话…" />;
  }
  if (detail.data === undefined) {
    return (
      <ErrorState
        message={detail.error === null ? "会话加载失败" : messageOf(detail.error)}
        onRetry={() => {
          void detail.refetch();
        }}
      />
    );
  }
  return (
    <SessionRuntimeInner key={streamKey} detail={detail.data}>
      {children}
    </SessionRuntimeInner>
  );
}

interface SessionRuntimeInnerProps {
  detail: SessionDetail;
  children: ReactNode;
}

function SessionRuntimeInner({ detail, children }: SessionRuntimeInnerProps) {
  const streamKey = detail.session.streamKey;
  const historyFrames = useMemo(
    () => detail.events.map((row) => row.payload as AgUiFrame),
    [detail],
  );
  const historySeq = useMemo(
    () => detail.events.reduce((max, row) => Math.max(max, row.seq), 0),
    [detail],
  );

  const [view, setView] = useState<SessionView>(() =>
    reduceFrames(emptySessionView(), historyFrames),
  );
  const [connection, setConnection] = useState<ConnectionState>("connecting");
  const [error, setError] = useState<string | null>(null);
  const runtimeRef = useRef<AgUiAssistantRuntime | null>(null);

  /** 通道空转后重开被动通道；待批未处置时运行时会拒绝，此时静默跳过 */
  const reopen = useCallback(() => {
    const runtime = runtimeRef.current;
    if (runtime === null) {
      return;
    }
    const result: unknown = runtime.thread.resumeRun({ parentId: null, sourceId: null });
    void Promise.resolve(result).catch(() => undefined);
  }, []);

  const agent = useMemo(
    () =>
      new SessionAgent({
        streamKey,
        history: historyFrames,
        onDecision: async (interruptId, decision) => {
          const result = await sendSessionAction(streamKey, interruptId, decision);
          return result.alreadyHandled === true ? "already" : "accepted";
        },
        onIdle: () => {
          reopen();
        },
        onError: (failure) => {
          setError(failure.message);
        },
      }),
    [streamKey, historyFrames, reopen],
  );

  const historyAdapter = useMemo<ThreadHistoryAdapter>(
    () => ({
      load: async () => ({
        threadId: streamKey,
        headId: null,
        messages: [],
        unstable_resume: true,
      }),
      append: async () => undefined,
    }),
    [streamKey],
  );

  const runtime = useAgUiRuntime({ agent, adapters: { history: historyAdapter } });
  runtimeRef.current = runtime;

  useEffect(() => {
    return agent.onFrame((frame) => {
      setView((previous) => reduceFrame(previous, frame));
    });
  }, [agent]);

  useEffect(() => {
    const transport = new SessionTransport({
      streamKey,
      onFrame: (frame) => {
        agent.pushFrame(frame);
      },
      onState: setConnection,
    });
    transport.start(historySeq);
    return () => {
      transport.stop();
    };
  }, [agent, streamKey, historySeq]);

  const send = useCallback(
    async (content: string) => {
      const trimmed = content.trim();
      if (trimmed === "") {
        return;
      }
      try {
        const result = await sendSessionMessage(streamKey, trimmed);
        setView((previous) => {
          const arrived = previous.items.some(
            (item) => item.kind === "user" && item.runId === result.runId,
          );
          if (arrived) {
            return previous;
          }
          return {
            ...previous,
            items: [...previous.items, optimisticUserItem(result.runId, trimmed)],
          };
        });
      } catch (failure) {
        setError(messageOf(failure));
      }
    },
    [streamKey],
  );

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const reportError = useCallback((message: string) => {
    setError(message);
  }, []);

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <SessionBridge
        session={detail.session}
        view={view}
        connection={connection}
        error={error}
        clearError={clearError}
        reportError={reportError}
        send={send}
      >
        {children}
      </SessionBridge>
    </AssistantRuntimeProvider>
  );
}

interface SessionBridgeProps {
  session: SessionBinding;
  view: SessionView;
  connection: ConnectionState;
  error: string | null;
  clearError: () => void;
  reportError: (message: string) => void;
  send: (content: string) => Promise<void>;
  children: ReactNode;
}

/** 运行时上下文之下的一层：待批对象与应答都在这里取（AG-UI 的中断协议） */
function SessionBridge({
  session,
  view,
  connection,
  error,
  clearError,
  reportError,
  send,
  children,
}: SessionBridgeProps) {
  const interrupts = useAgUiInterrupts();
  const submitResponses = useAgUiSubmitInterruptResponses();

  const decide = useCallback(
    async (interruptId: string, decision: SessionDecision) => {
      const responses: AgUiResumeEntry[] = interrupts.map((item) =>
        item.id === interruptId
          ? { interruptId: item.id, status: "resolved", payload: { decision } }
          : { interruptId: item.id, status: "cancelled" },
      );
      try {
        await submitResponses(responses);
      } catch (failure) {
        reportError(failure instanceof Error ? failure.message : String(failure));
      }
    },
    [interrupts, submitResponses, reportError],
  );

  const value = useMemo<SessionContextValue>(
    () => ({ session, view, connection, interrupts, send, decide, error, clearError }),
    [session, view, connection, interrupts, send, decide, error, clearError],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
