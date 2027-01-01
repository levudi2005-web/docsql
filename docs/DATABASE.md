# USaD SQL Studio — Thiết kế Cơ sở dữ liệu (Cloudflare D1)

Tài liệu tầng dữ liệu: D1 lưu dữ liệu hệ thống và metadata; SQL tùy ý của người dùng chỉ chạy
trong SQLite Durable Object riêng cho từng workspace. Worker xác thực session/ownership trước
khi gọi sandbox. Không có D1 database-per-user và không chạy SQL người dùng trên D1 hệ thống.

- Công nghệ: **Cloudflare D1** (SQLite) + **SQLite-backed Durable Objects** + Workers.
- Không MySQL / MariaDB / PostgreSQL, không Docker, không database server ngoài Cloudflare.
- Tên database trong `wrangler.jsonc`: `docsql-auth`, binding `DB`, thư mục `migrations/`.
- SQL Playground chỉ cung cấp adapter **SQLite**; D1 giữ nguyên ID hiện có.

## 1. Trạng thái hiện tại (đo được, không phải ước lượng)

| Hạng mục | Giá trị |
| --- | --- |
| Migration | **13 tệp** (`0001` → `0013`), áp dụng đúng thứ tự tên tệp |
| Bảng D1 | **57** bảng nghiệp vụ (+ `d1_migrations` do Wrangler tạo) |
| Chỉ mục D1 | **91** (gồm các chỉ mục bộ phận duy nhất) |
| Trigger | **3** (tạo dữ liệu kèm cho tài khoản, thiết lập dự án, log chỉ ghi thêm) |
| Khoá ngoại | `PRAGMA foreign_key_check` → **rỗng** |
| Bộ test | `npm test` → **94/94 pass** (gồm 11 ca schema và 6 ca SQL workspace) |
| Kiểm chứng schema | Bộ test SQLite áp dụng đủ 13 migration; triển khai remote chưa chạy |

## 2. Nguyên tắc thiết kế

1. **Không phá dữ liệu đang có.** Không `DROP`, không dựng lại bảng cũ. Mọi thay đổi trên bảng
   đã tồn tại chỉ là `ALTER TABLE … ADD COLUMN` (có mặc định an toàn) + `CREATE INDEX`.
2. **Không tạo bảng trùng chức năng.** Nếu một khái niệm đã có bảng, dùng lại bảng đó
   (xem §3). Chỉ tạo bảng mới cho khái niệm chưa tồn tại.
3. **Toàn vẹn dữ liệu ở tầng CSDL.** Khoá ngoại có `ON DELETE` rõ ràng, `UNIQUE`/`CHECK`
   cho giá trị hợp lệ, `CHECK (json_valid(col))` cho cột JSON, `CHECK (col IN (0,1))` cho boolean.
4. **Cô lập theo người dùng.** Mọi bảng dữ liệu người dùng đều có `user_id`/`owner_id` và
   luôn được truy vấn kèm điều kiện chủ sở hữu lấy từ **phiên đã xác thực**.
5. **Không lưu bí mật.** Không có mật khẩu, token phiên, mã khôi phục, API key dạng bản rõ:
   chỉ lưu băm (`*_hash`), hoặc bản mã AES-256-GCM (`ai_credentials.key_cipher`).
   API key nhà cung cấp AI và các secret khác nằm ở **Worker Secrets**, không nằm trong D1.
6. **Thời gian**: mọi mốc thời gian là `INTEGER` = giây epoch UTC (đúng quy ước đã dùng từ 0001);
   riêng khoá ngày của bảng tổng hợp là `TEXT 'YYYY-MM-DD'` (UTC).

## 3. Ánh xạ yêu cầu → bảng thực tế

Nhiều khái niệm trong bản yêu cầu đã tồn tại trong schema (0001–0003). Thay vì tạo bảng thứ hai
cùng chức năng, hệ thống **dùng lại** bảng đang chạy và chỉ bổ sung phần còn thiếu:

| Khái niệm yêu cầu | Hiện thực trong CSDL | Ghi chú |
| --- | --- | --- |
| `users` (username, avatar_url, email_verified, role) | `users` + 4 cột mới | `role` suy ra từ `user_roles`+`roles` (không thêm cột `role` trùng lặp) |
| `user_profiles` | `user_profiles` (mới) | 1-1 với `users`, tự tạo bằng trigger |
| `auth_sessions` | `user_sessions` (đã có) | đã có `token_hash UNIQUE`, `expires_at`, `revoked_at` |
| `oauth_accounts` | `oauth_identities` (đã có) | `UNIQUE (provider, provider_account_id)` |
| `password_reset_tokens` | `password_reset_tokens` (mới) | luồng hiện tại dùng mã khôi phục; bảng token sẵn sàng khi có dịch vụ mail |
| `email_verification_tokens` | `email_verification_tokens` (mới) | như trên |
| `login_attempts` | `user_login_attempts` + `admin_login_attempts` | khoá theo `email_normalized` + `ip`, đã có bộ đếm khoá tạm thời |
| `workspaces`, `workspace_members` | **mới** | mỗi tài khoản có 1 workspace cá nhân (trigger + `UNIQUE` bộ phận) |
| `projects` | `projects` (đã có) + `workspace_id` | `projects.data` giữ nguyên JSON ERD |
| `project_members/settings/versions/activity_logs` | **mới** | |
| `sql_documents` … `sql_templates` | **mới** (nhóm 0006) | tài liệu/script SQL; không thực thi trực tiếp trên D1 |
| `sql_workspaces`, `sql_saved_queries`, `sql_query_history` | **mới** (nhóm 0013) | metadata; database SQLite thực tế thuộc Durable Object |
| `ai_providers`, `ai_models`, `ai_conversations`, `ai_messages` | đã có | |
| `ai_global_settings` | `ai_settings` | công tắc + hạn mức toàn hệ thống |
| `ai_usage_records` | `ai_usage_logs` | đã có `user_id`, `request_id`, token, latency, cost, error_code |
| `ai_user_settings` | **mới** | bật/tắt AI và hạn mức theo từng tài khoản |
| `ai_message_attachments`, `ai_tool_calls` | **mới** | tệp đính kèm message, function-calling |
| `ai_quotas` | *(không tạo)* | hạn mức đã ở `ai_settings`, `ai_providers.daily_*`, `ai_models.daily_*`, `ai_user_settings.daily_*` |
| `ai_rate_limits` | *(không tạo)* | đã có `ai_inflight` (đồng thời) + đếm `ai_usage_logs` theo ngày |
| `ai_error_logs` | *(không tạo)* | `ai_usage_logs` đã ghi `status='error'`, `error_code`, `http_status` |
| `admin_roles`, `admin_user_roles` | `roles`, `user_roles` | không tạo bảng vai trò thứ hai |
| `admin_permissions`, `admin_role_permissions` | **mới** | danh mục quyền + ma trận, seed khớp 1-1 với `worker/lib/rbac.ts` |
| `admin_audit_logs`, `system_logs`, `security_logs`, `user_activity_logs` | `audit_logs` (đã có) | **một** nhật ký chỉ ghi thêm, phân loại bằng `category` + `level` (INFO/WARNING/ERROR/CRITICAL/SECURITY) |
| `api_request_logs` | **mới** | log tầng HTTP kèm `request_id` (khác bản chất với audit nghiệp vụ) |
| `system_metrics`, `daily_usage_statistics` | **mới** | chuỗi số liệu + bảng tổng hợp ngày (idempotent) |
| `notifications`, `notification_reads`, `announcements`, `feature_flags`, `system_settings`, `maintenance_events` | **mới** | |
| `user_preferences` | **mới** | giao diện/ngôn ngữ theo tài khoản (bảo mật vẫn ở `security_settings`) |

