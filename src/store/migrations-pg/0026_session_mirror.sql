-- 飞书会话镜像(非托管形态):控制台旁路观察 cc-connect 的飞书会话
-- agent_conversation 加镜像开关;托管开关(mode)语义不动,已应用的 CHECK 不可改写
ALTER TABLE agent_conversation ADD COLUMN mirror_enabled BOOLEAN NOT NULL DEFAULT false;

-- session_conversation 补 cc-connect 侧的会话身份,镜像装配按它对齐上下文
ALTER TABLE session_conversation ADD COLUMN cc_project TEXT NOT NULL DEFAULT '';
ALTER TABLE session_conversation ADD COLUMN cc_session_id TEXT NOT NULL DEFAULT '';
ALTER TABLE session_conversation ADD COLUMN agent_session_id TEXT NOT NULL DEFAULT '';

-- 控制台发消息的注入队列:控制台落库,aw-node 拉取后调本机 cc-connect webhook
CREATE TABLE session_injection (
  id BIGSERIAL PRIMARY KEY,
  stream_key TEXT NOT NULL REFERENCES session_conversation (stream_key) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agent (id) ON DELETE CASCADE,
  run_id TEXT NOT NULL,
  content TEXT NOT NULL,
  cc_project TEXT NOT NULL DEFAULT '',
  cc_session_key TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  error TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL,
  sent_at BIGINT
);

CREATE INDEX idx_session_injection_pending ON session_injection (status, created_at);
