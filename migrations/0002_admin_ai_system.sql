-- ============================================================================
-- SQL Studio — 0002 admin AI system
-- Trung tâm quản trị AI: công tắc toàn hệ thống, nhà cung cấp, model, API key
-- (mã hoá AES-256-GCM), chính sách, log sử dụng. Không xoá dữ liệu hiện có:
-- mọi thay đổi trên bảng cũ chỉ là ADD COLUMN.
-- ============================================================================

-- --------------------------------------------------- mức log hệ thống -------
-- `level` tách khỏi `severity` để trang Logs hệ thống lọc đúng 5 mức
-- INFO / WARNING / ERROR / CRITICAL / SECURITY mà không đổi dữ liệu cũ.
ALTER TABLE audit_logs ADD COLUMN level TEXT NOT NULL DEFAULT 'INFO';

UPDATE audit_logs
   SET level = CASE
     WHEN category = 'security' THEN 'SECURITY'
     WHEN severity = 'critical' THEN 'CRITICAL'
     WHEN severity = 'warning' THEN 'WARNING'
     ELSE 'INFO'
   END;

CREATE INDEX IF NOT EXISTS idx_audit_level ON audit_logs (level, created_at DESC);

-- --------------------------------------------------- khoá dự án -------------
ALTER TABLE projects ADD COLUMN locked_at INTEGER;
ALTER TABLE projects ADD COLUMN locked_by TEXT;
ALTER TABLE projects ADD COLUMN lock_reason TEXT;

-- --------------------------------------------------- cấu hình AI hệ thống ----
CREATE TABLE IF NOT EXISTS ai_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT
);

INSERT OR IGNORE INTO ai_settings (key, value, updated_at) VALUES
  ('ai_enabled',              '0',     0),
  ('ai_disabled_reason',      '',      0),
  ('daily_call_limit',        '0',     0),
  ('user_daily_call_limit',   '0',     0),
  ('daily_token_limit',       '0',     0),
  ('timeout_ms',              '20000', 0),
  ('max_retries',             '1',     0),
  ('max_concurrency',         '4',     0),
  ('fallback_enabled',        '0',     0),
  ('fallback_provider_id',    '',      0),
  ('log_retention_days',      '30',    0);

-- --------------------------------------------------- nhà cung cấp AI --------
CREATE TABLE IF NOT EXISTS ai_providers (
  id               TEXT PRIMARY KEY,
  slug             TEXT NOT NULL UNIQUE,
  name             TEXT NOT NULL,
  kind             TEXT NOT NULL,                 -- openai | deepseek | anthropic | gemini | groq | openrouter | openai-compatible
  base_url         TEXT NOT NULL,
  default_model    TEXT,
  is_enabled       INTEGER NOT NULL DEFAULT 0,
  health           TEXT NOT NULL DEFAULT 'unknown' CHECK (health IN ('unknown', 'ok', 'error')),
  health_message   TEXT,
  last_checked_at  INTEGER,
  daily_call_limit INTEGER NOT NULL DEFAULT 0,   -- 0 = không giới hạn riêng
  daily_token_limit INTEGER NOT NULL DEFAULT 0,
  priority         INTEGER NOT NULL DEFAULT 100,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  created_by       TEXT
);

CREATE INDEX IF NOT EXISTS idx_ai_providers_enabled ON ai_providers (is_enabled, priority);

-- --------------------------------------------------- model AI ----------------
CREATE TABLE IF NOT EXISTS ai_models (
  id                 TEXT PRIMARY KEY,
  provider_id        TEXT NOT NULL REFERENCES ai_providers (id) ON DELETE CASCADE,
  model_key          TEXT NOT NULL,
  display_name       TEXT NOT NULL,
  is_enabled         INTEGER NOT NULL DEFAULT 1,
  is_default         INTEGER NOT NULL DEFAULT 0,
  context_window     INTEGER,
  supports_tools     INTEGER NOT NULL DEFAULT 0,
  supports_vision    INTEGER NOT NULL DEFAULT 0,
  supports_streaming INTEGER NOT NULL DEFAULT 1,
  input_cost_micros  INTEGER,                     -- USD micros / 1M token, NULL = chưa cấu hình giá
  output_cost_micros INTEGER,
  daily_call_limit   INTEGER NOT NULL DEFAULT 0,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  created_by         TEXT,
  UNIQUE (provider_id, model_key)
);

CREATE INDEX IF NOT EXISTS idx_ai_models_provider ON ai_models (provider_id, is_enabled);

-- --------------------------------------------------- API key (đã mã hoá) -----
CREATE TABLE IF NOT EXISTS ai_credentials (
  id                  TEXT PRIMARY KEY,
  provider_id         TEXT NOT NULL REFERENCES ai_providers (id) ON DELETE CASCADE,
  name                TEXT NOT NULL,
  key_cipher          TEXT NOT NULL,   -- AES-256-GCM ciphertext (base64)
  key_iv              TEXT NOT NULL,   -- nonce 12 byte (base64)
  key_masked          TEXT NOT NULL,   -- sk-****abcd — chỉ để hiển thị
  key_fingerprint     TEXT NOT NULL,   -- 16 hex đầu của SHA-256(key)
  status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'revoked')),
  created_at          INTEGER NOT NULL,
  created_by          TEXT,
  expires_at          INTEGER,
  last_used_at        INTEGER,
  use_count           INTEGER NOT NULL DEFAULT 0,
  last_verified_at    INTEGER,
  last_verify_message TEXT,
  revoked_at          INTEGER,
  revoked_by          TEXT,
  revoke_reason       TEXT
);

CREATE INDEX IF NOT EXISTS idx_ai_credentials_provider ON ai_credentials (provider_id, status);

-- --------------------------------------------------- log sử dụng AI ---------
CREATE TABLE IF NOT EXISTS ai_usage_logs (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at         INTEGER NOT NULL,
  user_id            TEXT,
  user_email         TEXT,
  provider_id        TEXT,
  provider_slug      TEXT,
  model_key          TEXT,
  feature            TEXT NOT NULL DEFAULT 'chat',
  status             TEXT NOT NULL CHECK (status IN ('success', 'error')),
  error_code         TEXT,
  http_status        INTEGER,
  prompt_tokens      INTEGER NOT NULL DEFAULT 0,
  completion_tokens  INTEGER NOT NULL DEFAULT 0,
  total_tokens       INTEGER NOT NULL DEFAULT 0,
  latency_ms         INTEGER NOT NULL DEFAULT 0,
  credential_id      TEXT,
  request_id         TEXT,
  estimated_cost_micros INTEGER,       -- chỉ có khi model đã cấu hình giá
  fallback_from      TEXT,             -- slug provider lỗi trước khi chuyển dự phòng
  ip                 TEXT
);

CREATE INDEX IF NOT EXISTS idx_ai_usage_created  ON ai_usage_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_usage_user     ON ai_usage_logs (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_usage_provider ON ai_usage_logs (provider_slug, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_usage_status   ON ai_usage_logs (status, created_at DESC);

-- --------------------------------------------------- yêu cầu đang chạy ------
CREATE TABLE IF NOT EXISTS ai_inflight (
  id         TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_inflight_created ON ai_inflight (created_at);
