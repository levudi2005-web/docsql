# Biên bản bàn giao — USaD SQL Studio

Cập nhật: 01/01/2027 · Nhánh làm việc: cây làm việc cục bộ (chưa commit)

## 1. Đã hoàn thành

### 1.1 Kho SQL (thư viện tệp văn bản lưu trong D1 — đã bỏ Cloudflare R2)
- `src/components/FileLibraryModal.tsx`: hộp thoại “Kho SQL” — tìm kiếm, lọc theo định dạng
  (SQL/TXT/JSON/CSV/MD/HTML), tải lên, tải xuống, xem trước văn bản, đổi tên, xoá, phân trang
  “Tải thêm”, hiển thị hạn mức `đã dùng/tối đa`, thông báo khi chưa đăng nhập. Dòng cũ
  (PNG/PDF từ thời R2) vẫn xem/đổi tên/xoá được nhưng nút tải xuống bị tắt kèm ghi chú.
- `src/components/ExportMenu.tsx`: khối “Lưu vào Kho SQL” (`.export-divider`,
  `.export-library*`) chỉ lưu HTML vào kho; PNG/PDF được tạo rồi tải về máy ngay (không lưu
  trên máy chủ) và báo rõ điều đó qua toast.
- Lưu trữ: `library_files.content` (TEXT, UTF-8, tối đa **512 KB**/tệp, tối đa 200 tệp mỗi
  người dùng); không còn `r2_buckets` trong `wrangler.jsonc`, không còn `Env.R2`.
- Migration `0012_library_files_d1_content.sql` dựng lại `library_files` (thêm `content`, bỏ
  `storage_key`, nới CHECK `format`) và dựng lại `ai_message_attachments` qua bảng tạm **không
  khoá ngoại** — nếu không, `DROP TABLE library_files` sẽ kích hoạt `ON DELETE SET NULL` và xoá
  mất `file_id` của tệp đính kèm đang có.
- Kiểm thử: `tests/files.test.ts` (8 ca: lưu/đọc nội dung D1, tìm kiếm/lọc/phân trang, cô lập
  chủ sở hữu, từ chối rỗng/dòng cũ/binary/`format` lệch `mime`/quá 512 KB, đúng mốc 512 KB,
  dọn cũ khi quá 200 tệp, dòng cũ `file_content_missing` + thống kê, đổi tên/xoá + audit) và
  `tests/database-schema.test.ts` ca `DB 11` (áp `0001…0011`, chèn tệp R2 cũ, áp `0012`).
- `src/components/Header.tsx`: nút biểu tượng thư mục (`onOpenFiles`) trên topbar.
- `src/App.tsx`: trạng thái `filesOpen` + render `FileLibraryModal` với `showToast`.
- `src/App.css`: khối `.files-*` (hộp thoại, thanh công cụ, danh sách, huy hiệu, hành động).
- `src/styles/shell.css`: tạo kiểu cho khối lưu trong menu xuất.
- i18n: đầy đủ khoá `files.*` (vi/en) trong `src/i18n.tsx`.

### 1.2 Trợ lý AI (DeepSeek) + lịch sử hội thoại theo người dùng
- `src/components/AIAssistant.tsx`: thanh lịch sử hội thoại (chỉ hiện khi đã đăng nhập) —
  tạo hội thoại mới, mở, đổi tên, xoá; `POST` chat gửi `conversationId` và lưu lại id trả về.
- Backend: `worker/routes/ai.ts`, `worker/routes/aiConversations.ts`,
  `worker/repo/ai.ts`, `worker/repo/conversations.ts` (bảng hội thoại/tin nhắn, giới hạn số
  lượt ngữ cảnh), `worker/lib/aiGateway.ts`, `aiProvider.ts` (hỗ trợ `deepseek`), `aiCrypto.ts`.
- Kiểm thử: `tests/ai-history.test.ts`.

