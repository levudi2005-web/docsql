# USaD SQL Studio — Hệ thống quản trị (Admin System) & Trung tâm AI

Tài liệu bàn giao: kiến trúc, route, API, migration, secret và những chức năng đã kiểm thử.
Khu vực quản trị là **hệ thống độc lập** với khu vực người dùng: đường dẫn riêng, cookie riêng,
bảng phiên riêng, API riêng và ma trận quyền riêng.

## 1. Đường dẫn cố định

| Route | Trang |
| --- | --- |
| `/internal/a8f92d71c6e84b/admin` | Đăng nhập quản trị |
| `/internal/a8f92d71c6e84b/admin/dashboard` | Tổng quan |
| `/internal/a8f92d71c6e84b/admin/users` | Quản lý người dùng |
| `/internal/a8f92d71c6e84b/admin/projects` | Quản lý dự án |
| `/internal/a8f92d71c6e84b/admin/ai` | Trung tâm AI (công tắc toàn hệ thống) |
| `/internal/a8f92d71c6e84b/admin/ai/providers` | Nhà cung cấp & Model |
| `/internal/a8f92d71c6e84b/admin/ai/keys` | API Keys |
| `/internal/a8f92d71c6e84b/admin/ai/logs` | Logs AI |
| `/internal/a8f92d71c6e84b/admin/ai/usage` | Thống kê AI |
| `/internal/a8f92d71c6e84b/admin/logs` | Logs hệ thống |
| `/internal/a8f92d71c6e84b/admin/security` | Hệ thống & Bảo mật |
| `/internal/a8f92d71c6e84b/admin/settings` | Cài đặt & Chính sách |

- Không có route quản trị nào nằm trong `/user/...`, `/dashboard`, `/projects` hay `/editor`.
- Đường dẫn cũ `/admin/*` được **chuyển hướng** về địa chỉ cố định mới (`legacyAdminRedirect`).
- Hằng số đường dẫn nằm một chỗ: `src/admin/routes.ts` (`ADMIN_BASE`).

## 2. Phân quyền (RBAC — `worker/lib/rbac.ts`)

| Quyền | USER | ADMIN | SUPER_ADMIN |
| --- | --- | --- | --- |
| `studio.use`, `projects.own` | ✓ | ✓ | ✓ |
| `admin.access`, `users.read`, `users.manage` | | ✓ | ✓ |
| `projects.readAll`, `projects.manage` | | ✓ | ✓ |
| `ai.monitor`, `ai.manage` (bật/tắt AI, provider, model) | | ✓ | ✓ |
| `dbms.manage`, `storage.manage`, `system.read`, `audit.read` | | ✓ | ✓ |
| `ai.keys` (API key), `ai.policy` (chính sách AI) | | | ✓ |
| `admins.manage`, `roles.assign`, `security.manage`, `sessions.revoke`, `secretKey.manage` | | | ✓ |

Mọi API quản trị đi qua `guardAdmin` = phiên quản trị + CSRF + quyền RBAC (+ step-up khi cần),
và quyền được đọc lại từ D1 ở **mỗi** yêu cầu nên hạ quyền có hiệu lực ngay lập tức.

## 3. API đã tạo (Worker — `worker/routes/*`)

**Xác thực quản trị**
`POST /api/admin-auth/login` · `POST /api/admin-auth/logout` · `GET /api/admin-auth/me` ·
`POST /api/admin-auth/step-up` · `POST /api/admin-auth/bootstrap`

**Tổng quan & hệ thống**
`GET /api/admin/overview` · `GET /api/admin/system` · `GET /api/admin/security` ·
`PATCH /api/admin/security` · `POST /api/admin/secret-key/rotate` · `POST /api/admin/secret-key/revoke` ·
`GET /api/admin/sessions` · `DELETE /api/admin/sessions/:id` · `POST /api/admin/sessions/revoke-all` ·
`POST /api/admin/users/:id/sessions/revoke` · `GET /api/admin/admins`

