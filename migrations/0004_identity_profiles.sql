-- ============================================================================
-- SQL Studio — 0004 hồ sơ danh tính (identity & profile)
--
-- Nguyên tắc: KHÔNG xoá, KHÔNG dựng lại bảng đang có dữ liệu.
--  * `users` đã tồn tại (0001) → chỉ ADD COLUMN + index, giữ nguyên mọi dòng cũ.
--  * Vai trò vẫn chuẩn hoá qua `roles` + `user_roles` (không thêm cột `role`
--    trùng lặp trên `users`).
--  * Phiên đăng nhập vẫn là `user_sessions` (0001) — đã có token_hash UNIQUE,
--    expires_at, revoked_at; không tạo bảng `auth_sessions` trùng chức năng.
--  * Liên kết OAuth vẫn là `oauth_identities` (0003); không tạo `oauth_accounts`.
--
-- Bổ sung mới: hồ sơ mở rộng, tuỳ chọn người dùng và hai bảng token dùng cho
-- luồng đặt lại mật khẩu / xác minh email (hiện luồng khôi phục dùng mã khôi
-- phục một lần trong `users.recovery_code_hash`; bảng token đã sẵn sàng khi có
-- dịch vụ gửi mail).
-- ============================================================================

-- ------------------------------------------------------ mở rộng bảng users ---
-- Tất cả cột mới đều có giá trị mặc định an toàn cho dữ liệu đang tồn tại.
ALTER TABLE users ADD COLUMN username TEXT;
ALTER TABLE users ADD COLUMN avatar_url TEXT;
ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0
  CHECK (email_verified IN (0, 1));
ALTER TABLE users ADD COLUMN locale TEXT;

-- Username là duy nhất nhưng KHÔNG bắt buộc (tài khoản cũ chưa có username).
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username
  ON users (username) WHERE username IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);
CREATE INDEX IF NOT EXISTS idx_users_last_login ON users (last_login_at DESC);

-- ----------------------------------------------------------- hồ sơ mở rộng ---
-- Quan hệ 1-1 với users; xoá user thì hồ sơ đi theo (ON DELETE CASCADE).
CREATE TABLE IF NOT EXISTS user_profiles (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
  full_name   TEXT,
  bio         TEXT CHECK (bio IS NULL OR LENGTH(bio) <= 500),
  timezone    TEXT NOT NULL DEFAULT 'UTC' CHECK (LENGTH(timezone) BETWEEN 1 AND 64),
  language    TEXT NOT NULL DEFAULT 'vi' CHECK (LENGTH(language) BETWEEN 2 AND 16),
  preferences TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(preferences)),
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_user_profiles_language ON user_profiles (language);

-- ------------------------------------------------------- tuỳ chọn người dùng -
-- Khoá chính là chính user_id (quan hệ 1-1, không cần id riêng).
CREATE TABLE IF NOT EXISTS user_preferences (
  user_id             TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  theme               TEXT NOT NULL DEFAULT 'system'
                      CHECK (theme IN ('system', 'light', 'dark')),
  language            TEXT NOT NULL DEFAULT 'vi' CHECK (LENGTH(language) BETWEEN 2 AND 16),
  editor_font_size    INTEGER NOT NULL DEFAULT 14 CHECK (editor_font_size BETWEEN 10 AND 32),
  notifications_email INTEGER NOT NULL DEFAULT 1 CHECK (notifications_email IN (0, 1)),
  preferences         TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(preferences)),
  updated_at          INTEGER NOT NULL
);

-- ------------------------------------------------------ token đặt lại mật khẩu -
-- Chỉ lưu BĂM của token (token_hash), không bao giờ lưu token gốc.
CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  used_at    INTEGER,
  created_at INTEGER NOT NULL,
  ip         TEXT,
  CHECK (used_at IS NULL OR used_at >= created_at)
);

CREATE INDEX IF NOT EXISTS idx_password_reset_user ON password_reset_tokens (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_password_reset_expires ON password_reset_tokens (expires_at);

-- ------------------------------------------------------- token xác minh email -
CREATE TABLE IF NOT EXISTS email_verification_tokens (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  email      TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  used_at    INTEGER,
  created_at INTEGER NOT NULL,
  CHECK (used_at IS NULL OR used_at >= created_at)
);

CREATE INDEX IF NOT EXISTS idx_email_verification_user ON email_verification_tokens (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_verification_expires ON email_verification_tokens (expires_at);
