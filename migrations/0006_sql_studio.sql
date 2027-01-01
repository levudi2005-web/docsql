-- ============================================================================
-- SQL Studio — 0006 thư viện SQL (SQL documents / folders / tags / history)
--
-- Nhóm bảng này KHÔNG trùng với `projects`: `projects.data` là mô hình ERD của
-- một dự án, còn `sql_documents` là từng câu lệnh / script SQL được lưu, gắn thẻ,
-- đặt trong thư mục, có phiên bản và lịch sử thực thi.
--
-- Ghi chú bảo mật: lịch sử thực thi KHÔNG lưu chuỗi kết nối, mật khẩu hay dữ
-- liệu bí mật. `sql_execution_results.result_preview` bị giới hạn độ dài và
-- người gọi phải tự lọc bí mật trước khi ghi (xem worker/lib/aiRedact.ts).
-- ============================================================================

-- --------------------------------------------------------------- thư mục SQL ---
CREATE TABLE IF NOT EXISTS sql_folders (
  id          TEXT PRIMARY KEY,
  owner_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  parent_id   TEXT REFERENCES sql_folders (id) ON DELETE CASCADE,
  folder_name TEXT NOT NULL CHECK (LENGTH(TRIM(folder_name)) BETWEEN 1 AND 120),
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  CHECK (parent_id IS NULL OR parent_id <> id)
);

CREATE INDEX IF NOT EXISTS idx_sql_folders_owner ON sql_folders (owner_id, parent_id);
-- Tên thư mục không trùng trong cùng cấp (NULL không so sánh được trong UNIQUE
-- thường nên dùng hai chỉ mục bộ phận).
CREATE UNIQUE INDEX IF NOT EXISTS idx_sql_folders_root_name
  ON sql_folders (owner_id, folder_name) WHERE parent_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_sql_folders_child_name
  ON sql_folders (owner_id, parent_id, folder_name) WHERE parent_id IS NOT NULL;

-- ------------------------------------------------------------- tài liệu SQL ----
CREATE TABLE IF NOT EXISTS sql_documents (
  id          TEXT PRIMARY KEY,
  owner_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  project_id  TEXT REFERENCES projects (id) ON DELETE SET NULL,
  folder_id   TEXT REFERENCES sql_folders (id) ON DELETE SET NULL,
  title       TEXT NOT NULL CHECK (LENGTH(TRIM(title)) BETWEEN 1 AND 200),
  description TEXT,
  sql_content TEXT NOT NULL DEFAULT '',
  dbms_type   TEXT NOT NULL DEFAULT 'mysql' CHECK (LENGTH(dbms_type) BETWEEN 1 AND 32),
  is_favorite INTEGER NOT NULL DEFAULT 0 CHECK (is_favorite IN (0, 1)),
  is_archived INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0, 1)),
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  deleted_at  INTEGER
);

CREATE INDEX IF NOT EXISTS idx_sql_documents_owner ON sql_documents (owner_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_sql_documents_project ON sql_documents (project_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_sql_documents_folder ON sql_documents (folder_id);
CREATE INDEX IF NOT EXISTS idx_sql_documents_favorite ON sql_documents (owner_id, is_favorite, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_sql_documents_title ON sql_documents (owner_id, title);

-- --------------------------------------------------------- phiên bản tài liệu ---
CREATE TABLE IF NOT EXISTS sql_document_versions (
  id             TEXT PRIMARY KEY,
  document_id    TEXT NOT NULL REFERENCES sql_documents (id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL CHECK (version_number > 0),
  sql_content    TEXT NOT NULL,
  note           TEXT,
  created_at     INTEGER NOT NULL,
  created_by     TEXT REFERENCES users (id) ON DELETE SET NULL,
  UNIQUE (document_id, version_number)
);

CREATE INDEX IF NOT EXISTS idx_sql_doc_versions_document
  ON sql_document_versions (document_id, version_number DESC);

-- ------------------------------------------------------------------ thẻ (tag) --
CREATE TABLE IF NOT EXISTS sql_tags (
  id         TEXT PRIMARY KEY,
  owner_id   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name       TEXT NOT NULL CHECK (LENGTH(TRIM(name)) BETWEEN 1 AND 40),
  color      TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (owner_id, name)
);

CREATE TABLE IF NOT EXISTS sql_document_tags (
  document_id TEXT NOT NULL REFERENCES sql_documents (id) ON DELETE CASCADE,
  tag_id      TEXT NOT NULL REFERENCES sql_tags (id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (document_id, tag_id)
);

CREATE INDEX IF NOT EXISTS idx_sql_document_tags_tag ON sql_document_tags (tag_id);

-- ------------------------------------------------------------ lịch sử thực thi -
CREATE TABLE IF NOT EXISTS sql_execution_history (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  document_id     TEXT REFERENCES sql_documents (id) ON DELETE SET NULL,
  project_id      TEXT REFERENCES projects (id) ON DELETE SET NULL,
  dbms_type       TEXT NOT NULL DEFAULT 'mysql',
  statement_count INTEGER NOT NULL DEFAULT 0 CHECK (statement_count >= 0),
  status          TEXT NOT NULL DEFAULT 'success'
                  CHECK (status IN ('success', 'error', 'cancelled')),
  error_code      TEXT,
  duration_ms     INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  row_count       INTEGER NOT NULL DEFAULT 0 CHECK (row_count >= 0),
  executed_at     INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sql_exec_user ON sql_execution_history (user_id, executed_at DESC);
CREATE INDEX IF NOT EXISTS idx_sql_exec_document ON sql_execution_history (document_id, executed_at DESC);

CREATE TABLE IF NOT EXISTS sql_execution_results (
  id              TEXT PRIMARY KEY,
  execution_id    TEXT NOT NULL REFERENCES sql_execution_history (id) ON DELETE CASCADE,
  statement_index INTEGER NOT NULL DEFAULT 0 CHECK (statement_index >= 0),
  statement_kind  TEXT,
  row_count       INTEGER NOT NULL DEFAULT 0 CHECK (row_count >= 0),
  truncated       INTEGER NOT NULL DEFAULT 0 CHECK (truncated IN (0, 1)),
  result_preview  TEXT CHECK (result_preview IS NULL OR LENGTH(result_preview) <= 4000),
  created_at      INTEGER NOT NULL,
  UNIQUE (execution_id, statement_index)
);

-- -------------------------------------------------------------- mẫu SQL sẵn ----
-- owner_id NULL = mẫu hệ thống (mọi người dùng đọc được).
CREATE TABLE IF NOT EXISTS sql_templates (
  id          TEXT PRIMARY KEY,
  owner_id    TEXT REFERENCES users (id) ON DELETE CASCADE,
  title       TEXT NOT NULL CHECK (LENGTH(TRIM(title)) BETWEEN 1 AND 200),
  description TEXT,
  dbms_type   TEXT NOT NULL DEFAULT 'any',
  category    TEXT,
  sql_content TEXT NOT NULL,
  is_public   INTEGER NOT NULL DEFAULT 0 CHECK (is_public IN (0, 1)),
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  CHECK (owner_id IS NOT NULL OR is_public = 1)
);

CREATE INDEX IF NOT EXISTS idx_sql_templates_owner ON sql_templates (owner_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_sql_templates_public ON sql_templates (is_public, dbms_type);
