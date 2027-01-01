-- ============================================================================
-- SQL Studio — 0008 danh mục quyền Admin + quan sát hệ thống (observability)
--
-- `roles` và `user_roles` đã tồn tại (0001) nên KHÔNG tạo lại `admin_roles` /
-- `admin_user_roles`. Phần còn thiếu là DANH MỤC QUYỀN và ma trận vai trò–quyền:
--   admin_permissions       – mọi quyền trong worker/lib/rbac.ts
--   admin_role_permissions  – vai trò (roles.id) nào có quyền nào
-- Quyền thực thi vẫn do Worker quyết định (rbac.ts đọc lại từ D1 mỗi yêu cầu);
-- hai bảng này là nguồn dữ liệu để Admin tra cứu/kiểm toán ma trận quyền.
--
-- Về log: `audit_logs` (0001 + 0002) là NHẬT KÝ DUY NHẤT, chỉ ghi thêm, phân
-- loại bằng `category` + `level` (INFO/WARNING/ERROR/CRITICAL/SECURITY):
--   system_logs        → audit_logs (category = 'system' | 'storage' | …)
--   security_logs      → audit_logs (category = 'security', level = 'SECURITY')
--   admin_audit_logs   → audit_logs (actor_type = 'admin')
--   user_activity_logs → audit_logs (actor_type = 'user')
-- Tạo bảng riêng cho từng loại sẽ nhân đôi dữ liệu và làm log lệch nhau, nên
-- chỉ bổ sung cột `request_id` để truy vết theo yêu cầu HTTP.
--
-- Bảng MỚI thật sự khác chức năng: api_request_logs (log tầng HTTP),
-- system_metrics (chuỗi số liệu) và daily_usage_statistics (bảng tổng hợp ngày).
-- ============================================================================

-- ------------------------------------------------------------ danh mục quyền ---
CREATE TABLE IF NOT EXISTS admin_permissions (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE CHECK (LENGTH(name) BETWEEN 3 AND 64),
  group_name  TEXT NOT NULL CHECK (LENGTH(group_name) BETWEEN 1 AND 32),
  description TEXT,
  created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_admin_permissions_group ON admin_permissions (group_name);

-- ------------------------------------------------------ vai trò ↔ quyền -------
-- role_id trỏ tới `roles` (0001) — không tạo bảng vai trò thứ hai.
CREATE TABLE IF NOT EXISTS admin_role_permissions (
  role_id       TEXT NOT NULL REFERENCES roles (id) ON DELETE CASCADE,
  permission_id TEXT NOT NULL REFERENCES admin_permissions (id) ON DELETE CASCADE,
  granted_at    INTEGER NOT NULL,
  granted_by    TEXT,
  PRIMARY KEY (role_id, permission_id)
);

CREATE INDEX IF NOT EXISTS idx_admin_role_permissions_permission
  ON admin_role_permissions (permission_id);

-- ------------------------------------------------- truy vết yêu cầu trong log --
ALTER TABLE audit_logs ADD COLUMN request_id TEXT;
CREATE INDEX IF NOT EXISTS idx_audit_request ON audit_logs (request_id);

-- ------------------------------------------------------- log yêu cầu HTTP ------
-- Ghi best-effort ở worker/index.ts (một dòng / yêu cầu /api/*).
-- Không bao giờ ghi body, cookie, query chứa token hay header Authorization.
CREATE TABLE IF NOT EXISTS api_request_logs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id  TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  method      TEXT NOT NULL
              CHECK (method IN ('GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS')),
  path        TEXT NOT NULL,
  route       TEXT,
  status      INTEGER NOT NULL CHECK (status BETWEEN 100 AND 599),
  duration_ms INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  actor_type  TEXT NOT NULL DEFAULT 'anonymous'
              CHECK (actor_type IN ('anonymous', 'user', 'admin', 'system')),
  user_id     TEXT,
  ip          TEXT,
  error_code  TEXT
);

CREATE INDEX IF NOT EXISTS idx_api_request_created ON api_request_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_api_request_status ON api_request_logs (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_api_request_user ON api_request_logs (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_api_request_route ON api_request_logs (route, created_at DESC);

-- ------------------------------------------------------------- số liệu hệ thống -
CREATE TABLE IF NOT EXISTS system_metrics (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  captured_at INTEGER NOT NULL,
  metric      TEXT NOT NULL CHECK (LENGTH(metric) BETWEEN 2 AND 64),
  value       REAL NOT NULL,
  unit        TEXT,
  label       TEXT
);

CREATE INDEX IF NOT EXISTS idx_system_metrics_metric ON system_metrics (metric, captured_at DESC);

-- ------------------------------------------------------ tổng hợp theo ngày -----
-- `day` theo UTC, dạng 'YYYY-MM-DD'. Một dòng / ngày, ghi đè khi tính lại.
CREATE TABLE IF NOT EXISTS daily_usage_statistics (
  day            TEXT PRIMARY KEY CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  users_total    INTEGER NOT NULL DEFAULT 0 CHECK (users_total >= 0),
  users_new      INTEGER NOT NULL DEFAULT 0 CHECK (users_new >= 0),
  users_active   INTEGER NOT NULL DEFAULT 0 CHECK (users_active >= 0),
  projects_total INTEGER NOT NULL DEFAULT 0 CHECK (projects_total >= 0),
  ai_calls       INTEGER NOT NULL DEFAULT 0 CHECK (ai_calls >= 0),
  ai_errors      INTEGER NOT NULL DEFAULT 0 CHECK (ai_errors >= 0),
  ai_tokens      INTEGER NOT NULL DEFAULT 0 CHECK (ai_tokens >= 0),
  ai_cost_micros INTEGER NOT NULL DEFAULT 0 CHECK (ai_cost_micros >= 0),
  api_requests   INTEGER NOT NULL DEFAULT 0 CHECK (api_requests >= 0),
  api_errors     INTEGER NOT NULL DEFAULT 0 CHECK (api_errors >= 0),
  avg_latency_ms REAL,
  computed_at    INTEGER NOT NULL
);
