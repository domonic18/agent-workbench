import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createManagedFeishuConnector } from "../adapters/feishu/agent-connection.js";
import { createCardSender } from "../adapters/feishu/card.js";
import { startFeishuInbound, type FeishuInbound } from "../adapters/feishu/client.js";
import { createFeishuClientPool } from "../adapters/feishu/client-pool.js";
import { createTeleportAuditAdapter } from "../adapters/teleport/audit.js";
import { createProcessRunner } from "../adapters/teleport/process-runner.js";
import { createTeleportAdapter } from "../adapters/teleport/tctl.js";
import { loadConfig, mergeRuntimeConfig, SYSTEM_CONFIG_KEYS, type RuntimeConfigOverrides } from "../config/env.js";
import { readSystemConfig } from "../store/repositories/system-config.js";
import { createA2aService } from "../domain/a2a/service.js";
import { issueOneTimeToken } from "../domain/bootstrap/one-time-token.js";
import { createAuditReconciler } from "../domain/capability/audit-reconcile.js";
import { createCapabilityService } from "../domain/capability/service.js";
import { createEmbeddingClient } from "../adapters/embedding/openai.js";
import { createKnowledgeEntryService } from "../domain/knowledge/entry-service.js";
import { createKnowledgeIndexService } from "../domain/knowledge/index-service.js";
import { createKnowledgeRebuilder } from "../domain/knowledge/rebuild.js";
import { validatePolicy } from "../domain/routing/policy.js";
import { ONE_TIME_TOKEN } from "../shared/constants.js";
import { createDb } from "../store/database.js";
import { acquireInstanceLock } from "../store/lock.js";
import { runMigrations } from "../store/migrator.js";
import { buildApp } from "./app.js";
import { ensureConsoleCredential, hasConsoleCredential } from "./credential.js";
import { startAuditReconciler } from "./jobs/audit-reconcile.js";
import { startDeadLetterSweeper } from "./jobs/dead-letter.js";
import { startIngestReceiptCleaner } from "./jobs/ingest-receipt.js";
import { startTelemetryRetention } from "./jobs/telemetry-retention.js";
import { startOutboxReclaimer } from "./jobs/outbox-reclaim.js";
import { startCapabilityReconciler } from "./jobs/reconcile.js";
import { startOutboxSender, type OutboxSender } from "./jobs/send-worker.js";
import { startWorkInboxReclaimer } from "./jobs/work-reclaim.js";
import { startZombieReclaimer } from "./jobs/zombie-reclaim.js";
import { startRunReclaimer } from "./jobs/run-reclaim.js";

// 启动顺序(01 §2):env → 单实例锁 → 打开库 → 迁移与口令初始化 → DB 配置合并 → 注册路由 → 监听。
// 锁先于开库:第二个进程不能在第一个进程的库上跑迁移。
const config = loadConfig();
const lock = acquireInstanceLock(join(process.cwd(), "console.lock"));
const db = await createDb(config.databaseUrl);

/** DB 系统配置覆盖 env;启动组合并入 config,热读组由调用方每轮/每请求读 DB */
let runtimeOverrides: RuntimeConfigOverrides;
try {
  await runMigrations(db);
  await ensureConsoleCredential(db, config.consoleInitPassword);
  if (!(await hasConsoleCredential(db))) {
    // 无凭据且无种子:进入 bootstrap mode,本机一次性打印 bootstrap_admin token(01 §2)
    const issued = await issueOneTimeToken(db, {
      purpose: "bootstrap_admin",
      ttlMs: ONE_TIME_TOKEN.adminTtlMs,
    });
    console.info(
      `[bootstrap] 控制台无管理员凭据,已进入 bootstrap mode;` +
        `一次性 token(${ONE_TIME_TOKEN.adminTtlMs / 60_000} 分钟内有效,仅本次打印): ${issued.token}`,
    );
  }
  runtimeOverrides = mergeRuntimeConfig(config, await readSystemConfig(db));
} catch (error) {
  await db.close();
  lock.release();
  throw error;
}