> Vì sao gộp log: một sự kiện chỉ được ghi **một lần**; tách 4 bảng log sẽ nhân đôi dữ liệu,
> làm lệch nhau khi truy vấn và phá vỡ trang “Logs hệ thống” đang đọc `audit_logs`.

## 4. Danh sách bảng (54) theo nhóm

Ký hiệu: **●** = Worker đọc/ghi trực tiếp · **◐** = được ghi tự động bằng trigger của CSDL ·
**◔** = có dữ liệu seed, chưa có writer/reader trong mã · **○** = đã sẵn sàng schema + ràng buộc,
chưa có writer (chờ tính năng tương ứng — xem §12).

### 4.1 Tài khoản & xác thực (14)

| Bảng | Chức năng | |
| --- | --- | --- |
| `users` | Tài khoản: email, username, display_name, avatar_url, password_hash, recovery_code_hash, status, email_verified, locale, last_login_at | ● |
| `roles` | 3 vai trò hệ thống: USER(10) · ADMIN(20) · SUPER_ADMIN(30) | ● |
| `user_roles` | Gán vai trò (PK ghép `user_id + role_id`) | ● |
| `user_sessions` | Phiên người dùng: `token_hash`, `csrf_hash`, hạn dùng, thu hồi | ● |
| `user_login_attempts` | Lịch sử đăng nhập (email + IP) phục vụ chống dò mật khẩu | ● |
| `admin_credentials` | Admin Secret Key (HMAC-SHA-256 + pepper), tối đa 1 khoá hiệu lực | ● |
| `admin_sessions` | Phiên quản trị riêng: trần tuyệt đối + hết hạn khi rỗi | ● |
| `admin_login_attempts` | Lịch sử đăng nhập quản trị | ● |
| `user_profiles` | Hồ sơ mở rộng 1-1: full_name, bio, timezone, language, preferences (JSON) | ◐ |
| `user_preferences` | Tuỳ chọn giao diện/ngôn ngữ/email (PK = `user_id`) | ◐ |
| `password_reset_tokens` | Token đặt lại mật khẩu (chỉ lưu băm, một lần, có hạn) | ○ |
| `email_verification_tokens` | Token xác minh email (chỉ lưu băm) | ○ |
| `oauth_identities` | Liên kết Google/GitHub/Discord/Facebook (unique theo provider + account) | ● |
| `oauth_states` | State PKCE dùng một lần cho luồng OAuth | ● |

### 4.2 Không gian làm việc & dự án (7)

| Bảng | Chức năng | |
| --- | --- | --- |
| `workspaces` | Không gian dữ liệu; tối đa 1 workspace cá nhân / tài khoản | ◐ |
| `workspace_members` | Thành viên + vai trò `owner/admin/editor/viewer`, tối đa 1 owner | ◐ |
| `projects` | Dự án ERD của tài khoản (`data` JSON), khoá/mở khoá bởi Admin, gắn workspace | ● |
| `project_members` | Chia sẻ dự án theo vai trò, tối đa 1 owner | ○ |
| `project_settings` | Thiết lập riêng của dự án (`visibility`, `default_dbms`, JSON) | ◐ |
| `project_versions` | Phiên bản ERD (`data` JSON) + số hiệu duy nhất trong dự án | ○ |
| `project_activity_logs` | Nhật ký tạo/sửa/khoá/xoá dự án (giữ lại sau khi dự án bị xoá) | ● |

### 4.3 Tài liệu SQL hiện hữu (8)

| Bảng | Chức năng | |
| --- | --- | --- |
| `sql_folders` | Cây thư mục theo chủ sở hữu (chống trùng tên trong cùng cấp, chống tự làm cha) | ○ |
| `sql_documents` | Tài liệu SQL: tiêu đề, nội dung, dbms, yêu thích/lưu trữ, thùng rác | ○ |
| `sql_document_versions` | Phiên bản nội dung SQL (số hiệu duy nhất theo tài liệu) | ○ |
| `sql_tags` | Thẻ theo chủ sở hữu | ○ |
| `sql_document_tags` | Liên kết tài liệu ↔ thẻ (PK ghép) | ○ |
| `sql_execution_history` | Lịch sử thực thi gắn user + tài liệu/dự án (không lưu chuỗi kết nối) | ○ |
| `sql_execution_results` | Kết quả từng câu lệnh (xem trước tối đa 4000 ký tự) | ○ |
| `sql_templates` | Mẫu SQL dùng chung (`owner_id NULL` + `is_public = 1`) hoặc riêng | ○ |

### 4.4 Workspace thực thi SQL (3 bảng metadata)

| Bảng | Chức năng |
| --- | --- |
| `sql_workspaces` | Ràng buộc workspace với `owner_id`, project SQLite và engine; không chứa database người dùng |
| `sql_saved_queries` | Truy vấn đã lưu, giới hạn theo owner |
| `sql_query_history` | Tối đa 100 kết quả metadata/lịch sử cho mỗi workspace; không lưu result rows |

Database SQLite thật của workspace được lưu trong **một Durable Object có tên theo workspace ID**.
Worker chỉ định tuyến vào object sau khi đọc user ID từ session server-side và kiểm tra owner/project.
Dữ liệu hệ thống D1 không nằm trong object, và SQL của người dùng không được gửi vào D1.

### 4.5 AI DeepSeek (11)