### 1.3 Đăng nhập OAuth (UI + tuyến Worker)
- `src/components/auth/OAuthButtons.tsx` (mới): đọc `/api/auth/oauth/providers`, vô hiệu hoá nhà
  cung cấp chưa cấu hình, hiển thị lỗi từ `?oauth_error=` rồi xoá tham số khỏi URL.
- `src/components/auth/LinkedAccounts.tsx` (mới): mục “Tài khoản đã liên kết” trong `/dashboard`
  — liệt kê, liên kết (`?link=1`), huỷ liên kết.
- `LoginPage.tsx` / `RegisterPage.tsx` gắn `OAuthButtons`; `UserPages.tsx` gắn `LinkedAccounts`.
- `src/i18n.auth.ts`: nhóm khoá `auth.oauth.*`.
- CSS: `.oauth-*` trong `src/styles/auth.css` (nút, dải phân cách) và `src/styles/admin.css`
  (bảng liên kết trong dashboard).
- Worker: 5 tuyến `/api/auth/oauth/*` (xem `docs/AUTH.md` §6.1). Kiểm thử `tests/oauth.test.ts`.

### 1.4 Quản trị AI
- `worker/routes/adminAi.ts`: 27 handler (tổng quan, nhà cung cấp, mô hình, khoá mã hoá,
  chính sách/hạn mức, lượt gọi, log, log CSV, chi tiết log, thống kê sử dụng) — mọi handler đều
  qua `guardAdmin` (27/27). Số liệu tổng hợp chỉ chứa số đếm/độ trễ/chi phí ước tính
  (`prompt_tokens`, `completion_tokens`, …), **không** chứa nội dung hội thoại.
- Tuyến đã đăng ký tại `worker/index.ts` dòng 74–100. Kiểm thử `tests/admin-ai.test.ts`.

### 1.5 Giao diện đáp ứng 320–1920px
- `src/styles/auth.css`: thêm mốc 480px và 360px (thẻ, tiêu đề, nút OAuth, liên kết).
- `src/styles/admin.css`: thêm mốc 430px và 360px (nội dung, thẻ, bảng cuộn ngang, bảng OAuth).
- `src/App.css`: thêm mốc 560px / 430px / 360px cho hộp thoại Kho SQL, bảng lịch sử AI và bảng
  trợ lý AI (rộng toàn màn hình trên điện thoại).

### 1.6 Cơ sở dữ liệu Cloudflare D1 (đợt 2)

- Migration mới **0004 → 0011** (11 tệp tổng cộng), chỉ **thêm** bảng/cột/chỉ mục — không
  `DROP`, không sửa dữ liệu cũ; backfill bằng `INSERT OR IGNORE … SELECT`.
- Kết quả trên D1 cục bộ (workerd): **54 bảng**, **88 chỉ mục**, **3 trigger**,
  `PRAGMA foreign_key_check` rỗng, 11/11 migration `applied` (nay **12/12** sau `0012` — xem §1.1).
- Nhóm bảng mới: hồ sơ/tuỳ chọn/token người dùng (0004), workspace + thành viên + phiên bản
  + nhật ký dự án (0005), thư viện SQL 8 bảng (0006), thiết lập AI theo tài khoản + tệp đính
  kèm + lời gọi công cụ (0007), danh mục quyền + log HTTP + số liệu + tổng hợp ngày (0008),
  thông báo/cờ tính năng/cấu hình/bảo trì (0009), trigger + ràng buộc (0010), seed (0011).
- Không tạo bảng trùng chức năng: log hệ thống/bảo mật/quản trị/người dùng dùng chung
  `audit_logs` (phân loại bằng `category` + `level`); `ai_usage_records` = `ai_usage_logs`;
  `ai_global_settings` = `ai_settings`; `auth_sessions` = `user_sessions`;
  `oauth_accounts` = `oauth_identities`; `admin_roles/admin_user_roles` = `roles/user_roles`.
  Bảng chi tiết + lý do: `docs/DATABASE.md` §3.
