-- 终端 Agent 会话宿主（控制台宿主形态）：
-- Agent 可声明 hosted 形态，由所在机器的 aw-node 起后端 CLI 进程；
-- 已应用的 0024-0026 不改写，新列一律带默认值，旧代码可容忍
ALTER TABLE agent_conversation DROP CONSTRAINT agent_conversation_mode_check;
ALTER TABLE agent_conversation ADD CONSTRAINT agent_conversation_mode_check
  CHECK (mode IN ('classic', 'managed', 'hosted'));
ALTER TABLE agent_conversation ADD COLUMN backend TEXT NOT NULL DEFAULT 'claude';
ALTER TABLE agent_conversation ADD COLUMN backend_session_id TEXT NOT NULL DEFAULT '';

-- 注入队列扩为宿主注入与待批回注（审批处置）共用
ALTER TABLE session_injection ADD COLUMN kind TEXT NOT NULL DEFAULT 'message'
  CHECK (kind IN ('message', 'decision'));
ALTER TABLE session_injection ADD COLUMN reply_ctx TEXT NOT NULL DEFAULT '';
ALTER TABLE session_injection ADD COLUMN interrupt_id TEXT NOT NULL DEFAULT '';
ALTER TABLE session_injection ADD COLUMN decision TEXT NOT NULL DEFAULT '';

CREATE INDEX idx_session_injection_agent_pending
  ON session_injection (agent_id, status, created_at);