| Bảng | Chức năng | |
| --- | --- | --- |
| `ai_settings` | Công tắc AI toàn hệ thống, hạn mức, timeout, retry, đồng thời, fallback, hạn lưu log | ● |
| `ai_providers` | Nhà cung cấp (DeepSeek tạo sẵn, TẮT) + tình trạng health | ● |
| `ai_models` | Model, bảng giá micro-USD/1M token, giới hạn lượt/ngày | ● |
| `ai_credentials` | API key đã mã hoá AES-256-GCM (chỉ trả `sk-****abcd` + fingerprint) | ● |
| `ai_usage_logs` | Mỗi lượt gọi: user, provider, model, token, latency, lỗi, chi phí ước tính, `request_id` | ● |
| `ai_inflight` | Số yêu cầu đang chạy (giới hạn đồng thời) | ● |
| `ai_conversations` | Hội thoại theo từng tài khoản | ● |
| `ai_messages` | Tin nhắn `user/assistant` + token/latency/trạng thái | ● |
| `ai_user_settings` | Bật/tắt AI và hạn mức theo từng tài khoản | ◐ |
| `ai_message_attachments` | Tệp/ngữ cảnh đính kèm một tin nhắn (`file_id` → `library_files`) | ○ |
| `ai_tool_calls` | Lời gọi công cụ của model (arguments là JSON đã lọc bí mật) | ○ |

### 4.6 Kho tệp xuất & quản trị (13)

| Bảng | Chức năng | |
| --- | --- | --- |
| `library_files` | “Kho SQL”: metadata + **nội dung văn bản** trong cột `content` (UTF-8, ≤ 512 KB/tệp; không dùng R2) | ● |
| `admin_permissions` | 20 quyền trong `worker/lib/rbac.ts` | ◔ |
| `admin_role_permissions` | Ma trận vai trò ↔ quyền (seed khớp mã) | ◔ |
| `audit_logs` | Nhật ký hệ thống/bảo mật/quản trị/người dùng — **chỉ ghi thêm** | ● |
| `security_settings` | Thiết lập bảo mật, phiên, khoá tạm thời | ● |
| `api_request_logs` | Log tầng HTTP: `request_id`, method, path, route, status, duration, actor | ● |
| `system_metrics` | Chuỗi số liệu vận hành (users/projects/ai/api…) | ● |
| `daily_usage_statistics` | Tổng hợp 1 dòng / ngày UTC (idempotent, ghi bởi cron) | ● |
| `notifications` | Thông báo cho từng người dùng (`system/security/maintenance/ai/account`) | ○ |
| `notification_reads` | Đánh dấu đã đọc (PK ghép, chống ghi trùng) | ○ |
| `announcements` | Thông báo chung theo nhóm người xem, có thời gian hiệu lực | ○ |
| `feature_flags` | Bật/tắt tính năng (mặc định TẮT) | ◔ |
| `system_settings` | Cấu hình website công khai (site_name, registration_enabled…) | ◔ |
| `maintenance_events` | Lịch bảo trì có thời gian bắt đầu/kết thúc | ○ |

*(Đếm: 14 + 7 + 8 + 11 + 14 = 54 bảng.)*

## 5. Sơ đồ quan hệ (ERD)

```
users (id, email_normalized UNIQUE, username UNIQUE, status, email_verified, …)
 ├─1:1─ user_profiles             ON DELETE CASCADE
 ├─1:1─ user_preferences          ON DELETE CASCADE
 ├─1:1─ ai_user_settings          ON DELETE CASCADE
 ├─1:N─ user_sessions             ON DELETE CASCADE   (phiên người dùng)
 ├─1:N─ admin_sessions            ON DELETE CASCADE   (phiên quản trị, riêng)
 ├─1:N─ oauth_identities          ON DELETE CASCADE   UNIQUE(provider, provider_account_id)
 ├─1:N─ password_reset_tokens     ON DELETE CASCADE
 ├─1:N─ email_verification_tokens ON DELETE CASCADE
 ├─1:N─ user_roles ──N:1── roles   (role_id ON DELETE RESTRICT)
 ├─1:N─ workspaces                ON DELETE CASCADE   (tối đa 1 workspace cá nhân/user)
 │        ├─1:N─ workspace_members (PK workspace_id+user_id, tối đa 1 owner)
 │        └─1:N─ projects.workspace_id             ON DELETE SET NULL
 ├─1:N─ projects (owner_id CASCADE)
 │        ├─1:1─ project_settings                  ON DELETE CASCADE
 │        ├─1:N─ project_members                   ON DELETE CASCADE (tối đa 1 owner)
 │        ├─1:N─ project_versions                  ON DELETE CASCADE
 │        ├─1:N─ project_activity_logs.project_id  ON DELETE SET NULL  (giữ lịch sử)
 │        ├─1:N─ sql_documents.project_id          ON DELETE SET NULL
 │        └─1:N─ sql_execution_history.project_id  ON DELETE SET NULL
 ├─1:N─ sql_folders (parent_id tự tham chiếu, chống trùng tên cùng cấp)
 │        └─1:N─ sql_documents.folder_id           ON DELETE SET NULL
 ├─1:N─ sql_documents (owner_id CASCADE)
 │        ├─1:N─ sql_document_versions             ON DELETE CASCADE  UNIQUE(document_id, version_number)
 │        └─1:N─ sql_document_tags ──N:1── sql_tags (cả hai phía CASCADE)
 ├─1:N─ sql_execution_history
 │        └─1:N─ sql_execution_results             ON DELETE CASCADE  UNIQUE(execution_id, statement_index)
 ├─1:N─ ai_conversations (user_id CASCADE)
 │        └─1:N─ ai_messages       ON DELETE CASCADE
 │                 ├─1:N─ ai_message_attachments (file_id → library_files SET NULL)
 │                 └─1:N─ ai_tool_calls           ON DELETE CASCADE
 ├─1:N─ ai_usage_logs              (user_id không FK để log không mất khi xoá user)
 ├─1:N─ library_files              ON DELETE CASCADE
 ├─1:N─ notifications              ON DELETE CASCADE
 │        └─1:N─ notification_reads (PK notification_id+user_id)
 └─1:N─ audit_logs / api_request_logs / system_metrics / user_login_attempts (log, không FK)

roles ──1:N── user_roles
  └─1:N── admin_role_permissions ──N:1── admin_permissions

ai_providers ─1:N─ ai_models        ON DELETE CASCADE  UNIQUE(provider_id, model_key)
ai_providers ─1:N─ ai_credentials   ON DELETE CASCADE  (key_cipher = AES-256-GCM)

Độc lập (cấu hình / thời gian): ai_settings, security_settings, system_settings,
feature_flags, announcements, maintenance_events, daily_usage_statistics, ai_inflight, oauth_states
```