- Backend: mỗi yêu cầu `/api/*` có `request_id` (`x-request-id`) ghi vào `api_request_logs`
  và `audit_logs.request_id`; `worker/repo/observability.ts` (mới) tính
  `daily_usage_statistics` + `system_metrics` qua `scheduled()` (cron `17 0 * * *`);
  `worker/repo/projects.ts` ghi `project_activity_logs`; trigger tự tạo hồ sơ/tuỳ chọn/thiết
  lập AI/workspace cá nhân cho tài khoản mới.
- Kiểm thử: `tests/database-schema.test.ts` (10 ca: bảng/khoá/chỉ mục, FK, UNIQUE/CHECK/JSON,
  ON DELETE, audit append-only, seed khớp RBAC, `request_id`, cô lập 2 tài khoản, tổng hợp ngày).
- Đã có API/UI cho SQL workspace SQLite riêng biệt (`/api/sql/*`); dữ liệu sandbox không chạy trên
  D1 hệ thống. Các hạng mục vẫn chưa có API/UI: chia sẻ workspace/dự án, thông báo, token đặt lại
  mật khẩu/xác minh email, tệp đính kèm AI.
  Danh sách đầy đủ ở `docs/DATABASE.md` §16.

## 2. Cần cấu hình thật (chưa thể kiểm chứng nếu không có khoá)

| Hạng mục | Việc cần làm |
| --- | --- |
| Google / GitHub / Discord / Facebook | Tạo ứng dụng OAuth, đặt `<PROVIDER>_CLIENT_ID` + `<PROVIDER>_CLIENT_SECRET` bằng `wrangler secret put`, khai báo redirect URI `<OAUTH_REDIRECT_BASE>/api/auth/oauth/<provider>/callback`. |
| DeepSeek | Vào **Quản trị → AI**, thêm nhà cung cấp `deepseek` (`https://api.deepseek.com/v1`, model `deepseek-chat`) và dán API key. Khoá được mã hoá bằng `AI_KEY_ENCRYPTION_KEY` trước khi lưu D1. |
| Bí mật bắt buộc khác | `ADMIN_KEY_PEPPER`, `BOOTSTRAP_TOKEN`, `AI_KEY_ENCRYPTION_KEY`. |
| D1 thật (`database_id`) | `npx wrangler d1 list` → dán cột **Database ID** của `docsql-auth` vào `wrangler.jsonc` (`d1_databases[0].database_id`). UUID toàn số 0 chỉ là giá trị mẫu nên `npm run verify:deploy` **chặn deploy** cho tới khi thay bằng ID thật. |

Cho đến khi các giá trị trên được nạp, UI **không** giả lập thành công: nút OAuth bị vô hiệu hoá
và trợ lý AI báo “chưa cấu hình”. Xem `.env.example`.

## 3. Việc được hoãn theo yêu cầu
- Các tính năng SQL nâng cao (sinh truy vấn/định dạng/chạy thử SQL trong trình thiết kế) — chưa
  làm trong đợt này.

## 4. Kết quả kiểm chứng

```powershell
node node_modules/typescript/bin/tsc -p tsconfig.app.json --noEmit      # 0 lỗi
node node_modules/typescript/bin/tsc -p tsconfig.worker.json --noEmit   # 0 lỗi
node node_modules/typescript/bin/tsc -p tsconfig.test.json --noEmit     # 0 lỗi
node --test --experimental-strip-types tests/                           # 88/88 pass
node node_modules/vite/bin/vite.js build                                # build OK
node node_modules/wrangler/bin/wrangler.js d1 migrations apply docsql-auth --local   # 12/12 applied
npx wrangler d1 migrations list docsql-auth --local                     # ✅ No migrations to apply!
npm run lint                                                            # 0 lỗi, 14 cảnh báo React có sẵn
npm run verify:deploy                                                   # chỉ chặn vì database_id còn là UUID mẫu
```

- Cân bằng ngoặc CSS: `src/App.css` 1084/1084, `auth.css` 71/71, `admin.css` 212/212,
  `shell.css` 108/108.
- Cảnh báo còn lại khi build chỉ là `Some chunks are larger than 500 kB` (có từ trước).
- CSDL: 54 bảng (55 kể cả `d1_migrations`), 88 chỉ mục tường minh, 3 trigger,
  `PRAGMA foreign_key_check` rỗng (SQLite + D1 cục bộ).
