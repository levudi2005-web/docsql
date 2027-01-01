-- ============================================================================
-- SQL Studio — 0010 trigger đồng bộ, ràng buộc bổ sung & backfill an toàn
--
-- Mọi câu lệnh ở đây đều KHÔNG phá dữ liệu cũ:
--  * INSERT OR IGNORE … SELECT  → chỉ điền dòng còn thiếu cho dữ liệu đang có.
--  * Trigger AFTER INSERT       → giữ dữ liệu vệ tinh luôn khớp với bảng chính
--                                 kể từ sau migration này.
-- ============================================================================

-- --------------------------------------------- backfill cho dữ liệu đang tồn tại
INSERT OR IGNORE INTO user_profiles (id, user_id, full_name, created_at, updated_at)
  SELECT 'upr_' || u.id, u.id, COALESCE(u.username, u.display_name), u.created_at, u.created_at
  FROM users u;

INSERT OR IGNORE INTO user_preferences (user_id, updated_at)
  SELECT u.id, u.created_at FROM users u;

INSERT OR IGNORE INTO ai_user_settings (user_id, updated_at)
  SELECT u.id, u.created_at FROM users u;

INSERT OR IGNORE INTO workspaces (id, owner_id, name, slug, description, is_personal, created_at, updated_at)
  SELECT 'wsp_' || u.id, u.id, 'Không gian cá nhân', 'personal', NULL, 1, u.created_at, u.created_at
  FROM users u;

INSERT OR IGNORE INTO workspace_members (workspace_id, user_id, role, joined_at)
  SELECT 'wsp_' || u.id, u.id, 'owner', u.created_at FROM users u;

INSERT OR IGNORE INTO project_settings (project_id, visibility, default_dbms, settings, updated_at)
  SELECT p.id, 'private', p.dbms, '{}', p.updated_at FROM projects p;

-- ------------------------------------------------------------ ràng buộc thêm ----
-- Đúng một owner / workspace và / dự án (chỉ mục bộ phận).
CREATE UNIQUE INDEX IF NOT EXISTS idx_workspace_members_single_owner
  ON workspace_members (workspace_id) WHERE role = 'owner';
CREATE UNIQUE INDEX IF NOT EXISTS idx_project_members_single_owner
  ON project_members (project_id) WHERE role = 'owner';

-- --------------------------------------------------- tài khoản mới: dữ liệu kèm -
-- Mỗi tài khoản mới có ngay: hồ sơ, tuỳ chọn, thiết lập AI, không gian dữ liệu
-- cá nhân và tư cách owner của không gian đó.
CREATE TRIGGER IF NOT EXISTS trg_users_defaults
AFTER INSERT ON users
BEGIN
  INSERT OR IGNORE INTO user_profiles (id, user_id, full_name, created_at, updated_at)
    VALUES ('upr_' || NEW.id, NEW.id, COALESCE(NEW.username, NEW.display_name), NEW.created_at, NEW.created_at);
  INSERT OR IGNORE INTO user_preferences (user_id, updated_at)
    VALUES (NEW.id, NEW.created_at);
  INSERT OR IGNORE INTO ai_user_settings (user_id, updated_at)
    VALUES (NEW.id, NEW.created_at);
  INSERT OR IGNORE INTO workspaces (id, owner_id, name, slug, description, is_personal, created_at, updated_at)
    VALUES ('wsp_' || NEW.id, NEW.id, 'Không gian cá nhân', 'personal', NULL, 1, NEW.created_at, NEW.created_at);
  INSERT OR IGNORE INTO workspace_members (workspace_id, user_id, role, joined_at)
    VALUES ('wsp_' || NEW.id, NEW.id, 'owner', NEW.created_at);
END;

-- Mỗi dự án mới có sẵn một dòng thiết lập riêng.
CREATE TRIGGER IF NOT EXISTS trg_projects_settings
AFTER INSERT ON projects
BEGIN
  INSERT OR IGNORE INTO project_settings (project_id, visibility, default_dbms, settings, updated_at)
    VALUES (NEW.id, 'private', NEW.dbms, '{}', NEW.updated_at);
END;

-- ------------------------------------------------------------ log chỉ ghi thêm -
-- `audit_logs` là bằng chứng kiểm toán: không cho sửa dòng đã ghi.
-- (DELETE vẫn được phép để có thể dọn theo thời hạn lưu trữ.)
CREATE TRIGGER IF NOT EXISTS trg_audit_logs_append_only
BEFORE UPDATE ON audit_logs
BEGIN
  SELECT RAISE(ABORT, 'audit_logs_append_only');
END;
