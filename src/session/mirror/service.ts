/**
 * 镜像服务：消费 aw-node 的会话镜像上报，落绑定、装配帧、落附件。
 *
 * 读路径是**旁路观察**：只建绑定与事件流，不向 cc-connect 写任何东西，
 * 也不持有飞书凭据（凭据只在 aw-node 本机使用）。
 */
import { createHash } from "node:crypto";
import type { SessionMirrorRequestBody } from "../../shared/aw-node-wire.js";
import { findAgentByMachineProject } from "../../store/repositories/agent.js";
import { findAgentConversation } from "../../store/repositories/agent-conversation.js";
import {
  countMirroredEntries,
  listRecentRunStartedPayloads,
} from "../../store/repositories/session-event.js";
import {
  findSessionConversation,
  touchSessionConversation,
  upsertSessionConversation,
} from "../../store/repositories/session-conversation.js";
import { parseSessionKey } from "../keys/keys.js";
import type { SessionBus } from "../bus/service.js";
import type { AttachmentStore } from "./attachments.js";
import { MirrorAssembler } from "./assemble.js";

export interface SessionMirrorServiceOptions {
  db: import("../../store/database.js").Db;
  bus: SessionBus;
  /** 附件落盘（workspace 下），取回路由共用同一实例 */
  attachments: AttachmentStore;
  now?: () => number;
  attachmentGraceMs?: number;
  injectionTimeoutMs?: number;
}

/** 单条会话镜像增量的归属校验结果 */
interface ResolvedTarget {
  agentId: string;
  scope: string;
  userId: string;
}

export class SessionMirrorService {
  private readonly db: import("../../store/database.js").Db;
  private readonly bus: SessionBus;
  private readonly store: AttachmentStore;
  private readonly assembler: MirrorAssembler;
  private readonly now: () => number;

  constructor(options: SessionMirrorServiceOptions) {
    this.db = options.db;
    this.bus = options.bus;
    this.now = options.now ?? Date.now;
    this.store = options.attachments;
    this.assembler = new MirrorAssembler({
      bus: options.bus,
      now: this.now,
      ...(options.attachmentGraceMs === undefined ? {} : { attachmentGraceMs: options.attachmentGraceMs }),
      ...(options.injectionTimeoutMs === undefined ? {} : { injectionTimeoutMs: options.injectionTimeoutMs }),
    });
  }

  /** 周期收口：宽限窗口过期的轮、注入超时的轮 */
  async tick(): Promise<void> {
    await this.assembler.tick();
  }

  /**
   * 登记控制台注入的轮：镜像看到它的 user 条目不再重开。
   * 必须在开轮之后调用——超时截断要落在真实轮次上。
   */
  beginInjectedTurn(streamKey: string, runId: string): void {
    this.assembler.beginInjectedTurn(streamKey, runId);
  }

