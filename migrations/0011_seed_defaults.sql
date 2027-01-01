-- ============================================================================
-- SQL Studio — 0011 dữ liệu mặc định (seed) — chạy lại nhiều lần vẫn an toàn
--
-- Nội dung: danh mục quyền Admin, ma trận vai trò–quyền (khớp 1-1 với
-- worker/lib/rbac.ts), cấu hình website công khai, cờ tính năng.
--
-- KHÔNG có ở đây: tài khoản Admin, mật khẩu, mã khôi phục hay API key. Super
-- Admin đầu tiên phải được tạo bằng quy trình bootstrap có kiểm soát:
--   npm run bootstrap:admin   (cần Worker secret BOOTSTRAP_TOKEN)
-- DeepSeek đã được tạo sẵn ở 0003 ở trạng thái TẮT và KHÔNG có khoá; Admin dán
-- khoá thật trong trang Quản lý AI (khoá được mã hoá AES-256-GCM trong Worker).
-- ============================================================================

-- ------------------------------------------------------- danh mục quyền ---------
INSERT OR IGNORE INTO admin_permissions (id, name, group_name, description, created_at) VALUES
  ('perm_studio_use',      'studio.use',      'studio',   'Sử dụng trình thiết kế SQL trong studio', 0),
  ('perm_projects_own',    'projects.own',    'projects', 'Tạo và quản lý dự án của chính mình', 0),
  ('perm_admin_access',    'admin.access',    'admin',    'Vào được khu vực quản trị', 0),
  ('perm_users_read',      'users.read',      'admin',    'Xem danh sách và hồ sơ người dùng', 0),
  ('perm_users_manage',    'users.manage',    'admin',    'Khoá / mở khoá tài khoản người dùng', 0),
  ('perm_projects_readall','projects.readAll','projects', 'Xem mọi dự án trong hệ thống', 0),
  ('perm_projects_manage', 'projects.manage', 'projects', 'Khoá / mở khoá / xoá dự án của người khác', 0),
  ('perm_ai_monitor',      'ai.monitor',      'ai',       'Xem thống kê và log AI', 0),
  ('perm_ai_manage',       'ai.manage',       'ai',       'Bật/tắt AI, quản lý provider và model', 0),
  ('perm_ai_keys',         'ai.keys',         'ai',       'Thêm / xoá API key của nhà cung cấp AI', 0),
  ('perm_ai_policy',       'ai.policy',       'ai',       'Sửa chính sách và hạn mức AI', 0),
  ('perm_dbms_manage',     'dbms.manage',     'system',   'Quản lý danh mục hệ quản trị CSDL', 0),
  ('perm_storage_manage',  'storage.manage',  'storage',  'Xem và quản lý kho tệp xuất (R2)', 0),
  ('perm_system_read',     'system.read',     'system',   'Xem trạng thái hệ thống', 0),
  ('perm_audit_read',      'audit.read',      'audit',    'Xem nhật ký hệ thống', 0),
  ('perm_admins_manage',   'admins.manage',   'admin',    'Quản lý danh sách quản trị viên', 0),
  ('perm_roles_assign',    'roles.assign',    'admin',    'Gán / gỡ vai trò cho người dùng', 0),
  ('perm_security_manage', 'security.manage', 'security', 'Sửa thiết lập bảo mật', 0),
  ('perm_sessions_revoke', 'sessions.revoke', 'security', 'Thu hồi phiên đăng nhập', 0),
  ('perm_secretkey_manage','secretKey.manage','security', 'Xoay / thu hồi Admin Secret Key', 0);

-- --------------------------------------------------- ma trận vai trò–quyền ------
-- Nguồn sự thật của việc kiểm quyền vẫn là worker/lib/rbac.ts (đọc lại từ D1 ở
-- mỗi yêu cầu); bảng này phản ánh đúng ma trận đó để tra cứu và kiểm toán.
INSERT OR IGNORE INTO admin_role_permissions (role_id, permission_id, granted_at, granted_by)
  SELECT 'role_user', p.id, 0, NULL FROM admin_permissions p
   WHERE p.name IN ('studio.use', 'projects.own');

INSERT OR IGNORE INTO admin_role_permissions (role_id, permission_id, granted_at, granted_by)
  SELECT 'role_admin', p.id, 0, NULL FROM admin_permissions p
   WHERE p.name IN (
     'studio.use', 'projects.own', 'admin.access', 'users.read', 'users.manage',
     'projects.readAll', 'projects.manage', 'ai.monitor', 'ai.manage',
     'dbms.manage', 'storage.manage', 'system.read', 'audit.read'
   );

INSERT OR IGNORE INTO admin_role_permissions (role_id, permission_id, granted_at, granted_by)
  SELECT 'role_super_admin', p.id, 0, NULL FROM admin_permissions p;

-- ----------------------------------------------------- cấu hình website --------
-- Chỉ ghi nhận cấu hình an toàn, mô tả đúng hành vi hiện tại của Worker.
INSERT OR IGNORE INTO system_settings (key, value, kind, group_name, description, is_public, updated_at) VALUES
  ('site_name',            'USaD SQL Studio',        'string',  'general', 'Tên hiển thị của website', 1, 0),
  ('site_description',     'Thiết kế và sinh mã cơ sở dữ liệu trực quan', 'string', 'general', 'Mô tả ngắn hiển thị ngoài giao diện', 1, 0),
  ('registration_enabled', '1',                      'boolean', 'auth',    'Cho phép đăng ký tài khoản mới', 0, 0),
  ('maintenance_mode',     '0',                      'boolean', 'system',  'Chế độ bảo trì (Worker vẫn phục vụ API)', 0, 0),
  ('ai_default_provider',  'deepseek',               'string',  'ai',      'Nhà cung cấp AI duy nhất của hệ thống', 0, 0),
  ('admin_path',           '/internal/a8f92d71c6e84b/admin', 'string', 'admin', 'Đường dẫn quản trị cố định — KHÔNG đổi', 0, 0),
  ('storage_max_file_bytes','6000000',               'number',  'storage', 'Kích thước tệp xuất tối đa (byte) — khớp worker/repo/files.ts', 0, 0),
  ('max_files_per_user',   '200',                    'number',  'storage', 'Số tệp tối đa trong Kho SQL của một người dùng — khớp worker/repo/files.ts', 0, 0);

-- ------------------------------------------------------- cờ tính năng ----------
-- Mặc định TẮT cho mọi tính năng chưa mở; bật bằng quyết định của Admin.
INSERT OR IGNORE INTO feature_flags (key, description, is_enabled, audience, updated_at) VALUES
  ('ai.assistant',            'Trợ lý AI trong studio — vẫn phụ thuộc công tắc ai_settings.ai_enabled', 0, 'all', 0),
  ('sql.cloud_documents',     'Lưu tài liệu SQL trên D1 (sql_documents) — API chưa mở', 0, 'all', 0),
  ('workspace.collaboration', 'Chia sẻ workspace / dự án cho thành viên khác', 0, 'all', 0),
  ('oauth.login',             'Đăng nhập bằng Google / GitHub / Discord / Facebook (cần client id + secret)', 0, 'all', 0),
  ('maintenance.banner',      'Hiển thị thông báo bảo trì cho người dùng', 0, 'all', 0);