**Người dùng & dự án**
`GET /api/admin/users` · `GET /api/admin/users/:id` · `PATCH /api/admin/users/:id` ·
`PUT /api/admin/users/:id/roles` · `GET /api/admin/projects` · `PATCH /api/admin/projects/:id` (khoá/mở) ·
`DELETE /api/admin/projects/:id?confirm=<tên dự án>`

**Trung tâm AI**
`GET /api/admin/ai` · `POST /api/admin/ai/global` · `GET|POST /api/admin/ai/providers` ·
`PATCH|DELETE /api/admin/ai/providers/:id` · `POST /api/admin/ai/providers/:id/toggle` ·
`POST /api/admin/ai/providers/:id/test` · `GET|POST /api/admin/ai/models` ·
`PATCH|DELETE /api/admin/ai/models/:id` · `POST /api/admin/ai/models/:id/toggle` ·
`POST /api/admin/ai/models/:id/default` · `GET|POST /api/admin/ai/keys` · `PATCH|DELETE /api/admin/ai/keys/:id` ·
`POST /api/admin/ai/keys/:id/verify|toggle|revoke` · `GET|PATCH /api/admin/ai/policy` ·
`GET /api/admin/ai/logs` · `GET /api/admin/ai/logs.csv` · `GET /api/admin/ai/logs/:id` ·
`GET /api/admin/ai/usage`

**Logs hệ thống**
`GET /api/admin/logs` (bí danh `/api/admin/audit-logs`) · `GET /api/admin/logs.csv`

**Cổng AI cho người dùng**
`GET /api/ai/status` · `POST /api/ai/chat`

Tất cả API trên đều trả JSON `no-store`, `X-Frame-Options: DENY`, CSP `default-src 'none'` và chặn
cross-origin ở tầng yêu cầu (`isSameOrigin`).

## 4. Database migration

`migrations/0002_admin_ai_system.sql` — **chỉ thêm**, không xoá dữ liệu cũ:

- `audit_logs.level` (`ALTER TABLE … ADD COLUMN`, backfill theo category/severity) + chỉ mục
  → 5 mức `INFO · WARNING · ERROR · CRITICAL · SECURITY`.
- `projects.locked_at`, `projects.locked_by`, `projects.lock_reason` → khoá dự án.
- `ai_settings` (công tắc, hạn mức, timeout, retry, đồng thời, fallback, thời hạn log).
- `ai_providers`, `ai_models`, `ai_credentials`, `ai_usage_logs`, `ai_inflight` + chỉ mục.

Áp dụng: `npm run db:migrate:local` hoặc `npm run db:migrate:remote`.
Bộ test chạy **toàn bộ** thư mục `migrations/` theo đúng thứ tự tên tệp (`tests/d1-sqlite.ts`).

> Từ đợt CSDL (migration `0004` → `0011`), toàn bộ schema, khoá, ràng buộc, chỉ mục, seed và
> hướng dẫn triển khai D1 được ghi đầy đủ trong **`docs/DATABASE.md`**. Bổ sung liên quan tới
> quản trị: `admin_permissions` + `admin_role_permissions` (ma trận quyền seed khớp `rbac.ts`),
> `audit_logs.request_id`, `api_request_logs`, `system_metrics`, `daily_usage_statistics`,
> `feature_flags`, `system_settings`.

## 5. Biến môi trường & secret

| Tên | Loại | Ý nghĩa |
| --- | --- | --- |
| `ADMIN_KEY_PEPPER` | secret (bắt buộc) | Pepper cho HMAC-SHA-256 của Admin Secret Key |
| `BOOTSTRAP_TOKEN` | secret | Mã dùng một lần để khởi tạo Super Admin đầu tiên |
| `AI_KEY_ENCRYPTION_KEY` | secret (bắt buộc để lưu API key) | 32 byte hex/base64 — khoá AES-256-GCM mã hoá API key |
| `PBKDF2_ITERATIONS` | var | Số vòng PBKDF2 (mặc định 210000) |
| `ENVIRONMENT`, `APP_VERSION` | var | Hiển thị ở trang Hệ thống |

