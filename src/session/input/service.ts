/**
 * 会话输入路径（arch/08 §6）。
 *
 * 两个面走**同一条链**，只有入口不同：飞书消息与 Web 输入都过判定链、都落审计。
 * Web 不是后门。注入的落点按会话形态分两路：
 * - **托管形态**：经 CWIP 网关注入上游（replyCtx 对齐轮次）。
 * - **镜像形态**（arch/08 镜像节）：落 `session_injection`，由 Agent 所在机器的
 *   aw-node 拉取后调本机 cc-connect 的 webhook——控制台不直连任何执行机；
 *   答复在飞书群里产生，再被镜像回来续写同一轮。
 */
import type { ResumeEntry } from "@ag-ui/core";
import type { SessionOrigin } from "../../shared/constants.js";
import { MACHINE_HEARTBEAT } from "../../shared/constants.js";
import { findAgentById } from "../../store/repositories/agent.js";
import {
  findAgentConversation,
  type AgentConversation,
} from "../../store/repositories/agent-conversation.js";
import { findMachineById } from "../../store/repositories/machine.js";
import { createSessionInjection } from "../../store/repositories/session-injection.js";
import {
  findSessionConversation,
  touchSessionConversation,
  upsertSessionConversation,
} from "../../store/repositories/session-conversation.js";
import { parseSessionKey, platformSegment, WEB_USER_ID, webScope, webSessionKey } from "../keys/keys.js";
import {
  MAX_CONTENT_LENGTH,
  PERM_ACTION,
  type SessionInputError,
  type SessionInputErrorCode,
  type SessionInputOptions,
  type SessionInputService,
} from "./contracts.js";

type CheckFailure = { ok: false; error: string; code: SessionInputErrorCode };