  /**
   * 消费一次 aw-node 上报。
   *
   * 上报即使没有新内容也会带会话清单（含窗口条数）：首次见到就建绑定（会话
   * 立即可见），再按条目数对账——控制台缺头部历史时回 backfill，aw-node 重置
   * 游标后下轮推全窗口（事件层按内容指纹整批去重，重推幂等）。
   */
  async ingest(request: {
    machineId: string;
    body: SessionMirrorRequestBody;
  }): Promise<{ sessions: number; backfill: string[] }> {
    let count = 0;
    const backfill: string[] = [];
    for (const session of request.body.sessions) {
      const target = await this.resolveTarget(request.machineId, request.body.agent_project, session.session_key);
      if (target === undefined) {
        continue;
      }
      const known = await findSessionConversation(this.db, session.session_key);
      const hasContent = session.entries.length > 0 || session.attachments.length > 0;
      // 纯清单上报只在首次建绑定;有内容时 upsert 还负责跟进 cc-connect 换会话后的身份字段
      if (known === undefined || hasContent) {
        await upsertSessionConversation(this.db, {
          streamKey: session.session_key,
          agentId: target.agentId,
          platform: "feishu",
          scope: target.scope,
          userId: target.userId,
          chatId: target.scope,
          origin: "feishu",
          ccProject: request.body.agent_project,
          ccSessionId: session.session_id,
          agentSessionId: session.agent_session_id,
          now: this.now(),
        });
      }
      if (hasContent) {
        for (const entry of session.entries) {
          if (entry.role === "user" && (await this.isInjectedEcho(session.session_key, entry))) {
            continue;
          }
          await this.assembler.acceptEntry({
            streamKey: session.session_key,
            agentId: target.agentId,
            fingerprint: entryFingerprint(session.session_key, entry),
            entry,
          });
        }
        for (const attachment of session.attachments) {
          const size = this.store.save({
            streamKey: session.session_key,
            messageId: attachment.message_id,
            bytes: attachment.data_base64,
            mime: attachment.mime,
            name: attachment.name,
          });
          await this.assembler.acceptAttachment({
            streamKey: session.session_key,
            agentId: target.agentId,
            attachment: {
              messageId: attachment.message_id,
              createdAt: attachment.created_at,
              content: {
                kind: attachment.kind,
                fileName: attachment.name,
                mimeType: attachment.mime,
                url: `/api/sessions/${encodeURIComponent(session.session_key)}/attachments/${encodeURIComponent(attachment.message_id)}`,
                size: size ?? attachment.size,
              },
            },
          });
        }
        // 只有新内容才算「活跃」；纯清单上报不触达，免得会话清单排序被顶乱
        await touchSessionConversation(this.db, session.session_key, this.now());
      }
      if (
        session.history_count !== undefined &&
        !(await this.hasFullWindow(session.session_key, session.history_count))
      ) {
        backfill.push(session.session_key);
      }
      count += 1;
    }
    return { sessions: count, backfill };
  }

  /** 控制台已见的条目数够不够得上游窗口（少了就要求重推全窗口） */
  private async hasFullWindow(streamKey: string, historyCount: number): Promise<boolean> {
    const seen = await countMirroredEntries(this.db, streamKey);
    return seen.mirrored + seen.injected >= historyCount;
  }

  /**
   * 控制台注入的回显条目：startRun 已为它落过 RUN_STARTED（origin=web），
   * 镜像再开一轮会让同一条提问在会话屏出现两次——按内容匹配跳过。
   */
  private async isInjectedEcho(
    streamKey: string,
    entry: { role: string; content: string },
  ): Promise<boolean> {
    const payloads = await listRecentRunStartedPayloads(this.db, streamKey, 500);
    return payloads.some((payload) => {
      const input = payload.input as
        | { messages?: { role?: string; content?: string }[] }
        | undefined;
      const aw = (payload.metadata as { aw?: { origin?: string } } | undefined)?.aw;
      const message = input?.messages?.[0];
      return aw?.origin === "web" && message?.role === "user" && message.content === entry.content;
    });
  }

  private async resolveTarget(
    machineId: string,
    project: string,
    sessionKey: string,
  ): Promise<ResolvedTarget | undefined> {
    const agent = await findAgentByMachineProject(this.db, machineId, project);
    if (agent === undefined) {
      return undefined;
    }
    // 旁路观察只对开了镜像的 Agent 生效——aw-node 会推全部项目的会话，
    // 没开镜像的经典 Agent 不建绑定、不落事件（形态准入同判定链）
    const conversation = await findAgentConversation(this.db, agent.id);
    if (conversation?.mirrorEnabled !== true || conversation.mode === "hosted") {
      return undefined;
    }
    const parts = parseSessionKey(sessionKey);
    if (parts === undefined || parts.platform !== "feishu" || parts.scope === "") {
      return undefined;
    }
    return { agentId: agent.id, scope: parts.scope, userId: parts.userId };
  }
}

/** 镜像条目的内容指纹：aw-node 丢游标重推时，事件层按它整批去重 */
export function entryFingerprint(
  sessionKey: string,
  entry: { role: string; content: string; timestamp: string },
): string {
  return createHash("sha256")
    .update(`${sessionKey}|${entry.role}|${entry.timestamp}|${entry.content}`)
    .digest("hex");
}
