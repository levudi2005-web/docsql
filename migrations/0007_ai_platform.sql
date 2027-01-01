-- ============================================================================
-- SQL Studio — 0007 nền tảng AI (DeepSeek) — phần còn thiếu
--
-- Đã có từ 0002/0003 và KHÔNG tạo lại (tránh bảng trùng chức năng):
--   ai_providers · ai_models · ai_credentials (API key mã hoá AES-256-GCM)
--   ai_usage_logs  ← chính là "ai_usage_records": đã có user_id, request_id,
--                    prompt/completion/total_tokens, latency_ms, http_status,
--                    error_code, estimated_cost_micros, ip, created_at
--   ai_settings    ← chính là "ai_global_settings" (công tắc + hạn mức + log)
--   ai_inflight    ← đo số yêu cầu đồng thời (dùng cho max_concurrency)
--   ai_conversations · ai_messages (lịch sử hội thoại theo từng user_id)
--
-- Vì `ai_usage_logs` đã ghi đủ lượt gọi thành công/thất bại kèm error_code và
-- `ai_inflight` + đếm theo ngày đã thực thi giới hạn, migration này KHÔNG tạo
-- thêm `ai_quotas`, `ai_rate_limits`, `ai_error_logs` (sẽ là bản sao dữ liệu).
-- Hạn mức hiện được quản lý ở: ai_settings (toàn hệ thống / theo người dùng),
-- ai_providers.daily_call_limit & daily_token_limit, ai_models.daily_call_limit,
-- và ai_user_settings.daily_call_limit bổ sung dưới đây.
--
-- Bảng MỚI ở đây: ai_user_settings (bật/tắt AI và hạn mức theo từng tài khoản),
-- ai_message_attachments (tệp/ngữ cảnh đính kèm một message) và ai_tool_calls
-- (lời gọi công cụ/function-calling của model).
--
-- Không có API key nào được lưu ở đây: khoá chỉ nằm trong
-- `ai_credentials.key_cipher` (đã mã hoá) và Worker Secret.
-- ============================================================================

-- ------------------------------------------------------- thiết lập AI / user ---
-- Quan hệ 1-1 với users; khoá chính là user_id.
CREATE TABLE IF NOT EXISTS ai_user_settings (
  user_id             TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  ai_enabled          INTEGER NOT NULL DEFAULT 1 CHECK (ai_enabled IN (0, 1)),
  daily_call_limit    INTEGER NOT NULL DEFAULT 0 CHECK (daily_call_limit >= 0),
  daily_token_limit   INTEGER NOT NULL DEFAULT 0 CHECK (daily_token_limit >= 0),
  history_enabled     INTEGER NOT NULL DEFAULT 1 CHECK (history_enabled IN (0, 1)),
  preferred_model_key TEXT,
  updated_at          INTEGER NOT NULL,
  updated_by          TEXT REFERENCES users (id) ON DELETE SET NULL
);

-- 0 = không đặt hạn mức riêng cho tài khoản này (dùng chính sách toàn hệ thống).
CREATE INDEX IF NOT EXISTS idx_ai_user_settings_enabled ON ai_user_settings (ai_enabled);

-- ---------------------------------------------------- tệp đính kèm message ----
-- Nội dung tệp nằm ở R2 (`library_files`); ở đây chỉ lưu tham chiếu + metadata.
CREATE TABLE IF NOT EXISTS ai_message_attachments (
  id         TEXT PRIMARY KEY,
  message_id INTEGER NOT NULL REFERENCES ai_messages (id) ON DELETE CASCADE,
  file_id    TEXT REFERENCES library_files (id) ON DELETE SET NULL,
  kind       TEXT NOT NULL DEFAULT 'text'
             CHECK (kind IN ('text', 'sql', 'json', 'image', 'other')),
  name       TEXT NOT NULL CHECK (LENGTH(TRIM(name)) BETWEEN 1 AND 200),
  mime       TEXT,
  size_bytes INTEGER NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_attachments_message ON ai_message_attachments (message_id);
CREATE INDEX IF NOT EXISTS idx_ai_attachments_file ON ai_message_attachments (file_id);

-- --------------------------------------------------------- lời gọi công cụ -----
-- `arguments` là JSON đã lọc bí mật trước khi ghi (worker/lib/aiRedact.ts).
CREATE TABLE IF NOT EXISTS ai_tool_calls (
  id              TEXT PRIMARY KEY,
  message_id      INTEGER REFERENCES ai_messages (id) ON DELETE CASCADE,
  conversation_id TEXT REFERENCES ai_conversations (id) ON DELETE CASCADE,
  user_id         TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  tool_name       TEXT NOT NULL CHECK (LENGTH(TRIM(tool_name)) BETWEEN 1 AND 64),
  arguments       TEXT CHECK (arguments IS NULL OR json_valid(arguments)),
  status          TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'error')),
  error_code      TEXT,
  duration_ms     INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  created_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_tool_calls_message ON ai_tool_calls (message_id);
CREATE INDEX IF NOT EXISTS idx_ai_tool_calls_user ON ai_tool_calls (user_id, created_at DESC);