## 6. Khoá chính

- Bảng thực thể dùng khoá **TEXT** có tiền tố (`usr_`, `prj_`, `sqd_`, `sqlw_`, `sqlq_`, `aiv_`, `fil_`, `wsp_`, …),
  thống nhất với mã nguồn hiện có.
- Bảng log/số liệu dùng **`INTEGER PRIMARY KEY AUTOINCREMENT`**: `audit_logs`, `api_request_logs`,
  `system_metrics`, `project_activity_logs`, `ai_usage_logs`, `user_login_attempts`,
  `admin_login_attempts`, `ai_messages`.
- Khoá chính **ghép** cho bảng nối: `user_roles(user_id, role_id)`,
  `workspace_members(workspace_id, user_id)`, `project_members(project_id, user_id)`,
  `sql_document_tags(document_id, tag_id)`, `notification_reads(notification_id, user_id)`,
  `admin_role_permissions(role_id, permission_id)`.
- Khoá chính **1-1**: `user_preferences(user_id)`, `ai_user_settings(user_id)`,
  `project_settings(project_id)`; `user_profiles` dùng `id` + `UNIQUE(user_id)` (giữ đúng yêu cầu).
- Bảng cấu hình key–value: `ai_settings`, `security_settings`, `system_settings`, `feature_flags`
  (khoá chính là `key`).
- Bảng tổng hợp: `daily_usage_statistics(day)` · `oauth_states(state_hash)`.

## 7. Khoá ngoại

Tất cả đều khai báo `ON DELETE`; `ON UPDATE` để mặc định (`NO ACTION`) vì khoá chính không đổi.
Không có khoá ngoại trỏ tới cột không `UNIQUE`/không phải khoá chính.

| Bảng con | Cột | → Bảng cha | ON DELETE |
| --- | --- | --- | --- |
| `user_roles` | `user_id` / `role_id` | `users` / `roles` | CASCADE / RESTRICT |
| `user_profiles`, `user_preferences`, `ai_user_settings`, `library_files`, `notifications`, `workspaces`, `sql_documents`, `sql_folders`, `sql_tags`, `sql_templates`, `ai_conversations`, `sql_execution_history`, `workspace_members`, `project_members`, `user_sessions`, `admin_sessions`, `oauth_identities`, `password_reset_tokens`, `email_verification_tokens` | `user_id` / `owner_id` | `users` | CASCADE |
| `project_activity_logs` | `user_id` | `users` | **SET NULL** |
| `ai_user_settings`, `project_settings`, `project_versions`, `sql_document_versions`, `workspace_members`, `project_members` | `updated_by` / `created_by` / `invited_by` | `users` | SET NULL |
| `admin_sessions` | `credential_id` | `admin_credentials` | SET NULL |
| `projects` | `owner_id` / `workspace_id` | `users` / `workspaces` | CASCADE / SET NULL |
| `project_settings`, `project_members`, `project_versions` | `project_id` | `projects` | CASCADE |
| `project_activity_logs`, `sql_documents`, `sql_execution_history` | `project_id` | `projects` | **SET NULL** |
| `sql_documents` | `folder_id` | `sql_folders` | SET NULL |
| `sql_folders` | `parent_id` | `sql_folders` (tự tham chiếu) | CASCADE |
| `sql_document_versions`, `sql_document_tags` | `document_id` | `sql_documents` | CASCADE |
| `sql_document_tags` | `tag_id` | `sql_tags` | CASCADE |
| `sql_execution_results` | `execution_id` | `sql_execution_history` | CASCADE |
| `ai_messages` | `conversation_id` | `ai_conversations` | CASCADE |
| `ai_message_attachments` | `message_id` / `file_id` | `ai_messages` / `library_files` | CASCADE / SET NULL |
| `ai_tool_calls` | `message_id`, `conversation_id`, `user_id` | `ai_messages`, `ai_conversations`, `users` | CASCADE |
| `ai_models`, `ai_credentials` | `provider_id` | `ai_providers` | CASCADE |
| `notification_reads` | `notification_id`, `user_id` | `notifications`, `users` | CASCADE |
| `admin_role_permissions` | `role_id`, `permission_id` | `roles`, `admin_permissions` | CASCADE |

**Cố ý dùng SET NULL thay CASCADE** ở `project_activity_logs.project_id`,
`sql_documents.project_id`, `sql_execution_history.project_id`: xoá dự án **không** được xoá mất
tài liệu SQL hay lịch sử hoạt động.

## 8. Ràng buộc UNIQUE / CHECK / JSON

**UNIQUE (cột hoặc bộ phận)**

| Bảng | Ràng buộc |
| --- | --- |
| `users` | `email_normalized UNIQUE`; `idx_users_username UNIQUE` bộ phận (`WHERE username IS NOT NULL`) |
| `roles` / `admin_permissions` | `name UNIQUE` |
| `user_sessions` / `admin_sessions` | `token_hash UNIQUE` |
| `admin_credentials` | `idx_admin_credentials_single_active UNIQUE` bộ phận — chỉ 1 Secret Key hiệu lực |
| `workspaces` | `UNIQUE(owner_id, slug)` + `idx_workspaces_personal UNIQUE` bộ phận |
| `workspace_members` / `project_members` | PK ghép + `…_single_owner UNIQUE` bộ phận — đúng 1 owner |
| `project_versions` | `UNIQUE(project_id, version_number)` |
| `sql_folders` | `idx_sql_folders_root_name` + `idx_sql_folders_child_name` (UNIQUE bộ phận) |
| `sql_tags` | `UNIQUE(owner_id, name)` |
| `sql_document_versions` | `UNIQUE(document_id, version_number)` |
| `sql_execution_results` | `UNIQUE(execution_id, statement_index)` |
| `ai_providers` / `ai_models` | `slug UNIQUE` / `UNIQUE(provider_id, model_key)` |
| `oauth_identities` | `UNIQUE(provider, provider_account_id)` |
| `user_profiles` | `user_id UNIQUE` |
| `password_reset_tokens`, `email_verification_tokens` | `token_hash UNIQUE` |

**CHECK (giá trị hợp lệ)**

