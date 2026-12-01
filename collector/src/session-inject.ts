/**
 * 控制台注入执行（collector 侧）
 *
 * 轮询控制台的待注入队列：拉到控制台发的消息后，调本机 cc-connect 的
 * webhook 起一轮（silent=true，提问不进飞书群），再回执 sent/failed。
 * webhook 端点与凭据只在本机读取（cc-connect config.toml），不经控制台。
 * webhook 一次投递只保证「已受理」——会话忙时 cc-connect 静默丢弃，
 * 控制台按注入超时收口。已受理但回执失败时控制台会重派（重复投递
 * 由镜像装配按内容去重），不把成功投递改判成失败。
 */
import { resolveCcEndpoints } from "./cc-connect.js";
import type { ConsoleClient } from "./http.js";
import { createLogger, type Logger } from "./log.js";

export interface SessionInjectCycleDeps {
  client: ConsoleClient;
  /** cc-connect 配置候选路径（webhook 端点从这里解析） */
  configs: string[];
  logger?: Logger;
  fetchImpl?: typeof fetch;
  /** 单次 webhook 调用的超时 */
  timeoutMs?: number;
}

export interface SessionInjectCycle {
  /** 一轮注入：拉取 → 逐条投递 → 回执；失败按条回执，不影响其余 */
  once(): Promise<void>;
}

export function createSessionInjectCycle(deps: SessionInjectCycleDeps): SessionInjectCycle {
  const logger = deps.logger ?? createLogger();
  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.timeoutMs ?? 10_000;

  async function postHook(input: {
    port: number;
    path: string;
    token: string;
    project: string;
    sessionKey: string;
    content: string;
  }): Promise<void> {
    const response = await fetchImpl(`http://127.0.0.1:${input.port}${input.path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${input.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        project: input.project,
        session_key: input.sessionKey,
        prompt: input.content,
        silent: true,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`cc-connect webhook -> HTTP ${response.status}: ${text.slice(0, 200)}`);
    }
  }

  return {
    async once() {
      const webhook = resolveCcEndpoints(deps.configs).webhook;
      if (webhook === undefined) {
        return;
      }
      const projects = await deps.client.getProjects();
      if (projects.length === 0) {
        return;
      }
      const { items } = await deps.client.pullSessionInjections(projects);
      for (const item of items) {
        let failure: string | undefined;
        try {
          await postHook({
            port: webhook.port,
            path: webhook.path,
            token: webhook.token,
            project: item.project,
            sessionKey: item.session_key,
            content: item.content,
          });
        } catch (error) {
          failure = error instanceof Error ? error.message : String(error);
        }
        try {
          await deps.client.ackSessionInjection(
            failure === undefined
              ? { id: item.id, ok: true }
              : { id: item.id, ok: false, error: failure },
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          logger.warn("注入回执失败,控制台将重派", { id: item.id, error: message });
        }
        if (failure === undefined) {
          logger.info("控制台注入已投递", {
            id: item.id,
            project: item.project,
            sessionKey: item.session_key,
          });
        } else {
          logger.warn("控制台注入投递失败", { id: item.id, error: failure });
        }
      }
    },
  };
}
