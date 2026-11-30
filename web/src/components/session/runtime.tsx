/**
 * 会话屏的运行时接线。
 *
 * 分工（arch/03 §4.11）：
 * - assistant-ui 运行时负责**消息的归约与显示**：线上的帧与历史都经它，
 *   推理段（过程行）与正文归成一条消息。
 * - 运行时**不认 user 角色的历史**：它的事件解析丢掉 `RUN_STARTED` 的 `input`，
 *   所以历史里的用户消息由 history.ts 转成线程消息导入，本轮发送的消息本地追加。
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
import {
  AssistantRuntimeProvider,
  ExportedMessageRepository,
  type ThreadHistoryAdapter,
} from "@assistant-ui/react";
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
import { toSessionHistory } from "./history.js";
import type { AgUiFrame } from "./protocol.js";
import { SessionTransport, type ConnectionState } from "./transport.js";

export interface SessionContextValue {
  session: SessionBinding;
  /** 有轮次在跑 */
  running: boolean;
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
  const history = useMemo(() => toSessionHistory(historyFrames), [historyFrames]);

  const [connection, setConnection] = useState<ConnectionState>("connecting");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const runtimeRef = useRef<AgUiAssistantRuntime | null>(null);

  /** 该轮的帧到了：请运行时开一轮接它们 */
  const openRun = useCallback(() => {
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
        replay: history.tail,
        onDecision: async (interruptId, decision) => {
          const result = await sendSessionAction(streamKey, interruptId, decision);
          return result.alreadyHandled === true ? "already" : "accepted";
        },
        onNeedRun: () => {
          openRun();
        },
        onRunState: setRunning,
        onError: (failure) => {
          setError(failure.message);
        },
      }),
    [streamKey, history, openRun],
  );

  const historyAdapter = useMemo<ThreadHistoryAdapter>(
    () => ({
      load: async () => ({
        ...ExportedMessageRepository.fromArray(history.messages),
        // 回放最后一轮：运行时靠它认得待批，也靠它接上跑了一半的那一轮
        unstable_resume: true,
      }),
      append: async () => undefined,
    }),
    [history],
  );

  const runtime = useAgUiRuntime({
    agent,
    adapters: { history: historyAdapter },
    onError: (failure) => {
      setError(failure.message);
    },
  });
  runtimeRef.current = runtime;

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
        // 先本地追加：这条用户消息必须排在服务端那条助手消息前面。
        // **等它落进线程再发上游**——该轮的 run 是帧到了才开的，那时线程头就是
        // 这条用户消息，助手消息才会挂在它下面。
        await runtimeRef.current?.thread.append({
          role: "user",
          content: [{ type: "text", text: trimmed }],
          startRun: false,
        });
        await sendSessionMessage(streamKey, trimmed);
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
        running={running}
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
  running: boolean;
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
  running,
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
    () => ({ session, running, connection, interrupts, send, decide, error, clearError }),
    [session, running, connection, interrupts, send, decide, error, clearError],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