// 启动组合并:DB 覆盖 env 后,后续启动装配链照原样消费
const effectivePublicUrl = runtimeOverrides.publicUrl ?? config.publicUrl;
const effectiveAllowedHosts = runtimeOverrides.allowedHosts ?? config.allowedHosts;
const effectiveFeishu = runtimeOverrides.feishu ?? config.feishu;
const effectiveEmbedding = runtimeOverrides.embedding ?? config.embedding;
const effectiveGithubSecret = runtimeOverrides.githubWebhookSecret ?? config.githubWebhookSecret;
const effectiveTaskZombieMs =
  runtimeOverrides.taskZombieHours === undefined
    ? config.taskZombieMs
    : runtimeOverrides.taskZombieHours * 3_600_000;
const effectiveAssignmentStallMs =
  runtimeOverrides.assignmentStallHours === undefined
    ? config.assignmentStallMs
    : runtimeOverrides.assignmentStallHours * 3_600_000;

const teleport = await createTeleportAdapter(config.teleport, createProcessRunner());
const service = createCapabilityService({ db, teleport });
const a2a = createA2aService({ db });
const knowledgeRebuilder = createKnowledgeRebuilder({
  databaseUrl: config.databaseUrl,
  knowledgeDir: config.knowledgeDir,
  ...(effectiveEmbedding === undefined ? {} : { embedding: effectiveEmbedding }),
});
const knowledgeEmbedding =
  effectiveEmbedding === undefined ? undefined : createEmbeddingClient(effectiveEmbedding);
const knowledgeIndexer = await createKnowledgeIndexService({
  db,
  knowledgeDir: config.knowledgeDir,
  ...(knowledgeEmbedding === undefined ? {} : { embedding: knowledgeEmbedding }),
});
const knowledgeEntries = createKnowledgeEntryService({
  db,
  knowledgeDir: config.knowledgeDir,
  indexer: knowledgeIndexer,
});

const app = buildApp({
  logLevel: config.logLevel,
  databaseStatus: () => "ok",
  db,
  teleport,
  service,
  a2a,
  knowledgeDir: config.knowledgeDir,
  knowledgeRebuilder,
  knowledgeIndexer,
  knowledgeEntries,
  allowedHosts: effectiveAllowedHosts,
  trustProxy: config.trustProxy,
  // 托管入口:控制台接管托管 Agent 的飞书长连接
  managedFeishuConnector: (log) => createManagedFeishuConnector({ log }),
  // src/server 与 dist/server 到仓库根同为两级目录
  installScriptPath: fileURLToPath(new URL("../../scripts/install-aw-node.sh", import.meta.url)),
  // 执行面产物镜像:宿主机 workspace/artifacts(容器内同路径),缺失时只影响取件口
  artifactDir: fileURLToPath(new URL("../../workspace/artifacts", import.meta.url)),
  // 镜像附件落盘:非托管的飞书会话镜像(arch/08 镜像节);容器内同路径随卷持久化
  sessionAttachmentDir:
    process.env.SESSION_ATTACHMENT_DIR ??
    fileURLToPath(new URL("../../workspace/session-attachments", import.meta.url)),
  webRoot: fileURLToPath(new URL("../../dist/web", import.meta.url)),
  ...(effectivePublicUrl === undefined ? {} : { publicUrl: effectivePublicUrl }),
  ...(effectiveFeishu === undefined ? {} : { feishu: effectiveFeishu }),
  ...(effectiveGithubSecret === undefined ? {} : { githubWebhookSecret: effectiveGithubSecret }),
});

// Git 版本化策略校验(01 §9.2):结构错误 fail-fast;引用缺失只告警,派工时再校验
const policyValidation = await validatePolicy({ db, log: app.log });
app.log.info(`work policy 就绪: version=${policyValidation.version}`);

const reconciler = startCapabilityReconciler(service, app.log);

// 租约回收独立于 push worker:未配置飞书时 pull 通道的过期租约同样要回收
const outboxReclaimer = startOutboxReclaimer(db, app.log);

// worker_inbox 过期租约回收(01 §10):只改状态不建行,重投不重复建 Task
const workInboxReclaimer = startWorkInboxReclaimer(db, app.log);

