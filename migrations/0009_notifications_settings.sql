-- ============================================================================
-- SQL Studio — 0009 thông báo, giao diện & cấu hình hệ thống
--
-- Không tạo bảng trùng với phần đã có:
--   bảo mật / phiên      → security_settings (0001)
--   chính sách AI        → ai_settings (0002), ai_user_settings (0007)
--   tuỳ chọn giao diện   → user_preferences (0004)
--
-- Bảng mới ở đây: notifications (thông báo cho từng người dùng),
-- notification_reads (đã đọc hay chưa), announcements (thông báo chung),
-- feature_flags (bật/tắt tính năng), system_settings (cấu hình website công khai)
-- và maintenance_events (lịch bảo trì).
-- ============================================================================

-- ------------------------------------------------------------- thông báo -------
CREATE TABLE IF NOT EXISTS notifications (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  type       TEXT NOT NULL DEFAULT 'system'
             CHECK (type IN ('system', 'security', 'maintenance', 'ai', 'account')),
  level      TEXT NOT NULL DEFAULT 'INFO'
             CHECK (level IN ('INFO', 'WARNING', 'ERROR', 'CRITICAL')),
  title      TEXT NOT NULL CHECK (LENGTH(TRIM(title)) BETWEEN 1 AND 200),
  body       TEXT,
  link       TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_expires ON notifications (expires_at);

-- `user_id` = người đọc; khoá chính ghép chặn ghi trùng một lần đọc.
CREATE TABLE IF NOT EXISTS notification_reads (
  notification_id TEXT NOT NULL REFERENCES notifications (id) ON DELETE CASCADE,
  user_id         TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  read_at         INTEGER NOT NULL,
  PRIMARY KEY (notification_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_notification_reads_user ON notification_reads (user_id, read_at DESC);

-- ------------------------------------------------------------ thông báo chung --
CREATE TABLE IF NOT EXISTS announcements (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL CHECK (LENGTH(TRIM(title)) BETWEEN 1 AND 200),
  body       TEXT NOT NULL,
  level      TEXT NOT NULL DEFAULT 'INFO' CHECK (level IN ('INFO', 'WARNING', 'CRITICAL')),
  audience   TEXT NOT NULL DEFAULT 'all' CHECK (audience IN ('all', 'users', 'admins')),
  is_active  INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  starts_at  INTEGER NOT NULL,
  ends_at    INTEGER,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (ends_at IS NULL OR ends_at > starts_at)
);

CREATE INDEX IF NOT EXISTS idx_announcements_active ON announcements (is_active, starts_at DESC);

-- ------------------------------------------------------------- cờ tính năng ----
CREATE TABLE IF NOT EXISTS feature_flags (
  key         TEXT PRIMARY KEY CHECK (LENGTH(key) BETWEEN 2 AND 64),
  description TEXT,
  is_enabled  INTEGER NOT NULL DEFAULT 0 CHECK (is_enabled IN (0, 1)),
  audience    TEXT NOT NULL DEFAULT 'all' CHECK (audience IN ('all', 'users', 'admins')),
  updated_at  INTEGER NOT NULL,
  updated_by  TEXT
);

-- ------------------------------------------------------- cấu hình website ------
-- `is_public = 1`: an toàn để trả cho client (tên site, cổng đăng ký…).
-- KHÔNG bao giờ lưu bí mật ở đây (secret nằm ở Worker Secrets).
CREATE TABLE IF NOT EXISTS system_settings (
  key         TEXT PRIMARY KEY CHECK (LENGTH(key) BETWEEN 2 AND 64),
  value       TEXT NOT NULL,
  kind        TEXT NOT NULL DEFAULT 'string'
              CHECK (kind IN ('string', 'number', 'boolean', 'json')),
  group_name  TEXT NOT NULL DEFAULT 'general' CHECK (LENGTH(group_name) BETWEEN 1 AND 32),
  description TEXT,
  is_public   INTEGER NOT NULL DEFAULT 0 CHECK (is_public IN (0, 1)),
  updated_at  INTEGER NOT NULL,
  updated_by  TEXT,
  CHECK (kind <> 'json' OR json_valid(value))
);

CREATE INDEX IF NOT EXISTS idx_system_settings_public ON system_settings (is_public, group_name);

-- -------------------------------------------------------------- bảo trì --------
CREATE TABLE IF NOT EXISTS maintenance_events (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL CHECK (LENGTH(TRIM(title)) BETWEEN 1 AND 200),
  message    TEXT,
  severity   TEXT NOT NULL DEFAULT 'INFO' CHECK (severity IN ('INFO', 'WARNING', 'CRITICAL')),
  starts_at  INTEGER NOT NULL,
  ends_at    INTEGER,
  is_active  INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_by TEXT,
  created_at INTEGER NOT NULL,
  CHECK (ends_at IS NULL OR ends_at > starts_at)
);

CREATE INDEX IF NOT EXISTS idx_maintenance_active ON maintenance_events (is_active, starts_at DESC);