export function createSessionInputService(options: SessionInputOptions): SessionInputService {
  const { db, bus, upstream } = options;
  const mirror = options.mirror;
  const now = options.now ?? Date.now;

  async function resolveBinding(
    streamKey: string,
  ): Promise<
    | { ok: true; agentId: string; chatId: string | null; userId: string; ccProject: string }
    | CheckFailure
  > {
    const parts = parseSessionKey(streamKey);
    if (parts === undefined) {
      return { ok: false, error: "会话键不合法", code: "INVALID_STREAM_KEY" };
    }
    const binding = await findSessionConversation(db, streamKey);
    if (binding === undefined) {
      return { ok: false, error: "会话不存在", code: "SESSION_NOT_FOUND" };
    }
    // 键的第一段是平台实例名，与绑定里记的必须一致（arch/08 §4.1）
    if (parts.platform !== binding.platform) {
      return { ok: false, error: "会话键不合法", code: "INVALID_STREAM_KEY" };
    }
    return {
      ok: true,
      agentId: binding.agentId,
      chatId: binding.chatId,
      userId: binding.userId,
      ccProject: binding.ccProject,
    };
  }

  /**
   * 判定链的共同部分：Agent 存在、active、已开启控制台会话（托管或镜像）。
   * 在线判定按形态分两路，由各入口自行检查。
   */
  async function checkAgent(agentId: string): Promise<
    | { ok: true; conversation: AgentConversation }
    | CheckFailure
  > {
    const agent = await findAgentById(db, agentId);
    if (agent === undefined) {
      return { ok: false, error: "Agent 不存在", code: "AGENT_NOT_FOUND" };
    }
    if (agent.status !== "active") {
      return { ok: false, error: "Agent 未处于 active 状态", code: "AGENT_NOT_ACTIVE" };
    }
    const conversation = await findAgentConversation(db, agentId);
    if (conversation === undefined || (conversation.mode !== "managed" && conversation.mirrorEnabled !== true)) {
      return {
        ok: false,
        error: "该 Agent 未开启控制台会话（托管或镜像），不能从控制台输入",
        code: "NOT_MANAGED",
      };
    }
    return { ok: true, conversation };
  }

  /** 镜像形态的在线判定：Agent 所在机器的 aw-node 心跳正常 */
  async function machineAlive(agentId: string): Promise<boolean> {
    const agent = await findAgentById(db, agentId);
    if (agent?.machineId === null || agent?.machineId === undefined) {
      return false;
    }
    const machine = await findMachineById(db, agent.machineId);
    if (machine === undefined || machine.lastSeenAt === null) {
      return false;
    }
    return now() - machine.lastSeenAt <= MACHINE_HEARTBEAT.timeoutMs;
  }

  function rejection(error: string, code: SessionInputErrorCode, missing?: string[]): SessionInputError {
    return { ok: false, error, code, ...(missing === undefined ? {} : { missing }) };
  }

  return {
    async agentConnected(agentId) {
      const conversation = await findAgentConversation(db, agentId);
      if (conversation?.mirrorEnabled === true && conversation.mode !== "managed") {
        return machineAlive(agentId);
      }
      return upstream.isConnected(agentId);
    },
    async createWebSession(agentId) {
      const checked = await checkAgent(agentId);
      if (!checked.ok) {
        return { ok: false, error: checked.error, code: checked.code };
      }
      if (checked.conversation.mode !== "managed") {
        // 镜像形态的会话由飞书侧自然产生（aw-node 上报时发现即建绑定），控制台不新建
        return {
          ok: false,
          error: "镜像形态的会话由飞书侧产生，控制台不新建",
          code: "NOT_MANAGED",
        };
      }
      // 键的第一段是该 Agent 的 cloud_web 平台实例名，须与 cc-connect 配置一致
      const platform = platformSegment(checked.conversation.ccPlatformName);
      const streamKey = webSessionKey(agentId, platform);
      await upsertSessionConversation(db, {
        streamKey,
        agentId,
        platform,
        scope: webScope(agentId),
        userId: WEB_USER_ID,
        chatId: null,
        origin: "web",
        now: now(),
      });
      return { ok: true, streamKey };
    },

    async submitMessage(input) {
      const content = input.content.trim();
      if (content === "") {
        return rejection("消息不能为空", "EMPTY_CONTENT");
      }
      if (content.length > MAX_CONTENT_LENGTH) {
        return rejection(`消息过长（上限 ${MAX_CONTENT_LENGTH} 字）`, "CONTENT_TOO_LONG");
      }
      const binding = await resolveBinding(input.streamKey);
      if (!binding.ok) {
        return { ok: false, error: binding.error, code: binding.code };
      }
      const checked = await checkAgent(binding.agentId);
      if (!checked.ok) {
        return { ok: false, error: checked.error, code: checked.code };
      }
      // 在线判定按形态分两路：镜像看机器心跳，托管看网关连接
      const isMirror = checked.conversation.mirrorEnabled === true && checked.conversation.mode !== "managed";
      const connected = isMirror
        ? await machineAlive(binding.agentId)
        : upstream.isConnected(binding.agentId);
      if (!connected) {
        return {
          ok: false,
          error: isMirror ? "该 Agent 所在机器的 aw-node 心跳异常" : "Agent 未连入会话网关",
          code: "AGENT_OFFLINE",
        };
      }
      const started = await bus.startRun({
        streamKey: input.streamKey,
        origin: input.origin,
        agentId: binding.agentId,
        message: content,
        ...(input.actor === undefined ? {} : { actor: input.actor }),
      });
      if (!started.ok) {
        return rejection(started.error, "PENDING_INTERRUPT", started.missing);
      }
      if (isMirror) {
        return injectViaMirror(input, binding, started.runId, started.replyCtx, content);
      }
      const injected = upstream.injectMessage({
        agentId: binding.agentId,
        sessionKey: input.streamKey,
        content,
        replyCtx: started.replyCtx,
        // msg_id 供上游去重；一轮一个，重复投递不会变成两条输入
        msgId: started.runId,
        ...(binding.chatId === null ? {} : { chatId: binding.chatId }),
        userId: binding.userId,
      });
      if (!injected) {
        // 注入没发出去：该轮不会有终态，判截断且**不补** RUN_FINISHED
        bus.markTruncated(input.streamKey, started.runId);
        return rejection("上游未接受注入", "UPSTREAM_REJECTED");
      }
      await touchSessionConversation(db, input.streamKey, now());
      return {
        ok: true,
        runId: started.runId,
        replyCtx: started.replyCtx,
        streamKey: input.streamKey,
      };
    },

    async submitDecision(input) {
      const binding = await resolveBinding(input.streamKey);
      if (!binding.ok) {
        return { ok: false, error: binding.error, code: binding.code };
      }
      // 幂等先行：镜像会话没有待批（待批只在飞书处理），查无此 id 直接返回既有结果
      const pending = await bus.pendingInterrupts(input.streamKey);
      const target = pending.find((item) => item.id === input.interruptId);
      if (target === undefined) {
        return { ok: true, alreadyHandled: true, streamKey: input.streamKey };
      }
      const checked = await checkAgent(binding.agentId);
      if (!checked.ok) {
        return { ok: false, error: checked.error, code: checked.code };
      }
      if (!upstream.isConnected(binding.agentId)) {
        return rejection("Agent 未连入会话网关", "AGENT_OFFLINE");
      }
      const entries: ResumeEntry[] = pending.map((item) =>
        item.id === target.id
          ? {
              interruptId: item.id,
              status: input.decision === "cancel" ? "cancelled" : "resolved",
              payload: { decision: input.decision },
            }
          : {
              // 上游一次只阻塞一个权限请求；同流其余未决项随本次一并放弃
              interruptId: item.id,
              status: "cancelled",
              payload: { reason: "superseded" },
            },
      );
      // 答复沿用原轮的 reply_ctx：上游按它把答复送回同一轮（arch/08 §3.5 第 13 条）
      const replyCtx = target.replyCtx;
      const started = await bus.startRun({
        streamKey: input.streamKey,
        origin: input.origin,
        agentId: binding.agentId,
        resume: entries,
        ...(replyCtx === undefined ? {} : { replyCtx }),
        ...(input.actor === undefined ? {} : { actor: input.actor }),
      });
      if (!started.ok) {
        return rejection(started.error, "PENDING_INTERRUPT", started.missing);
      }
      const action = PERM_ACTION[input.decision];
      const injected = upstream.sendCardAction({
        agentId: binding.agentId,
        sessionKey: input.streamKey,
        action,
        replyCtx: started.replyCtx,
      });
      if (!injected) {
        bus.markTruncated(input.streamKey, started.runId);
        return rejection("上游未接受处置回注", "UPSTREAM_REJECTED");
      }
      await touchSessionConversation(db, input.streamKey, now());
      return {
        ok: true,
        runId: started.runId,
        replyCtx: started.replyCtx,
        streamKey: input.streamKey,
      };
    },
  };

  /** 镜像形态的注入：登记注入轮（镜像看到它的 user 条目不重开），再落注入队列 */
  async function injectViaMirror(
    input: { streamKey: string; origin: SessionOrigin; actor?: string | undefined },
    binding: { agentId: string; ccProject: string },
    runId: string,
    replyCtx: string,
    content: string,
  ): Promise<SessionInputError | { ok: true; runId: string; replyCtx: string; streamKey: string }> {
    if (mirror === undefined) {
      // 无镜像装配（测试/降级部署）：开轮后没有续写方，按未接受收口
      bus.markTruncated(input.streamKey, runId);
      return rejection("镜像链路未装配", "UPSTREAM_REJECTED");
    }
    mirror.beginInjectedTurn(input.streamKey, runId);
    await createSessionInjection(db, {
      streamKey: input.streamKey,
      agentId: binding.agentId,
      runId,
      content,
      ccProject: binding.ccProject,
      // 镜像会话的流键就是 cc-connect 的会话键（arch/08 镜像节）
      ccSessionKey: input.streamKey,
      now: now(),
    });
    await touchSessionConversation(db, input.streamKey, now());
    return { ok: true, runId, replyCtx, streamKey: input.streamKey };
  }
}