- Boolean `CHECK (col IN (0,1))`: `users.email_verified`, `workspaces.is_personal`,
  `sql_documents.is_favorite/is_archived`, `sql_templates.is_public`, `feature_flags.is_enabled`,
  `announcements.is_active`, `maintenance_events.is_active`,
  `ai_user_settings.ai_enabled/history_enabled`, `user_preferences.notifications_email`,
  `sql_execution_results.truncated`.
- Trạng thái: `users.status ∈ (active, suspended)`, `ai_providers.health ∈ (unknown, ok, error)`,
  `ai_credentials.status ∈ (active, disabled, revoked)`, `ai_usage_logs.status ∈ (success, error)`,
  `ai_messages.role ∈ (user, assistant)`,
  `sql_execution_history.status ∈ (success, error, cancelled)`,
  `workspace_members/project_members.role ∈ (owner, admin, editor, viewer)`,
  `notifications.type ∈ (system, security, maintenance, ai, account)`,
  `notifications.level ∈ (INFO, WARNING, ERROR, CRITICAL)`,
  `system_settings.kind ∈ (string, number, boolean, json)`,
  `daily_usage_statistics.day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'`.
- Số & độ dài: `version_number > 0`, `duration_ms >= 0`, `row_count >= 0`, `size_bytes >= 0`,
  `daily_call_limit >= 0`, `editor_font_size BETWEEN 10 AND 32`, `status BETWEEN 100 AND 599`,
  `LENGTH(TRIM(title)) BETWEEN 1 AND 200`, `bio <= 500`, `result_preview <= 4000`.
- Thời gian: `used_at IS NULL OR used_at >= created_at`, `ends_at IS NULL OR ends_at > starts_at`.
- Tự tham chiếu: `sql_folders CHECK (parent_id IS NULL OR parent_id <> id)`.
- Nhất quán: `sql_templates CHECK (owner_id IS NOT NULL OR is_public = 1)`.

**JSON hợp lệ**: `CHECK (json_valid(col))` trên `user_profiles.preferences`,
`user_preferences.preferences`, `project_settings.settings`, `project_versions.data`,
`project_activity_logs.detail`, `ai_tool_calls.arguments`,
`system_settings.value` (khi `kind = 'json'`).

## 9. Chỉ mục (88) theo truy vấn thật

| Truy vấn | Chỉ mục |
| --- | --- |
| Đăng nhập / tra tài khoản | `idx_users_username` (unique bộ phận), `idx_users_email`, `idx_users_status`, `idx_users_created_at`, `idx_users_last_login` |
| Phiên & thu hồi | `idx_user_sessions_user`, `idx_user_sessions_expires`, `idx_admin_sessions_user`, `idx_admin_sessions_idle` |
| Chống dò mật khẩu | `idx_user_attempts_email/ip`, `idx_admin_attempts_email/ip` |
| Dự án theo chủ sở hữu / workspace | `idx_projects_owner`, `idx_projects_updated`, `idx_projects_workspace` |
| Thành viên | `idx_workspace_members_user/role`, `idx_project_members_user/role`, `idx_*_single_owner` |
| Nhật ký dự án | `idx_project_activity_project/user/created` |
| Thư viện SQL | `idx_sql_documents_owner`, `_project`, `_folder`, `_favorite`, `_title`, `idx_sql_folders_owner`, `idx_sql_doc_versions_document`, `idx_sql_document_tags_tag`, `idx_sql_exec_user`, `idx_sql_exec_document`, `idx_sql_templates_owner/public` |
| Hội thoại & tin nhắn AI | `idx_ai_conversations_user`, `idx_ai_messages_conversation/user`, `idx_ai_tool_calls_message/user`, `idx_ai_attachments_message/file` |
| Thống kê & log AI | `idx_ai_usage_created/user/provider/status` |
| Provider / model / key | `idx_ai_providers_enabled`, `idx_ai_models_provider`, `idx_ai_credentials_provider`, `idx_ai_inflight_created`, `idx_ai_user_settings_enabled` |
| Logs hệ thống | `idx_audit_created/level/action/actor/category/request` |
| Quan sát HTTP | `idx_api_request_created/status/user/route`, `idx_system_metrics_metric` |
| Kho tệp xuất | `idx_library_files_owner`, `idx_library_files_name` |
| OAuth | `idx_oauth_identities_user`, `idx_oauth_states_expires` |
| Thông báo / cờ / cấu hình | `idx_notifications_user`, `idx_notifications_expires`, `idx_notification_reads_user`, `idx_announcements_active`, `idx_maintenance_active`, `idx_system_settings_public`, `idx_admin_permissions_group`, `idx_admin_role_permissions_permission`, `idx_user_profiles_language`, `idx_password_reset_user/expires`, `idx_email_verification_user/expires` |

Không có chỉ mục trùng lặp: mỗi chỉ mục phục vụ ít nhất một truy vấn trong `worker/repo/*`
hoặc một ràng buộc toàn vẹn (các `UNIQUE` bộ phận).

## 10. Trigger & backfill (0010)

| Trigger | Bảng | Việc làm |
| --- | --- | --- |
| `trg_users_defaults` | `users` AFTER INSERT | Tạo `user_profiles`, `user_preferences`, `ai_user_settings`, workspace cá nhân + vai trò `owner` — mọi tài khoản (kể cả tạo bằng SQL) đều có dữ liệu kèm |
| `trg_projects_settings` | `projects` AFTER INSERT | Tạo dòng `project_settings` mặc định |
| `trg_audit_logs_append_only` | `audit_logs` BEFORE UPDATE | `RAISE(ABORT,'audit_logs_append_only')` — không sửa được log kiểm toán (DELETE vẫn cho phép để dọn theo hạn lưu trữ) |

Migration 0010 đồng thời **backfill** dữ liệu đang tồn tại bằng `INSERT OR IGNORE … SELECT`
(hồ sơ, tuỳ chọn, thiết lập AI, workspace cá nhân + owner, thiết lập dự án) nên DB đang chạy
không cần thao tác tay.

## 11. Danh sách migration

