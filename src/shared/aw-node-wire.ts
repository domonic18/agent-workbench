/**
 * 控制台 ↔ aw-node 的线上协议类型（snake_case）。
 * 服务端路由/域与 collector 共用同一份,禁止两侧各维护一份。
 */
import type { A2AIntent } from "./constants.js";

/** POST /api/aw-node/enroll 请求体 */
export interface EnrollRequestBody {
  token: string;
  hostname: string;
  os: string;
  collector_version: string;
}

/** POST /api/aw-node/enroll 响应:明文密钥只在本次响应出现一次 */
export interface EnrollResponseBody {
  machine_id: string;
  collector_secret: string;
}

/** 发现上报的单个项目;agents/channels 为非敏感展示元数据 */
export interface DiscoveryProjectReport {
  name: string;
  cwd?: string | undefined;
  agents?: unknown[] | undefined;
  channels?: unknown[] | undefined;
  /** 飞书 bot 名与 open_id 由 aw-node 用本机应用凭据经 bot/v3/info 取得,非敏感展示字段 */
  feishu_bot_name?: string | undefined;
  feishu_bot_open_id?: string | undefined;
}

/**
 * 采集端上报的定时任务快照
 *
 * 只含展示必需字段:prompt / exec / work_dir / session_key 等敏感内容在采集端剔除,
 * 不出机器(控制台公网可达,prompt 实测含明文 ssh 命令与内网地址)。
 */
export interface ScheduleReport {
  id: string;
  /** cc-connect 项目名;与机器一起定位对应 Agent 机器人 */
  project: string;
  /** cron=周期任务;timer=一次性延时任务 */
  kind: "cron" | "timer";
  /** 任务标题(人工可读,非敏感);缺失时回退项目名 */
  description: string;
  /** 周期任务的 5 字段 cron 表达式;一次性任务为 null */
  cron_expr: string | null;
  /** 一次性任务的执行时刻(epoch ms);周期任务为 null */
  scheduled_at: number | null;
  enabled: boolean;
  /** 上次执行时刻(epoch ms) */
  last_run: number | null;
  /** 下次执行时刻(epoch ms,按计划所在机器的本地时区推算) */
  next_run: number | null;
  /** 上次执行的错误摘要(已脱敏) */
  last_error: string | null;
  created_at: number | null;
  /** 计划所在机器的 IANA 时区 */
  timezone: string;
}

/** POST /api/aw-node/discovery 请求体 */
export interface DiscoveryReport {
  projects: DiscoveryProjectReport[];
  /** 本机 cc-connect 的定时任务快照;整包覆盖,缺省即为空 */
  schedules?: ScheduleReport[] | undefined;
  /** 本机已探测到的宿主后端标识(claude / codex / acp:<preset>);整包覆盖,缺省即为空 */
  backends?: string[] | undefined;
}

/** POST /api/aw-node/config 响应中的单个 Agent 配置 */
export interface DeliveredAgentConfig {
  agent_id: string;
  key: string;
  project: string;
  config_version: number;
  /** true=本次轮换并携带明文密钥(明文仅出现在本响应);false=已生效,不含明文 */
  rotated: boolean;
  secret?: string;
  mcp: { endpoint: string };
}

/** POST /api/aw-node/config 响应 */
export interface PullConfigResponse {
  config_status: string;
  agents: DeliveredAgentConfig[];
  /** 控制台请求刷新 bot 名:aw-node 收到后清空缓存并立即重取上报 */
  refresh_bot_names?: boolean;
}

/** POST /api/aw-node/config/ack 请求体 */
export interface ConfigAckRequest {
  agents: Array<{ agent_id: string; config_version: number }>;
}

/** POST /api/aw-node/config/ack 响应 */
export interface ConfigAckResponse {
  ok: boolean;
  config_status: string;
  acked: string[];
}

/* ------------------------------------------------------------------ *
 * 飞书会话镜像（控制台旁路观察 cc-connect 的飞书会话，不托管入口）
 * ------------------------------------------------------------------ */

/** 镜像里的一条历史条目（cc-connect 会话历史，文本） */
export interface SessionMirrorEntry {
  role: "user" | "assistant";
  content: string;
  /** cc-connect 历史条目的时间戳（RFC3339，带时区偏移） */
  timestamp: string;
}

/** 镜像里的一条富媒体（飞书群里 bot 发出的图片/文件） */
export interface SessionMirrorAttachment {
  /** 飞书消息 id；去重键 */
  message_id: string;
  /** 消息创建时间（epoch ms）；控制台据此把附件归到某一轮 */
  created_at: number;
  kind: "image" | "file" | "audio" | "media";
  name: string;
  mime: string;
  size: number;
  /** 资源字节（base64）；超限或未取到时只带元数据 */
  data_base64?: string | undefined;
}

/** 一条被镜像的 cc-connect 会话 */
export interface SessionMirrorSession {
  /** cc-connect 会话键，即飞书会话键：feishu:<chat_id>:<open_id> */
  session_key: string;
  /** cc-connect 侧会话 id（同一 session_key 可能有多个，只镜像 active 的那条） */
  session_id: string;
  /** Agent 侧会话 id：上下文指纹 */
  agent_session_id: string;
  /** 飞书群 id（会话键第二段） */
  chat_id: string;
  /** 本次新增的历史条目 */
  entries: SessionMirrorEntry[];
  /** 本次新增的富媒体 */
  attachments: SessionMirrorAttachment[];
  /**
   * 历史窗口内的 user/assistant 条目总数（含未上报的头部）。
   * 控制台拿它和自己已落的条目数对账，缺头部就回 backfill 要求重推全窗口；
   * aw-node 还没量过窗口时省略。
   */
  history_count?: number | undefined;
}

/** POST /api/aw-node/session-mirror 请求体 */
export interface SessionMirrorRequestBody {
  /** cc-connect 项目名；控制台据此定位 Agent */
  agent_project: string;
  sessions: SessionMirrorSession[];
}

/** POST /api/aw-node/session-mirror 响应体 */
export interface SessionMirrorResponse {
  ok: boolean;
  sessions: number;
  /** 已有绑定但缺头部历史的会话键：aw-node 应重置这些会话的历史游标，下轮推全窗口 */
  backfill: string[];
}

/** POST /api/aw-node/session-injection/pull 请求体：本机负责的 cc-connect 项目 */
export interface SessionInjectionPullRequest {
  projects: string[];
}

/** 待注入的一条控制台消息 */
export interface SessionInjectionItem {
  id: number;
  stream_key: string;
  /** cc-connect 项目名 */
  project: string;
  /** cc-connect 会话键（飞书会话键） */
  session_key: string;
  content: string;
}

/** POST /api/aw-node/session-injection/pull 响应体 */
export interface SessionInjectionPullResponse {
  items: SessionInjectionItem[];
}

/** POST /api/aw-node/session-injection/ack 请求体 */
export interface SessionInjectionAckRequest {
  id: number;
  ok: boolean;
  error?: string | undefined;
}

/** GET /api/a2a/inbox 响应中的单条消息 */
export interface A2aInboxItem {
  msg_id: string;
  thread_id: string;
  task_id: string;
  round: number;
  reply_to: string | null;
  from: string;
  to: string;
  intent: A2AIntent;
  summary: string;
  expect: string;
  deadline: string | null;
  refs: string[];
  auth: { ticket_id: string } | null;
  created_at: number;
}

/** GET /api/a2a/inbox 响应 */
export interface A2aInboxResult {
  items: A2aInboxItem[];
  nextCursor: string | null;
}