- `library_files` sau `0012`: có cột `content`, **không** còn `storage_key`.
- `npm run verify:deploy` đã chặn nếu `r2_buckets` xuất hiện trở lại trong `wrangler.jsonc`; lần
  chạy hiện tại chỉ thất bại ở điều kiện `database_id` còn là UUID toàn số 0 (xem §2).
- Chi tiết từng ca kiểm thử CSDL: `docs/DATABASE.md` §15.

## 5. Tệp thêm/sửa trong đợt này
- Mới: `src/components/auth/OAuthButtons.tsx`, `src/components/auth/LinkedAccounts.tsx`,
  `.env.example`, `docs/HANDOVER.md`, `docs/DATABASE.md`, `worker/repo/observability.ts`,
  `tests/database-schema.test.ts`, `migrations/0004…0011`,
  `migrations/0012_library_files_d1_content.sql`.
- Bỏ Cloudflare R2 (Kho SQL chuyển vào D1): `wrangler.jsonc` (xoá `r2_buckets`),
  `worker/types.ts` (xoá `R2`), `worker/repo/files.ts`, `worker/routes/files.ts`,
  `worker/routes/admin.ts`, `src/lib/files.ts`, `src/components/FileLibraryModal.tsx`,
  `src/components/ExportMenu.tsx`, `src/components/admin/AdminSecurity.tsx`, `src/App.tsx`,
  `src/App.css`, `src/i18n.tsx`, `src/i18n.auth.ts`, `src/i18n.admin.ts`,
  `scripts/check-deploy-config.mjs` (chặn deploy nếu `r2_buckets` quay lại),
  `tests/d1-sqlite.ts`, `tests/files.test.ts`, `tests/database-schema.test.ts`,
  `README.md`, `docs/AUTH.md`, `docs/DATABASE.md`.
- Sửa (đợt CSDL): `worker/index.ts` (`request_id`, `api_request_logs`, `scheduled`),
  `worker/types.ts`, `worker/lib/audit.ts`, `worker/lib/guards.ts`, `worker/routes/*.ts`
  (audit kèm `request_id`), `worker/repo/projects.ts`, `wrangler.jsonc` (cron),
  `tests/ai-history.test.ts`, `tests/files.test.ts`, `README.md`.
- Sửa: `src/App.tsx`, `src/App.css`, `src/components/Header.tsx`, `src/components/ExportMenu.tsx`,
  `src/components/AIAssistant.tsx`, `src/components/auth/LoginPage.tsx`,
  `src/components/auth/RegisterPage.tsx`, `src/components/auth/UserPages.tsx`, `src/i18n.auth.ts`,
  `src/styles/auth.css`, `src/styles/admin.css`, `src/styles/shell.css`, `docs/AUTH.md`.

## 6. Lưu ý cho người tiếp nhận
- Chạy TypeScript phía frontend bằng `-p tsconfig.app.json` (`tsconfig.json` chỉ là tệp tham
  chiếu, `files: []`, nên `-p tsconfig.json` không kiểm tra gì).
- CSS trong `src/App.css` nằm trong phạm vi `.app-shell` nên dùng được bí danh
  (`--surface`, `--text`, `--text-2`, `--border`, …); `auth.css` / `admin.css` dùng token gốc
  (`--text-primary`, `--surface-primary`, `--border-default`, …).
- Khi thêm nhà cung cấp OAuth mới: bổ sung vào `OAUTH_PROVIDERS` trong `worker/lib/oauth.ts`,
  thêm biến môi trường vào `.env.example` và biểu tượng trong `src/components/ProviderIcon.tsx`.
- Luồng OAuth đã cài đặt đầy đủ (Authorization Code + PKCE S256, `state` lưu băm trong D1 dùng
  một lần, cookie HttpOnly chống login-CSRF, chống open-redirect); phần duy nhất còn thiếu là
  credential thật của nhà cung cấp.