| Tệp | Nội dung | Bảng mới | ALTER |
| --- | --- | --- | --- |
| `0001_auth_foundation.sql` | Nền tảng xác thực (có từ trước) | 11 | — |
| `0002_admin_ai_system.sql` | Trung tâm AI + cấp log (có từ trước) | 6 | `audit_logs.level`, `projects.locked_*` |
| `0003_ai_history_files_oauth.sql` | Hội thoại AI, kho tệp, OAuth, DeepSeek mặc định (có từ trước) | 5 | — |
| `0004_identity_profiles.sql` | Hồ sơ, tuỳ chọn, token đặt lại mật khẩu / xác minh email | `user_profiles`, `user_preferences`, `password_reset_tokens`, `email_verification_tokens` | `users.username`, `avatar_url`, `email_verified`, `locale` |
| `0005_workspaces_projects.sql` | Workspace, thành viên, thiết lập/phiên bản/nhật ký dự án | `workspaces`, `workspace_members`, `project_members`, `project_settings`, `project_versions`, `project_activity_logs` | `projects.workspace_id` |
| `0006_sql_studio.sql` | Thư viện SQL: thư mục, tài liệu, phiên bản, thẻ, lịch sử thực thi, mẫu | 8 bảng | — |
| `0007_ai_platform.sql` | Thiết lập AI theo tài khoản, tệp đính kèm message, lời gọi công cụ | `ai_user_settings`, `ai_message_attachments`, `ai_tool_calls` | — |
| `0008_admin_rbac_observability.sql` | Danh mục quyền + ma trận; log HTTP; số liệu; tổng hợp ngày | `admin_permissions`, `admin_role_permissions`, `api_request_logs`, `system_metrics`, `daily_usage_statistics` | `audit_logs.request_id` |
| `0009_notifications_settings.sql` | Thông báo, thông báo chung, cờ tính năng, cấu hình website, bảo trì | `notifications`, `notification_reads`, `announcements`, `feature_flags`, `system_settings`, `maintenance_events` | — |
| `0010_triggers_constraints.sql` | Backfill dữ liệu cũ + 3 trigger + 2 UNIQUE bộ phận (owner) | — | — |
| `0011_seed_defaults.sql` | Seed: 20 quyền, ma trận vai trò–quyền, 8 cấu hình, 5 cờ tính năng | — | — |
| `0012_library_files_d1_content.sql` | Kho SQL lưu nội dung trong D1: thêm `library_files.content`, bỏ `storage_key`, nới CHECK `format`, dựng lại `ai_message_attachments` để giữ liên kết | dựng lại `library_files`, `ai_message_attachments` | bỏ `library_files.storage_key` |
| `0013_sql_workspaces.sql` | Metadata workspace SQLite, truy vấn đã lưu và lịch sử có giới hạn; không chứa D1 credentials hoặc dữ liệu query result | 3 | — |

**Thuộc tính an toàn**

- Mọi bảng dùng `CREATE TABLE IF NOT EXISTS`; mọi chỉ mục dùng `CREATE INDEX IF NOT EXISTS`.
- Không có `DROP TABLE`/`DROP INDEX` nào, trừ một ngoại lệ: `0012_library_files_d1_content.sql`
  dựng lại bảng (tạo bảng mới → chép dữ liệu → `DROP` bảng cũ → đổi tên) vì SQLite không sửa
  được `CHECK`; dữ liệu cũ được giữ nguyên, chỉ cột `content` của dòng cũ là `NULL`.
  `ai_message_attachments`
  được chép sang bảng tạm **không khoá ngoại** trước khi `DROP TABLE library_files`, nếu không
  `ON DELETE SET NULL` sẽ xoá mất `file_id` (canh bởi test `DB 11`).
- Không `DELETE`/`UPDATE` phá dữ liệu; seed dùng `INSERT OR IGNORE`.
- Cú pháp SQLite/D1 thuần: `INTEGER PRIMARY KEY` (không `AUTO_INCREMENT`), `TEXT` cho thời gian
  và JSON, `CHECK` cho boolean, không `USE` / `CREATE DATABASE`.
- Wrangler ghi nhận từng tệp trong `d1_migrations`, nên chỉ tệp chưa áp dụng mới chạy;
  nếu lần chạy bị ngắt giữa chừng, chạy lại đúng lệnh đó là tiếp tục được (không áp lại tệp cũ).

### Cách chạy

```bash
npm run db:migrate:local     # D1 cục bộ (.wrangler/state)
npm run db:migrate:remote    # D1 thật (cần database_id trong wrangler.jsonc)
npx wrangler d1 migrations list docsql-auth --local
```

## 12. Seed & bootstrap Admin

`0011_seed_defaults.sql` tạo:

- **20 quyền** (`admin_permissions`) theo đúng `worker/lib/rbac.ts`.
- **Ma trận vai trò–quyền** (`admin_role_permissions`): USER = 2, ADMIN = 13, SUPER_ADMIN = 20 quyền.
  Test `DB 7` so ma trận này với `permissionsFor()` trong mã — lệch là fail.
- **8 cấu hình website** (`system_settings`): `site_name`, `site_description`,
  `registration_enabled`, `maintenance_mode`, `ai_default_provider = deepseek`, `admin_path`,
  `storage_max_file_bytes`, `max_files_per_user`.
- **5 cờ tính năng** (`feature_flags`), tất cả **TẮT**: `ai.assistant`, `sql.cloud_documents`,
  `workspace.collaboration`, `oauth.login`, `maintenance.banner`.
- DeepSeek (`ai_providers` + `deepseek-chat`, `deepseek-reasoner`) đến từ 0003, **TẮT**, **không khoá**.

Seed **không** tạo: tài khoản, vai trò ADMIN, Admin Secret Key, mã khôi phục hay API key
(test `DB 7` khẳng định).

**Bootstrap Super Admin đầu tiên** (một lần, sau khi đặt secret):

```bash
npx wrangler secret put BOOTSTRAP_TOKEN     # tối thiểu 16 ký tự; khuyến nghị 24 byte ngẫu nhiên
npm run bootstrap:admin                     # POST /api/admin-auth/bootstrap
```

Bootstrap xong nên `wrangler secret delete BOOTSTRAP_TOKEN`; hệ thống cũng tự trả
`bootstrap_completed` nếu đã có quản trị viên.

## 13. Tích hợp backend (tệp đã sửa / thêm)

