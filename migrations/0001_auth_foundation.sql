-- ============================================================================
-- SQL Studio — 0001 auth foundation
-- Tách biệt hoàn toàn danh tính / vai trò / session của User và Admin.
-- Thời gian lưu dạng INTEGER = số giây kể từ epoch UTC.
-- ============================================================================

-- ---------------------------------------------------------------- vai trò ---
CREATE TABLE IF NOT EXISTS roles (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  level       INTEGER NOT NULL,
  description TEXT
);

INSERT OR IGNORE INTO roles (id, name, level, description) VALUES
  ('role_user',        'USER',        10, 'Thành viên SQL Studio'),
  ('role_admin',       'ADMIN',       20, 'Quản trị vận hành'),
  ('role_super_admin', 'SUPER_ADMIN', 30, 'Toàn quyền quản trị và bảo mật');

-- -------------------------------------------------------------- người dùng --
CREATE TABLE IF NOT EXISTS users (
  id                 TEXT PRIMARY KEY,
  email              TEXT NOT NULL,
  email_normalized   TEXT NOT NULL UNIQUE,
  display_name       TEXT NOT NULL,
  password_hash      TEXT NOT NULL,   -- pbkdf2_sha256$<iters>$<salt_b64>$<hash_b64>
  recovery_code_hash TEXT,            -- SHA-256 (hex) của mã khôi phục dùng một lần
  status             TEXT NOT NULL DEFAULT 'active'
                     CHECK (status IN ('active', 'suspended')),
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  last_login_at      INTEGER
);

CREATE INDEX IF NOT EXISTS idx_users_created_at ON users (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_users_status     ON users (status);

CREATE TABLE IF NOT EXISTS user_roles (
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role_id     TEXT NOT NULL REFERENCES roles (id) ON DELETE RESTRICT,
  assigned_by TEXT,
  assigned_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, role_id)
);

CREATE INDEX IF NOT EXISTS idx_user_roles_role ON user_roles (role_id);

-- ------------------------------------------------------- session người dùng --
CREATE TABLE IF NOT EXISTS user_sessions (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash     TEXT NOT NULL UNIQUE,
  csrf_hash      TEXT NOT NULL,
  ip             TEXT,
  user_agent     TEXT,
  created_at     INTEGER NOT NULL,
  last_seen_at   INTEGER NOT NULL,
  expires_at     INTEGER NOT NULL,
  revoked_at     INTEGER,
  revoked_reason TEXT
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_user    ON user_sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_user_sessions_expires ON user_sessions (expires_at);

CREATE TABLE IF NOT EXISTS user_login_attempts (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  email_normalized TEXT,
  ip               TEXT,
  success          INTEGER NOT NULL DEFAULT 0,
  reason           TEXT,
  created_at       INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_user_attempts_email ON user_login_attempts (email_normalized, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_attempts_ip    ON user_login_attempts (ip, created_at DESC);

-- ------------------------------------------------- không dùng chung với User
CREATE TABLE IF NOT EXISTS admin_credentials (
  id              TEXT PRIMARY KEY,
  label           TEXT NOT NULL,
  key_hash        TEXT NOT NULL,   -- HMAC-SHA-256(pepper, secret) dạng hex
  key_fingerprint TEXT NOT NULL,   -- 12 ký tự đầu của SHA-256(secret), chỉ để hiển thị
  pepper_version  INTEGER NOT NULL DEFAULT 1,
  is_active       INTEGER NOT NULL DEFAULT 1,
  created_at      INTEGER NOT NULL,
  created_by      TEXT,
  revoked_at      INTEGER,
  revoked_by      TEXT,
  revoke_reason   TEXT
);

-- Chỉ được tồn tại tối đa MỘT khoá đang hiệu lực.
CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_credentials_single_active
  ON admin_credentials (is_active) WHERE is_active = 1;

CREATE TABLE IF NOT EXISTS admin_sessions (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash         TEXT NOT NULL UNIQUE,
  csrf_hash          TEXT NOT NULL,
  credential_id      TEXT REFERENCES admin_credentials (id) ON DELETE SET NULL,
  ip                 TEXT,
  user_agent         TEXT,
  created_at         INTEGER NOT NULL,
  last_seen_at       INTEGER NOT NULL,
  expires_at         INTEGER NOT NULL,   -- trần tuyệt đối
  idle_expires_at    INTEGER NOT NULL,   -- hết hạn khi không hoạt động (15 phút)
  secret_verified_at INTEGER,            -- lần xác thực lại Secret Key gần nhất
  revoked_at         INTEGER,
  revoked_by         TEXT,
  revoked_reason     TEXT
);

CREATE INDEX IF NOT EXISTS idx_admin_sessions_user ON admin_sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_idle ON admin_sessions (idle_expires_at);

CREATE TABLE IF NOT EXISTS admin_login_attempts (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  email_normalized TEXT,
  ip               TEXT,
  success          INTEGER NOT NULL DEFAULT 0,
  reason           TEXT,  -- ok | bad_email_password | bad_secret | not_admin | locked | no_secret_configured
  created_at       INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_admin_attempts_email ON admin_login_attempts (email_normalized, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_attempts_ip    ON admin_login_attempts (ip, created_at DESC);

-- ------------------------------------------------------------- audit logs ---
CREATE TABLE IF NOT EXISTS audit_logs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at  INTEGER NOT NULL,
  actor_type  TEXT NOT NULL,   -- anonymous | user | admin | system
  actor_id    TEXT,
  actor_email TEXT,
  actor_role  TEXT,
  category    TEXT NOT NULL,   -- auth | admin | security | project | converter | ai | storage
  action      TEXT NOT NULL,
  severity    TEXT NOT NULL DEFAULT 'info'
              CHECK (severity IN ('info', 'notice', 'warning', 'critical')),
  target_type TEXT,
  target_id   TEXT,
  ip          TEXT,
  user_agent  TEXT,
  metadata    TEXT             -- JSON đã lọc bí mật
);

CREATE INDEX IF NOT EXISTS idx_audit_created  ON audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_action   ON audit_logs (action, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_actor    ON audit_logs (actor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_category ON audit_logs (category, created_at DESC);

-- --------------------------------------------------- cấu hình bảo mật ------
CREATE TABLE IF NOT EXISTS security_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT
);

INSERT OR IGNORE INTO security_settings (key, value, updated_at) VALUES
  ('admin_login_enabled',        '1',     0),
  ('admin_idle_timeout_seconds', '900',   0),
  ('admin_session_max_seconds',  '28800', 0),
  ('user_session_idle_seconds',  '604800', 0),
  ('user_session_max_seconds',   '2592000', 0),
  ('max_failed_logins',          '5',     0),
  ('lockout_seconds',            '900',   0),
  ('secret_probe_threshold',     '3',     0),
  ('secret_step_up_seconds',     '600',   0);

-- ----------------------------------------------------- dự án người dùng ----
CREATE TABLE IF NOT EXISTS projects (
  id          TEXT PRIMARY KEY,
  owner_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  dbms        TEXT NOT NULL DEFAULT 'mysql',
  description TEXT,
  data        TEXT NOT NULL,
  table_count INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_projects_owner   ON projects (owner_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_projects_updated ON projects (updated_at DESC);
