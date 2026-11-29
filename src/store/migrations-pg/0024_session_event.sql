-- ============================================================ 会话事件流(2026-11-29 M3.13-3)
-- 一次执行一条事件流;seq 在流内严格递增、无洞(arch/08 §4.4)。
-- (stream_key, seq) 唯一即幂等:同一 seq 不会重复落库。
-- dedupe_key 记上游帧的自然标识:同一帧重复投递不重复落库(§4.4 去重口径)。
-- payload_json 存 AG-UI 事件原文(含 rawEvent 逐字存档),seq 与 stream_key 由列自持。
CREATE TABLE session_event (
  stream_key TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK (seq >= 1),
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}' CHECK (payload_json::jsonb IS NOT NULL),
  dedupe_key TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (stream_key, seq)
);

CREATE UNIQUE INDEX idx_session_event_dedupe
  ON session_event (stream_key, dedupe_key);
CREATE INDEX idx_session_event_created
  ON session_event (stream_key, created_at);
