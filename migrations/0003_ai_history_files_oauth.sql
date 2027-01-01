-- ============================================================================
-- SQL Studio — 0003 lịch sử hội thoại AI, kho tệp xuất và OAuth
-- Chỉ THÊM bảng mới, không sửa/xoá dữ liệu đang có.
-- ============================================================================

-- --------------------------------------------------- hội thoại AI (theo User) --
-- Mỗi hội thoại thuộc đúng một User; Worker luôn lọc theo user_id của phiên.
CREATE TABLE IF NOT EXISTS ai_conversations (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title         TEXT NOT NULL DEFAULT '',
  provider_slug TEXT,
  model_key     TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  archived_at   INTEGER
);

CREATE INDEX IF NOT EXISTS idx_ai_conversations_user ON ai_conversations (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS ai_messages (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id   TEXT NOT NULL REFERENCES ai_conversations (id) ON DELETE CASCADE,
  user_id           TEXT NOT NULL,
  role              TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content           TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'error')),
  error_code        TEXT,
  prompt_tokens     INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  latency_ms        INTEGER NOT NULL DEFAULT 0,
  created_at        INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_messages_conversation ON ai_messages (conversation_id, id);
CREATE INDEX IF NOT EXISTS idx_ai_messages_user         ON ai_messages (user_id, created_at DESC);

-- --------------------------------------------------- kho tệp xuất (Kho SQL) ---
-- Metadata nằm ở D1; nội dung tệp nằm ở R2 với khoá `files/<ownerId>/<id>.<ext>`.
CREATE TABLE IF NOT EXISTS library_files (
  id          TEXT PRIMARY KEY,
  owner_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  format      TEXT NOT NULL CHECK (format IN ('html', 'png', 'pdf')),
  mime        TEXT NOT NULL,
  size_bytes  INTEGER NOT NULL DEFAULT 0,
  storage_key TEXT NOT NULL,
  source      TEXT,
  preview     TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_library_files_owner ON library_files (owner_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_library_files_name  ON library_files (owner_id, name);

-- --------------------------------------------------- OAuth (chuẩn bị kết nối) -
-- Một tài khoản có thể liên kết nhiều nhà cung cấp; mỗi danh tính provider
-- ánh xạ tới đúng một User.
CREATE TABLE IF NOT EXISTS oauth_identities (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  provider            TEXT NOT NULL CHECK (provider IN ('google', 'facebook', 'github', 'discord')),
  provider_account_id TEXT NOT NULL,
  email               TEXT,
  display_name        TEXT,
  linked_at           INTEGER NOT NULL,
  last_login_at       INTEGER,
  UNIQUE (provider, provider_account_id)
);

CREATE INDEX IF NOT EXISTS idx_oauth_identities_user ON oauth_identities (user_id);

-- Trạng thái dùng một lần cho mỗi lượt uỷ quyền (chống CSRF/ghép phiên giả).
CREATE TABLE IF NOT EXISTS oauth_states (
  state_hash    TEXT PRIMARY KEY,
  provider      TEXT NOT NULL,
  code_verifier TEXT,
  redirect_to   TEXT,
  link_user_id  TEXT,
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,
  consumed_at   INTEGER
);

CREATE INDEX IF NOT EXISTS idx_oauth_states_expires ON oauth_states (expires_at);

-- --------------------------------------------------- DeepSeek mặc định --------
-- Hệ thống chỉ dùng DeepSeek. Hàng mặc định được tạo sẵn nhưng ĐANG TẮT và
-- CHƯA có API key — Admin phải dán khoá thật trong trang Quản lý AI.
INSERT OR IGNORE INTO ai_providers
  (id, slug, name, kind, base_url, default_model, is_enabled, health, daily_call_limit, daily_token_limit, priority, created_at, updated_at, created_by)
VALUES
  ('aip_deepseek_default', 'deepseek', 'DeepSeek', 'deepseek', 'https://api.deepseek.com/v1', 'deepseek-chat', 0, 'unknown', 0, 0, 10, 0, 0, NULL);

INSERT OR IGNORE INTO ai_models
  (id, provider_id, model_key, display_name, is_enabled, is_default, context_window, supports_tools, supports_vision, supports_streaming, input_cost_micros, output_cost_micros, daily_call_limit, created_at, updated_at, created_by)
VALUES
  ('aim_deepseek_chat', 'aip_deepseek_default', 'deepseek-chat', 'DeepSeek Chat (V3)', 1, 1, 65536, 1, 0, 1, NULL, NULL, 0, 0, 0, NULL);

INSERT OR IGNORE INTO ai_models
  (id, provider_id, model_key, display_name, is_enabled, is_default, context_window, supports_tools, supports_vision, supports_streaming, input_cost_micros, output_cost_micros, daily_call_limit, created_at, updated_at, created_by)
VALUES
  ('aim_deepseek_reasoner', 'aip_deepseek_default', 'deepseek-reasoner', 'DeepSeek Reasoner (R1)', 1, 0, 65536, 1, 0, 1, NULL, NULL, 0, 0, 0, NULL);