Đặt secret bằng `wrangler secret put <TÊN>`; không có secret nào nằm trong mã nguồn, file cấu hình
hay log. Thiếu `AI_KEY_ENCRYPTION_KEY` thì API từ chối lưu key (fail closed) thay vì lưu bản rõ.
Worker yêu cầu `ADMIN_KEY_PEPPER` và `BOOTSTRAP_TOKEN` tối thiểu 16 ký tự; hướng dẫn sinh giá trị,
quản lý khóa mã hóa AI và bootstrap an toàn bằng PowerShell nằm trong [AUTH.md](./AUTH.md) §6–7.

Hiện `wrangler.jsonc` chỉ đặt `ENVIRONMENT=development` ở cấp gốc và không có `env.production`.
Xác minh Cloudflare Build command/environment cùng vars Dashboard trước production; không giả định
named environment kế thừa cấu hình gốc.

## 6. Chức năng đã hoàn thành

**Tách biệt & xác thực**
- Hai luồng độc lập: người dùng (`/login`, `/register`, `/forgot-password`, `/dashboard`, `/projects`)
  và quản trị (đường dẫn cố định ở §1). Không dùng chung cookie, token hay state.
- Đăng nhập quản trị ba yếu tố (email + mật khẩu + Admin Secret Key), xác thực ở server, kiểm tra
  role trước khi tạo phiên, rate limit + khoá tạm thời, ghi nhận mọi lần thành công/thất bại.
- Đăng xuất thu hồi phiên; Admin Session hết hạn sau 15 phút rỗi và có trần tuyệt đối.
- Hạ quyền / khoá tài khoản có hiệu lực ở yêu cầu kế tiếp (quyền đọc lại từ DB mỗi lần gọi).

**Trung tâm AI**
- Công tắc `AI SYSTEM: ON / OFF` — tắt là **chặn ở backend** (`/api/ai/chat` trả 503 `ai_disabled`),
  cấu hình và API key còn nguyên; bật lại chỉ khi đã có provider + key + model sẵn sàng.
  Mọi lần đổi ghi audit: người thực hiện, thời gian, lý do (bắt buộc khi tắt).
- Bật/tắt từng provider, thêm/sửa/xoá cấu hình, kiểm tra kết nối thật (`probeProvider`).
- Quản lý model: thêm/sửa/xoá, bật/tắt, chọn model mặc định, giới hạn lượt/ngày, bảng giá,
  khả năng tương thích khai báo theo provider/model.
- API key: mã hoá AES-256-GCM ngay trong Worker, chỉ trả `sk-****abcd` + fingerprint; kiểm tra key
  bằng một lượt gọi thật; thu hồi thì **xoá ciphertext**; không ghi log, không trả bản rõ.
- Chính sách: hạn mức ngày toàn hệ thống / theo người dùng / theo provider / theo model, token/ngày,
  timeout, số lần thử lại, giới hạn đồng thời, fallback provider (chỉ khi bật rõ ràng).
- Thống kê: lượt gọi, thành công/thất bại, token vào/ra/tổng, độ trễ trung bình, chi phí ước tính
  (chỉ khi model có bảng giá — không bịa giá), theo provider/model/người dùng, lọc 24h/7d/30d/90d/tuỳ chỉnh.
- Logs AI: mỗi lượt gọi (kể cả thất bại) được ghi; tìm kiếm, lọc, xem chi tiết, xuất CSV.
- Trợ lý AI trong studio gọi đúng cổng trên (`POST /api/ai/chat`) nên khi AI tắt, người dùng thấy
  thông báo tạm ngưng thay vì câu trả lời.

**Quản trị người dùng & dự án**
- Danh sách + tìm kiếm, hồ sơ chi tiết (dự án, phiên, mức dùng AI, lịch sử hoạt động), khoá/mở khoá
  tài khoản, thu hồi toàn bộ phiên, gán vai trò (chỉ SUPER_ADMIN, có chặn tự nâng cấp).