// 僵尸任务回收与派工停滞升级(M3.10-4):超时 running → blocked 按条件重排,pending 停滞升级
const zombieReclaimer = startZombieReclaimer(
  {
    db,
    now: Date.now,
    chatId: effectiveFeishu?.collabChatId,
    getTiming: async () => {
      try {
        const rows = await readSystemConfig(db);
        const zombieHours = rows[SYSTEM_CONFIG_KEYS.taskZombieHours];
        const stallHours = rows[SYSTEM_CONFIG_KEYS.assignmentStallHours];
        return {
          zombieMs:
            zombieHours === undefined
              ? effectiveTaskZombieMs
              : Number(zombieHours) * 3_600_000,
          stallMs:
            stallHours === undefined
              ? effectiveAssignmentStallMs
              : Number(stallHours) * 3_600_000,
        };
      } catch {
        return { zombieMs: effectiveTaskZombieMs, stallMs: effectiveAssignmentStallMs };
      }
    },
  },
  app.log,
  { zombieMs: effectiveTaskZombieMs, stallMs: effectiveAssignmentStallMs },
);

// 迟滞 run 兜底收敛(04 §2 L3):running 不允许无限期滞留,超 idle 阈值即收尾
const runReclaimer = startRunReclaimer({ db, now: Date.now }, app.log);

// 死信巡检(01 §9):复用路由的 A2A 实例,回执落库后能直接唤醒发起方的长轮询
const deadLetters = startDeadLetterSweeper(db, app.log, {
  wake: (agentId) => a2a.wake(agentId),
});

// 采集去重回执按 7 天窗口滚动清理;窗口外的旧 seq 重放交给采集器重发
const ingestReceipts = startIngestReceiptCleaner(db, app.log);

// 遥测滚动保留(02 §3.6):时间线按入库时刻删除,用量明细聚合进日表后删除
const telemetryRetention = startTelemetryRetention(db, app.log);

// 审计对账(05 §7):配置了 Teleport 审计日志路径才起;未配置只告警,不伪造缺口
const auditReconciler =
  config.teleport.auditLogPath === undefined
    ? undefined
    : startAuditReconciler(
        createAuditReconciler({
          db,
          teleportAudit: createTeleportAuditAdapter({
            auditLogPath: config.teleport.auditLogPath,
          }),
        }),
        app.log,
      );
if (auditReconciler === undefined) {
  app.log.warn("TELEPORT_AUDIT_LOG_PATH 未配置,审计对账作业不启动");
}

// 投递身份池:控制台自己的应用 + 各托管 Agent 自己的应用
const feishuIdentities = createFeishuClientPool({
  db,
  consoleApp:
    effectiveFeishu === undefined
      ? undefined
      : { appId: effectiveFeishu.appId, appSecret: effectiveFeishu.appSecret },
});
// 一个可用投递身份都没有时不领取发件箱(待凭据配好后补投)
const outbox: OutboxSender = startOutboxSender(db, createCardSender(feishuIdentities), app.log);

let inbound: FeishuInbound | undefined;
let shuttingDown = false;

function shutdown(): void {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  reconciler.stop();
  outboxReclaimer.stop();
  workInboxReclaimer.stop();
  zombieReclaimer.stop();
  runReclaimer.stop();
  auditReconciler?.stop();
  deadLetters.stop();
  ingestReceipts.stop();
  telemetryRetention.stop();
  outbox.stop();
  inbound?.stop();
  const timer = setTimeout(() => process.exit(1), 10_000);
  timer.unref();
  void app.close().then(
    async () => {
      await db.close();
      lock.release();
      process.exit(0);
    },
    () => {
      process.exit(1);
    },
  );
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

await app.listen({ host: config.host, port: config.port });

// 飞书不可用时控制台照常运行(01 §8);只有配置了应用凭据才建立长连接
if (effectiveFeishu !== undefined) {
  if (effectiveFeishu.allowedOpenIds.length === 0) {
    app.log.warn("FEISHU_ALLOWED_OPEN_IDS 为空,所有入站指令都将被回执无权限");
  }
  try {
    inbound = await startFeishuInbound(effectiveFeishu, db, service, app.log);
    app.log.info("飞书长连接已建立,等待消息与卡片事件");
  } catch (error) {
    app.log.error({ err: error }, "飞书长连接启动失败,控制台继续运行");
  }
}
