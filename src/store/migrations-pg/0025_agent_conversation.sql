-- M3.13-4:托管开关与会话绑定(arch/08 §5 / §9)
-- agent_conversation:该 Agent 的形态与 cc-connect 绑定关系;mode=managed 才走控制台会话总线
CREATE TABLE agent_conversation (
  agent_id TEXT PRIMARY KEY REFERENCES agent (id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('classic', 'managed')),
  -- cc-connect 项目名与 cloud_web 平台实例名;会话键第一段必须与后者一致
  cc_project TEXT NOT NULL DEFAULT '',
  cc_platform_name TEXT NOT NULL DEFAULT '',
  enabled_at BIGINT NOT NULL DEFAULT 0
);

-- session_conversation:会话流键 ↔ Agent / 飞书群 / 用户的绑定
-- 流键是上游会话身份本身(arch/08 §4.1),两个面用同一把键即同一会话
CREATE TABLE session_conversation (
  stream_key TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agent (id) ON DELETE CASCADE,
  platform TEXT NOT NULL DEFAULT 'console',
  scope TEXT NOT NULL DEFAULT '',
  user_id TEXT NOT NULL DEFAULT '',
  -- 飞书群;Web 起源的会话没有群,扇出到飞书时跳过
  chat_id TEXT,
  origin TEXT NOT NULL CHECK (origin IN ('web', 'feishu')),
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE INDEX idx_session_conversation_agent ON session_conversation (agent_id);
CREATE INDEX idx_session_conversation_updated ON session_conversation (updated_at);