| Tệp | Thay đổi |
| --- | --- |
| `worker/types.ts` | `RouteContext.requestId`, `RouteContext.actor` (chỉ để ghi log), `AuditInput.requestId` |
| `worker/index.ts` | Sinh `request_id` (`req_…`) cho mỗi yêu cầu `/api/*`; trả header `x-request-id`; ghi `api_request_logs` best-effort qua `ctx.waitUntil`; thêm handler `scheduled` (cron) tính `daily_usage_statistics` + `system_metrics` + dọn log cũ |
| `worker/lib/audit.ts` | Ghi thêm cột `request_id`; thêm `auditEvent(ctx, input)` để route tự gắn `request_id` |
| `worker/lib/guards.ts` | Gắn `ctx.actor = { type, userId }` sau khi phiên hợp lệ (chỉ để log; quyền vẫn do RBAC quyết định) |
| `worker/routes/*.ts` (7 tệp) | `writeAudit(ctx.env, …)` → `auditEvent(ctx, …)` (37 điểm gọi) để audit luôn có `request_id` |
| `worker/repo/observability.ts` **(mới)** | `recordApiRequest`, `rollupDailyStatistics`, `captureSystemMetrics`, `pruneApiRequestLogs`, `recentDailyStatistics`, `utcDay` — best-effort, không ghi body/cookie/token |
| `worker/repo/projects.ts` | Ghi `project_activity_logs` khi tạo/sửa/khoá/xoá dự án (`logProjectActivity`, chịu lỗi) |
| `wrangler.jsonc` | Thêm `triggers.crons = ["17 0 * * *"]` (00:17 UTC hằng ngày) |
| `tests/database-schema.test.ts` **(mới)** | 11 ca kiểm tra tầng CSDL (xem §15) — `DB 11` canh migration `0012` |
| `tests/ai-history.test.ts`, `tests/files.test.ts` | Sửa 2 lỗi kiểu có sẵn để `tsc -b` sạch (`_input`; ép kiểu `BodyInit`) |

**Truy vết end-to-end**: mỗi phản hồi `/api/*` mang `x-request-id`; cùng mã đó có ở
`api_request_logs.request_id` và `audit_logs.request_id` → nối được “yêu cầu HTTP ↔ hành động
nghiệp vụ”.

**Bảo mật không đổi**: mọi API vẫn xác thực bằng phiên lưu trong D1 + CSRF + RBAC đọc lại mỗi
yêu cầu; `user_id` lấy từ phiên, không tin dữ liệu client gửi. Các truy vấn D1 của Worker dùng
prepared statement; riêng endpoint execute chuyển nguyên SQL người dùng vào SQLite Durable Object
đã xác thực và sở hữu độc lập, không bao giờ vào D1 hệ thống.

### API workspace SQL

| API | Hành vi |
| --- | --- |
| `GET/POST /api/sql/workspaces` | Liệt kê workspace của session / tạo sandbox SQLite mới |
| `GET /api/sql/workspaces/:id/tables` | Liệt kê bảng và view thật trong sandbox |
| `GET /api/sql/workspaces/:id/schema?table=...` | Cấu trúc cột cho bảng thuộc workspace |
| `POST /api/sql/workspaces/:id/execute` | Thực thi SQL thật trong transaction sandbox |
| `GET /api/sql/workspaces/:id/history` | Lịch sử gần nhất của chính workspace |
| `GET/POST /api/sql/saved-queries`, `DELETE /api/sql/saved-queries/:id` | Kho truy vấn gắn owner session |
| `GET/DELETE /api/admin/sql/workspaces` | Admin xem hoặc xoá sandbox theo RBAC hiện tại |

Đầu vào tối đa 16 KiB và 20 statements; kết quả tối đa 100 dòng, 100 cột và 256 KiB; mỗi
SQLite workspace bị giới hạn 1 MiB. `PRAGMA`, `ATTACH`, `DETACH`, `VACUUM`, transaction control,
trigger và virtual-table statements bị chặn. Có ngân sách thực thi ứng dụng 1 giây, được kiểm tra
giữa statements và khi duyệt cursor kết quả. Một bước SQLite đồng bộ riêng lẻ không thể bị Worker
ngắt giữa lúc chạy; Cloudflare runtime CPU limit là giới hạn cứng còn lại và có thể kết thúc request
trước khi API trả thông báo timeout SQL riêng.

## 14. Triển khai Cloudflare D1 (từng bước)

```bash
# 1) Tạo database (một lần) — BỎ QUA nếu `docsql-auth` đã tồn tại trong tài khoản
npx wrangler d1 create docsql-auth
#    → dán `database_id` trả về vào wrangler.jsonc (mục d1_databases[0])
#    Nếu database đã có, lấy ID thật thay vì tạo mới:
#    npx wrangler d1 list            → copy cột Database ID của docsql-auth
#    (Cloudflare Dashboard → Storage & Databases → D1 → docsql-auth → Database ID)
#    UUID toàn số 0 chỉ là giá trị mẫu — `npm run verify:deploy` sẽ chặn deploy nếu còn.

# 2) Áp dụng migration
npm run db:migrate:remote

# 3) Đặt secret bắt buộc (không nằm trong repo)
npx wrangler secret put ADMIN_KEY_PEPPER
npx wrangler secret put AI_KEY_ENCRYPTION_KEY
npx wrangler secret put BOOTSTRAP_TOKEN

# 4) Kiểm tra nhanh sau khi migrate
npx wrangler d1 execute docsql-auth --remote --command "PRAGMA foreign_key_check"
npx wrangler d1 execute docsql-auth --remote --command \
  "SELECT COUNT(*) AS tables FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"

# 5) Bootstrap Super Admin rồi deploy
npm run bootstrap:admin
npm run deploy
```

- `wrangler.jsonc` khai báo `SQL_WORKSPACE_DB` và migration `new_sqlite_classes` cho lớp
  `SqlWorkspaceDatabase`. Migration Durable Object được áp dụng bởi `wrangler deploy`; nó không tạo
  D1 database mới, không đổi ID D1 hiện tại và không cần migration remote riêng. Mỗi object SQLite
  chỉ được khởi tạo khi workspace được gọi lần đầu.
- **R2**: đã bỏ hoàn toàn — không cần `wrangler r2 bucket create`; Kho SQL lưu cả metadata
  lẫn nội dung văn bản trong D1 (`library_files.content`, tối đa 512 KB mỗi tệp).
- **Cron**: `triggers.crons` trong `wrangler.jsonc` gọi `scheduled()` — không cần cấu hình thêm.
- **Rollback**: D1 không có down-migration; khôi phục bằng `wrangler d1 time-travel` (bản
  backup theo thời điểm) trước khi áp dụng migration mới trên production.
- **An toàn dữ liệu**: luôn chạy `--local` trước, xem `d1 migrations list`, và không bao giờ
  chạy migration đã sửa lên DB đã áp dụng (D1 băm theo tên tệp).

## 15. Kết quả kiểm tra