- Khoá/mở khoá dự án kèm lý do: chủ sở hữu chỉ còn đọc được (PATCH/DELETE trả 403 `project_locked`).
- Xoá dự án yêu cầu xác nhận đúng tên dự án (`?confirm=<tên>`) và dự án phải được mở khoá trước.

**Logs & giám sát**
- Logs hệ thống 5 mức (`INFO/WARNING/ERROR/CRITICAL/SECURITY`), lọc theo thời gian, người thực hiện,
  loại sự kiện, mức, trạng thái; xuất CSV. Ghi từ backend, không sửa/xoá từ giao diện.

**Giao diện**
- Bảng điều khiển sáng kiểu developer: nền trắng/xám lạnh, cobalt làm màu nhấn, bo góc nhỏ, viền mảnh,
  kính nhẹ ở thanh điều hướng và menu; **5 nhóm điều hướng**, chức năng cùng nhóm nằm trong menu con.
- Responsive: desktop đầy đủ nhãn, ≤ 980px dùng hamburger + sheet, ≤ 620px form một cột.
- Không có số liệu giả: mọi thẻ số liệu đọc từ API; trạng thái rỗng hiển thị rõ "chưa có dữ liệu".

## 7. Chưa kết nối thực tế / giới hạn đã biết

| Hạng mục | Tình trạng | Ghi chú |
| --- | --- | --- |
| Chi phí AI | Chỉ **ước tính nội bộ** | Chưa đối chiếu hoá đơn nhà cung cấp; model chưa khai giá thì để trống |
| `max_retries` | Đã lưu và áp dụng cho chính sách, nhưng gateway hiện chỉ **gọi lại sau fallback** | Vòng thử lại trong cùng provider chưa bật để tránh nhân chi phí |
| Thiết kế dự án của studio | Vẫn **local-first** (`localStorage`) | Bảng `projects` trong D1 chứa bản ghi tạo qua `/api/projects`; SQL workspace có sandbox SQLite riêng và kiểm tra quyền sở hữu ở Worker. Khoá dự án D1 không đồng nghĩa SQL được chạy trên D1 |
| Dự án bị khoá trong studio | Không áp dụng | Studio đọc/ghi kho cục bộ, không đi qua `/api/projects/:id` |
| Gửi/nhận email | Chưa có | Không có dịch vụ mail; khôi phục mật khẩu dùng mã khôi phục |
| Kết nối provider thật | Cần API key thật của bạn | Nút "Kiểm tra" gọi thật tới provider; thiếu mạng hoặc key sai sẽ báo lỗi cụ thể |

## 8. Kết quả kiểm thử

- `npx tsc -b` — 0 lỗi (app + worker + tests).
- `npm test` — **57/57** pass (trước đây 43): thêm `tests/admin-ai.test.ts` (10 ca) và
  `tests/admin-console.test.ts` (4 ca) cùng `fetch` giả lập cho provider AI.
- `npx oxlint` — 0 error, 8 warning (đều là `react(set-state-in-effect)` — cùng loại cảnh báo đã có
  từ trước ở lớp auth).
- `npx vite build` — thành công (chỉ còn cảnh báo kích thước chunk và directive của react-compiler).

Các ca kiểm thử then chốt: công tắc AI chặn thật và ghi audit kèm lý do; tắt provider riêng lẻ ngắt
lượt gọi; API key không lộ ra frontend/DB/log; thu hồi key xoá ciphertext; thiếu khoá mã hoá thì từ
chối lưu key; hạn mức người dùng chặn lượt vượt; log + chi phí ước tính + CSV + thống kê đọc từ DB;
fallback chỉ chạy khi bật và ghi rõ nguồn dự phòng; ADMIN không chạm được key/chính sách; giá trị
chính sách ngoài miền bị bỏ qua; khoá dự án + xoá phải xác nhận tên; hồ sơ người dùng + thu hồi
phiên; logs hệ thống 5 mức + bộ lọc + CSV; trạng thái hệ thống từ dữ liệu thật.
