-- ============================================================================
-- SQL Studio — 0005 không gian làm việc & dự án (workspaces / projects)
--
-- `projects` đã tồn tại từ 0001 (dữ liệu ERD dạng JSON trong cột `data`) nên
-- migration này chỉ THÊM cột `workspace_id` (NULL = dự án cá nhân, đúng với
-- mọi dòng cũ) và bổ sung các bảng vệ tinh: thành viên, thiết lập, phiên bản,
-- nhật ký hoạt động.
--
-- Mỗi người dùng có một không gian dữ liệu riêng: `workspaces.is_personal = 1`
-- với ràng buộc duy nhất một workspace cá nhân / người dùng.
-- ============================================================================

-- --------------------------------------------------------- không gian làm việc -
CREATE TABLE IF NOT EXISTS workspaces (
  id          TEXT PRIMARY KEY,
  owner_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name        TEXT NOT NULL CHECK (LENGTH(TRIM(name)) BETWEEN 1 AND 120),
  slug        TEXT NOT NULL CHECK (LENGTH(slug) BETWEEN 1 AND 60),
  description TEXT,
  is_personal INTEGER NOT NULL DEFAULT 0 CHECK (is_personal IN (0, 1)),
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  archived_at INTEGER,
  UNIQUE (owner_id, slug)
);

CREATE INDEX IF NOT EXISTS idx_workspaces_owner ON workspaces (owner_id, updated_at DESC);
-- Tối đa MỘT workspace cá nhân cho mỗi người dùng (chỉ mục bộ phận duy nhất).
CREATE UNIQUE INDEX IF NOT EXISTS idx_workspaces_personal ON workspaces (owner_id) WHERE is_personal = 1;

-- ------------------------------------------------------- thành viên workspace --
CREATE TABLE IF NOT EXISTS workspace_members (
  workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role         TEXT NOT NULL DEFAULT 'viewer'
               CHECK (role IN ('owner', 'admin', 'editor', 'viewer')),
  invited_by   TEXT REFERENCES users (id) ON DELETE SET NULL,
  joined_at    INTEGER NOT NULL,
  -- Chặn thêm trùng thành viên trong cùng một workspace.
  PRIMARY KEY (workspace_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_workspace_members_user ON workspace_members (user_id, workspace_id);
CREATE INDEX IF NOT EXISTS idx_workspace_members_role ON workspace_members (workspace_id, role);

-- ---------------------------------------------------- gắn dự án vào workspace --
ALTER TABLE projects ADD COLUMN workspace_id TEXT REFERENCES workspaces (id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_projects_workspace ON projects (workspace_id, updated_at DESC);

-- ------------------------------------------------------------ thành viên dự án -
CREATE TABLE IF NOT EXISTS project_members (
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role       TEXT NOT NULL DEFAULT 'viewer'
             CHECK (role IN ('owner', 'admin', 'editor', 'viewer')),
  invited_by TEXT REFERENCES users (id) ON DELETE SET NULL,
  joined_at  INTEGER NOT NULL,
  PRIMARY KEY (project_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_project_members_user ON project_members (user_id, project_id);
CREATE INDEX IF NOT EXISTS idx_project_members_role ON project_members (project_id, role);

-- ------------------------------------------------------------- thiết lập dự án -
-- 1-1 với projects; khoá chính là project_id.
CREATE TABLE IF NOT EXISTS project_settings (
  project_id   TEXT PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
  visibility   TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'shared')),
  default_dbms TEXT NOT NULL DEFAULT 'mysql',
  settings     TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(settings)),
  updated_at   INTEGER NOT NULL,
  updated_by   TEXT REFERENCES users (id) ON DELETE SET NULL
);

-- -------------------------------------------------------------- phiên bản dự án -
CREATE TABLE IF NOT EXISTS project_versions (
  id             TEXT PRIMARY KEY,
  project_id     TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL CHECK (version_number > 0),
  label          TEXT,
  data           TEXT NOT NULL CHECK (json_valid(data)),
  table_count    INTEGER NOT NULL DEFAULT 0 CHECK (table_count >= 0),
  created_at     INTEGER NOT NULL,
  created_by     TEXT REFERENCES users (id) ON DELETE SET NULL,
  UNIQUE (project_id, version_number)
);

CREATE INDEX IF NOT EXISTS idx_project_versions_project ON project_versions (project_id, version_number DESC);

-- ---------------------------------------------------- nhật ký hoạt động dự án --
-- `project_id` cho phép NULL + ON DELETE SET NULL: xoá dự án không xoá mất lịch sử.
CREATE TABLE IF NOT EXISTS project_activity_logs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id   TEXT REFERENCES projects (id) ON DELETE SET NULL,
  user_id      TEXT REFERENCES users (id) ON DELETE SET NULL,
  action       TEXT NOT NULL,
  level        TEXT NOT NULL DEFAULT 'INFO'
               CHECK (level IN ('INFO', 'WARNING', 'ERROR', 'CRITICAL')),
  detail       TEXT CHECK (detail IS NULL OR json_valid(detail)),
  created_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_project_activity_project ON project_activity_logs (project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_project_activity_user ON project_activity_logs (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_project_activity_created ON project_activity_logs (created_at DESC);