| Kiểm tra | Lệnh | Kết quả |
| --- | --- | --- |
| Migrations & ràng buộc | `npm test` — harness áp tất cả 13 migrations bằng `node:sqlite` | ✅ Hoàn tất; `PRAGMA foreign_key_check` không có vi phạm |
| SQL workspace APIs | 6 test tích hợp với SQLite test adapter | ✅ execute/schema/tables, quyền sở hữu, persistence, quota, timeout budget, rollback, Admin và dọn dữ liệu |
| Bộ test toàn repo | `npm test` | ✅ **94/94 pass**, 0 fail |
| Build & TypeScript | `npm run build` (`tsc -b && vite build`) | ✅ Thành công; Vite còn cảnh báo chunk lớn và directive module |
| Lint | `npm run lint` (`oxlint`) | ✅ Exit 0; 17 cảnh báo React (bao gồm cảnh báo setState trong effect) |
| Wrangler bindings | `npx wrangler deploy --dry-run` | ✅ Bundle thành công; thấy `SQL_WORKSPACE_DB (SqlWorkspaceDatabase)` và `DB (docsql-auth)`; không thấy R2 |
| Cloudflare thật | Không chạy deploy/migration remote trong thay đổi này | Chưa xác minh Durable Object trên Cloudflare hoặc áp migration `0013` lên D1 thật |

**11 ca kiểm thử schema** (`tests/database-schema.test.ts`):

| Ca | Nội dung |
| --- | --- |
| DB 1 | Các bảng/chỉ mục bắt buộc trong migrations hiện tại tồn tại, mọi bảng có khoá chính |
| DB 2 | `foreign_key_check` rỗng; `sql_documents→users CASCADE`, `→projects SET NULL`; `project_activity_logs SET NULL`; `ai_conversations CASCADE`; `admin_role_permissions→roles` |
| DB 3 | Tài khoản mới có hồ sơ, tuỳ chọn, thiết lập AI, workspace cá nhân + owner; chặn workspace cá nhân thứ hai |
| DB 4 | CHECK trạng thái, UNIQUE username, FK chặn tài liệu mồ côi, UNIQUE bộ phận tên thư mục, CHECK định dạng ngày, trigger `project_settings`, CHECK JSON, đúng 1 owner/dự án |
| DB 5 | Xoá dự án → tài liệu SQL còn (`project_id NULL`), nhật ký còn; xoá tài khoản → dữ liệu riêng bị dọn |
| DB 6 | `audit_logs` không UPDATE được (append-only) |
| DB 7 | Ma trận quyền seed = `permissionsFor()`; không có user/admin/khoá/API key nào được seed; cờ tính năng TẮT hết |
| DB 8 | `/api/health` → `x-request-id` ↔ `api_request_logs` (status/path/route/actor); CSRF bị chặn vẫn được log 403; audit có `request_id` và không chứa mật khẩu |
| DB 9 | Bob không đọc được `sql_documents`/`ai_conversations` của Alice; chủ sở hữu vẫn đọc được |
| DB 10 | `rollupDailyStatistics` tính đúng users/projects/ai tokens/cost, idempotent, từ chối ngày sai; `captureSystemMetrics` ghi 7 chỉ số; `worker.scheduled` ghi `daily_usage_statistics` |
| DB 11 | Áp 0001…0011, chèn tệp Kho SQL thời R2 (`storage_key`, PNG) + tệp đính kèm trỏ tới nó, rồi áp 0012: dòng cũ còn nguyên metadata (`content` NULL), `storage_key` bị bỏ, `file_id` tệp đính kèm giữ nguyên (`SET NULL` không quét), `foreign_key_check` rỗng, CHECK nhận `md` và từ chối `exe` |

**6 ca kiểm thử SQL workspace** (`tests/sql-workspaces.test.ts`):

| Ca | Nội dung |
| --- | --- |
| SQL 1 | Chạy DDL/DML/SELECT, lấy schema thật, lưu history/query; chứng minh dữ liệu sandbox riêng và còn sau phiên đăng nhập mới |
| SQL 2 | Chặn workspace thứ 11 trên mỗi user mà không để lại project dở dang |
| SQL 3 | Chặn anonymous/control statements, trả lỗi cú pháp, cắt kết quả đúng giới hạn và rollback khi hết ngân sách 1 giây |
| SQL 4 | Tách nhiều statements theo ranh giới quote/comment và rollback batch lỗi |
| SQL 5 | Xoá project dọn dữ liệu SQLite Durable Object trước khi bỏ metadata |
| SQL 6 | Admin có quyền liệt kê/xoá; user thường không truy cập API quản trị |

Các test SQL gọi Worker thật nhưng mô phỏng SQLite Durable Object bằng adapter `node:sqlite`;
chúng không thay thế kiểm thử trên Cloudflare runtime hoặc xác minh database từ Dashboard.

## 16. Giới hạn đã biết & việc tiếp theo

| Hạng mục | Tình trạng | Ghi chú |
| --- | --- | --- |
| API workspace SQL (`/api/sql/*`) | **Đã triển khai** | SQLite Durable Object riêng cho workspace; D1 giữ metadata/history/query đã lưu. Xem §13 |
| Chia sẻ workspace / dự án | **Chưa mở** | `workspace_members`, `project_members`, `project_versions` đã có ràng buộc, chưa có route |
| Đặt lại mật khẩu bằng token / xác minh email | **Chưa dùng** | Chưa có dịch vụ gửi mail; luồng hiện tại dùng mã khôi phục một lần |
| Thông báo, thông báo chung, bảo trì | **Chưa có UI/API** | Bảng + ràng buộc đã sẵn sàng |
| `feature_flags`, `system_settings` | Có seed, **chưa đọc trong mã** | Cần một `repo/settings.ts` đọc tập trung khi bật các tính năng trên |
| `ai_user_settings.ai_enabled` | Chưa chặn ở gateway | Hiện chỉ công tắc toàn hệ thống `ai_settings.ai_enabled` + hạn mức được thi hành |
| `ai_message_attachments`, `ai_tool_calls` | Chưa ghi | Chờ DeepSeek function-calling được bật |
| Hạn mức theo vai trò (`ai_quotas`) | Không tạo bảng | Đã có hạn mức ở `ai_settings` / `ai_settings.user_daily_call_limit` / `ai_providers` / `ai_models` / `ai_user_settings` |
| Giới hạn D1 | Kích thước dòng ≤ 2 MB, DB ≤ 10 GB | `projects.data` và `sql_documents.sql_content` phải được cắt ở tầng ứng dụng nếu vượt ngưỡng |
| Xoá log theo hạn lưu trữ | Cron chỉ dọn `api_request_logs` (30 ngày) | `audit_logs` / `ai_usage_logs` có hạn riêng (`ai_settings.log_retention_days`) xử lý trong gateway |
| Chi phí AI | Chỉ ước tính | Chỉ tính khi model có bảng giá; không bịa giá |








