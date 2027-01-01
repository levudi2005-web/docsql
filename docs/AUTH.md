# Xác thực & Phân quyền — SQL Studio

Tài liệu này mô tả hệ thống xác thực **tách biệt hoàn toàn** giữa người dùng thường (User)
và quản trị viên (Admin) của SQL Studio, chạy trên **Cloudflare Workers + D1** (không cần R2).

## 1. Kiến trúc

```
Trình duyệt
 ├─ /login /register /forgot-password   → UserAuthProvider  → cookie docsql_user_session / docsql_user_csrf
 ├─ /admin/login                        → AdminAuthProvider → cookie docsql_admin_session / docsql_admin_csrf
 ├─ /dashboard /projects /editor        → yêu cầu phiên User (API vẫn kiểm tra lại ở Worker)
 └─ /admin/*                            → yêu cầu phiên Admin (API vẫn kiểm tra lại ở Worker)

Cloudflare Worker (worker/index.ts)
 ├─ /api/auth/*        xác thực người dùng (đăng ký, đăng nhập, quên mật khẩu, đăng xuất)
 ├─ /api/admin-auth/*  xác thực quản trị (email + mật khẩu + Admin Secret Key, step-up, bootstrap)
 ├─ /api/admin/*       API quản trị — mọi route đều qua guardAdmin(): phiên → CSRF → RBAC → step-up
 ├─ /api/projects/*    dự án cá nhân, chỉ chủ sở hữu
 └─ /api/telemetry/*   số liệu tổng hợp cho trang quản trị DBMS

D1 (migrations/0001_auth_foundation.sql)
 roles · users · user_roles · user_sessions · user_login_attempts
 admin_credentials · admin_sessions · admin_login_attempts
 audit_logs · security_settings · projects
```

Nguyên tắc bất biến:

1. **Không có giao diện đăng nhập dùng chung.** `/login` (Soft UI sáng) và `/admin/login`
   (nền tối, khiên bảo mật, 3 trường) là hai trang riêng, hai provider riêng, hai bộ cookie riêng.
2. **Không có đăng ký Admin.** `POST /api/auth/register` luôn gán vai trò `USER` và bỏ qua mọi
   trường `role`/`roles` client gửi lên.
3. **Quyền được quyết định ở Worker.** `guardAdmin()` đọc lại vai trò từ D1 ở *mỗi* yêu cầu,
   nên hạ quyền có hiệu lực tức thì. Ẩn menu ở frontend chỉ là tiện ích.
4. **Secret Key không bao giờ rời máy chủ** (trừ đúng một lần khi Worker tự sinh khoá mới lúc xoay vòng).
5. **Không OTP/SMS.** Khôi phục mật khẩu dùng mã khôi phục CSPRNG dùng một lần.

## 2. Luồng xác thực người dùng

| Bước | Endpoint | Ghi chú |
| --- | --- | --- |
| Đăng ký | `POST /api/auth/register` | Băm PBKDF2-SHA256 (210.000 vòng, muối riêng), tạo vai trò `USER`, trả `recoveryCode` **một lần** |
| Đăng nhập | `POST /api/auth/login` | Giới hạn tần suất theo email + IP; sai mật khẩu và email không tồn tại trả *cùng* một lỗi |
| Phiên hiện tại | `GET /api/auth/me` | Trả hồ sơ + quyền; không bao giờ trả mật khẩu/mã khôi phục |
| Quên mật khẩu | `POST /api/auth/forgot-password` | Cần email + mã khôi phục; xoay vòng mã, thu hồi mọi phiên cũ |
| Đăng xuất | `POST /api/auth/logout` | Đánh dấu `revoked_at` trong D1 rồi xoá cookie |

- Cookie phiên: `docsql_user_session` — `HttpOnly`, `Secure` (https/localhost), `SameSite=Lax`, `Path=/api`, TTL 7 ngày trượt, trần 30 ngày.
- Cookie CSRF: `docsql_user_csrf` — `HttpOnly=false`, `Path=/`; client gửi lại qua header `X-CSRF-Token` ở mọi lệnh ghi.
- Mật khẩu: tối thiểu 10 ký tự, phải có chữ và số.
- Vai trò `ADMIN`/`SUPER_ADMIN` **vẫn đăng nhập được ở `/login`** (họ là người dùng hợp lệ) nhưng
  phiên đó *không* mở được API quản trị — cần phiên Admin riêng.

## 3. Luồng xác thực quản trị

`POST /api/admin-auth/login` kiểm tra **bắt buộc theo thứ tự**:

1. `Administrator Email` + `Administrator Password` (PBKDF2; nếu email không tồn tại vẫn chạy PBKDF2 để không lộ thời gian).
2. `Admin Secret Key` — so khớp `HMAC-SHA-256(ADMIN_KEY_PEPPER, key)` theo thời gian hằng.
3. Tài khoản phải có vai trò `ADMIN` hoặc `SUPER_ADMIN` (đọc từ `user_roles`).

Sai **bất kỳ** bước nào → cùng một phản hồi `401 invalid_credentials`
(`admin_credentials_incorrect`), đồng thời ghi `admin_login_attempts` + `audit_logs` với lý do thật
(`bad_email_password` / `bad_secret` / `not_admin`) để người vận hành điều tra.

Khi hợp lệ: tạo `admin_sessions` (15 phút idle, trần 8 giờ), phát cookie
`docsql_admin_session` (`HttpOnly`, `SameSite=Strict`, `Path=/api`) + `docsql_admin_csrf`.

**Xác thực lại (step-up)**: `POST /api/admin-auth/step-up` với Secret Key, hiệu lực 10 phút
(`secret_step_up_seconds`). Các thao tác cực kỳ nhạy cảm yêu cầu step-up: xoay vòng/thu hồi khoá,
đổi cấu hình bảo mật, thu hồi phiên. Mỗi lần đăng nhập mới `secret_verified_at = NULL` — phải xác thực lại.

**Khóa tạm thời**: ≥ 5 lần sai trong 15 phút (theo email) hoặc ≥ 3 lần sai Secret Key (dò khoá)
hoặc ≥ 20 lần sai từ một IP → `429 locked` kèm `retryAfter`; sự kiện ghi `admin.login.locked`.

## 4. RBAC

| Vai trò | Quyền |
| --- | --- |
| `USER` | `studio.use`, `projects.own` |
| `ADMIN` | + `admin.access`, `users.read`, `users.manage`, `projects.readAll`, `projects.manage`, `ai.monitor`, `dbms.manage`, `storage.manage`, `audit.read` |
| `SUPER_ADMIN` | + `admins.manage`, `roles.assign`, `security.manage`, `sessions.revoke`, `secretKey.manage` |

Quy tắc chống leo thang quyền (`worker/lib/rbac.ts`):

- Không ai đổi được vai trò của **chính mình** (`self_role_change`).
- `ADMIN` chỉ gán/gỡ được vai trò `USER`; mọi vai trò ≥ `ADMIN` trả `permission_denied`.
- `ADMIN` không khoá/mở khoá được tài khoản bậc ≥ `ADMIN` và không đụng được chính mình.
- Hạ quyền có hiệu lực tức thì: phiên quản trị của tài khoản bị hạ quyền bị thu hồi
  (`revoked_reason = 'role_revoked'`), và `readAdminSession()` đọc lại vai trò ở mỗi yêu cầu.
- Mọi lần bị từ chối đều ghi `admin.roles.denied` (mức `critical`).

## 5. Cơ sở dữ liệu (D1)

Migration: `migrations/0001_auth_foundation.sql` (một tệp, idempotent nhờ `IF NOT EXISTS`).

| Bảng | Vai trò chính | Ghi chú thiết kế |
| --- | --- | --- |
| `roles` | 3 vai trò + `level` | `UNIQUE(name)` |
| `users` | tài khoản dùng chung | `email_normalized UNIQUE`; `password_hash` dạng `pbkdf2_sha256$…`; `recovery_code_hash` (SHA-256) |
| `user_roles` | gán vai trò | PK `(user_id, role_id)`, FK `ON DELETE CASCADE/RESTRICT` |
| `user_sessions` | phiên người dùng | `token_hash UNIQUE`, `revoked_at`, index `(user_id)`, `(expires_at)` |
| `user_login_attempts` | chống dò mật khẩu | index `(email_normalized, created_at DESC)`, `(ip, created_at DESC)` |
| `admin_credentials` | khoá bí mật quản trị | `key_hash` = HMAC-SHA-256; **unique index bán phần** `WHERE is_active = 1` ⇒ tối đa một khoá hiệu lực |
| `admin_sessions` | phiên quản trị | `idle_expires_at`, `expires_at`, `secret_verified_at`, `revoked_at/by/reason` |
| `admin_login_attempts` | chống dò khoá | `reason` ∈ `ok / bad_email_password / bad_secret / not_admin / locked` |
| `audit_logs` | kiểm toán | `severity CHECK(...)`, `metadata` JSON đã lọc bí mật |
| `security_settings` | chính sách bảo mật | cặp key/value, có miền giá trị hợp lệ trong `worker/lib/settings.ts` |
| `projects` | dự án người dùng | FK `owner_id → users(id) ON DELETE CASCADE` |

Thời gian: `INTEGER` = giây epoch UTC (so sánh trực tiếp, không phụ thuộc timezone).
Token phiên và CSRF chỉ lưu **SHA-256**; khoá bí mật chỉ lưu **HMAC-SHA-256 có pepper**.

```bash
npx wrangler d1 create docsql-auth          # 1 lần, rồi dán database_id vào wrangler.jsonc
npm run db:migrate:local                    # áp migration vào D1 local (--local)
npm run db:migrate:remote                   # áp migration lên D1 thật (--remote)
```

## 6. Cloudflare Worker Secrets

Không bao giờ đặt trong `wrangler.jsonc` hay `.env` được commit:

```bash
# Tạo 32 byte ngẫu nhiên; nhập giá trị được in vào prompt của Wrangler.
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
npx wrangler secret put ADMIN_KEY_PEPPER

# Tạo 24 byte ngẫu nhiên (32 ký tự base64url); nhập vào prompt của Wrangler.
node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"
npx wrangler secret put BOOTSTRAP_TOKEN

# Tạo đúng 32 byte cho AES-256-GCM; lưu ổn định, không xoay nếu còn ciphertext cần đọc.
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
npx wrangler secret put AI_KEY_ENCRYPTION_KEY
```

Mã nguồn hiện yêu cầu `ADMIN_KEY_PEPPER` và `BOOTSTRAP_TOKEN` tối thiểu 16 ký tự;
khuyến nghị dùng các giá trị ngẫu nhiên nêu trên. `ADMIN_KEY_PEPPER` phải được giữ ổn định
sau khi đã tạo credential vì nó tham gia xác minh Admin Secret Key. `AI_KEY_ENCRYPTION_KEY`
phải giải mã thành đúng 32 byte; Worker nhận 64 ký tự hex hoặc Base64 của 32 byte.
Nếu mất/thay khóa này, các API key AI đã mã hóa trong D1 không thể giải mã.

Thiếu `ADMIN_KEY_PEPPER` ⇒ toàn bộ `/api/admin-auth/*` trả `503 secret_not_configured` (fail closed).
Thiếu `BOOTSTRAP_TOKEN` ⇒ `POST /api/admin-auth/bootstrap` trả `403 bootstrap_disabled`.
Các lệnh `wrangler secret put` sẽ hỏi giá trị trong prompt: không đặt giá trị bí mật trên dòng
lệnh, không bật PowerShell transcription và không lưu đầu ra tạo khóa vào tệp hoặc clipboard history.

Phát triển cục bộ: tạo `.dev.vars` (đã nằm trong `.gitignore`) với hai dòng trên rồi chạy
`npm run preview:cf` (hoặc `wrangler dev` + `npm run dev`; Vite proxy `/api` → `127.0.0.1:8787`).

### 6.1 Đăng nhập bằng nhà cung cấp ngoài (OAuth)

Nhà cung cấp được bật khi và chỉ khi có **đủ cả** `CLIENT_ID` và `CLIENT_SECRET`. Thiếu một
trong hai ⇒ `GET /api/auth/oauth/providers` trả `enabled: false` và nút tương ứng trong
`/login`, `/register` bị vô hiệu hoá (không giả lập đăng nhập thành công). Xem `.env.example`.

| Nhà cung cấp | Biến môi trường |
| --- | --- |
| Google | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |
| GitHub | `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` |
| Discord | `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET` |
| Facebook | `FACEBOOK_CLIENT_ID`, `FACEBOOK_CLIENT_SECRET` |

```bash
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
# …lặp lại cho từng nhà cung cấp bạn muốn bật
```

`OAUTH_REDIRECT_BASE` (không bí mật, đặt trong `vars` hoặc `.dev.vars`) là gốc URL công khai;
bỏ trống thì Worker dùng origin của request. Redirect URI khai báo ở trang nhà cung cấp:

```
<OAUTH_REDIRECT_BASE>/api/auth/oauth/<provider>/callback
```

Route liên quan: `GET /api/auth/oauth/providers`, `GET /api/auth/oauth/identities`,
`DELETE /api/auth/oauth/identities/:provider`,
`GET /api/auth/oauth/:provider/start?link=1&redirect=/dashboard`,
`GET /api/auth/oauth/:provider/callback`. Lỗi được trả về UI qua `?oauth_error=`
(`not_configured`, `provider_denied`, `state_mismatch`, `state_expired`, `token_exchange_failed`,
`identity_taken`, `account_suspended`, `email_unverified`, `profile_unavailable`).

Trong ứng dụng: `/login` và `/register` hiển thị khối nút OAuth (`OAuthButtons`), còn
`/dashboard` có mục “Tài khoản đã liên kết” (`LinkedAccounts`) để liên kết / huỷ liên kết.

## 7. Khởi tạo Super Admin đầu tiên

`POST /api/admin-auth/bootstrap` chỉ chạy được khi **chưa có** tài khoản `ADMIN`/`SUPER_ADMIN` nào
(nếu có trả `409 bootstrap_completed`), yêu cầu header `X-Bootstrap-Token`.

```powershell
function ConvertFrom-SecureInput([System.Security.SecureString] $Value) {
  $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Value)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
}

$bootstrapInput = Read-Host "Bootstrap token" -AsSecureString
$passwordInput = Read-Host "Admin password" -AsSecureString
try {
  $env:DOCSQL_BOOTSTRAP_TOKEN = ConvertFrom-SecureInput $bootstrapInput
  $env:ADMIN_PASSWORD = ConvertFrom-SecureInput $passwordInput
  $env:ADMIN_EMAIL = Read-Host "Admin email"
  node scripts/bootstrap-admin.mjs https://docsql.<account>.workers.dev
} finally {
  Remove-Item Env:DOCSQL_BOOTSTRAP_TOKEN -ErrorAction SilentlyContinue
  Remove-Item Env:ADMIN_PASSWORD -ErrorAction SilentlyContinue
  Remove-Item Env:ADMIN_EMAIL -ErrorAction SilentlyContinue
  $bootstrapInput.Dispose()
  $passwordInput.Dispose()
}
```

`Read-Host -AsSecureString` tránh hiển thị token/mật khẩu khi nhập; script không tự ghi chúng vào
tệp hoặc log. Chạy trong terminal riêng tư, không bật transcription, không redirect/ghi stdout
vào CI hoặc tệp: khi thành công script chỉ in Admin Secret Key và recovery code một lần.
URL production bắt buộc HTTPS; chỉ HTTP loopback mới được dùng cho phát triển cục bộ.
Nếu lỗi mạng/redirect làm mất xác nhận, không chạy lại ngay: kiểm tra trạng thái bootstrap trước.
Sau khi thành công, hãy xoá `BOOTSTRAP_TOKEN`:

```bash
npx wrangler secret delete BOOTSTRAP_TOKEN
```

`wrangler.jsonc` hiện đặt `ENVIRONMENT` ở vars cấp gốc thành `development` và không khai báo
`env.production`. Không thể suy ra từ repository liệu Cloudflare Builds dùng `--env production`
hay vars Dashboard riêng. Trước khi production, xác minh build command/environment trong Cloudflare;
chỉ sau đó cấu hình `ENVIRONMENT=production` trong đúng environment đang deploy. Không dùng cấu hình
`development` hiện tại để kết luận môi trường Worker production.

## 8. Quản lý Admin Secret Key

- **Sinh khoá**: CSPRNG (Web Crypto `crypto.getRandomValues` trong Worker, `crypto.randomBytes`
  trong script bootstrap) → 20 byte = 160 bit → dạng `ADM-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX`
  (Crockford base32, bỏ `I L O U`). Không có khoá mặc định, không hard-code.
- **Lưu trữ**: `admin_credentials.key_hash = HMAC-SHA-256(ADMIN_KEY_PEPPER, key)`; `key_fingerprint`
  = 12 ký tự đầu của SHA-256(key) để nhận diện. Không có bản rõ ở bất kỳ bảng nào (có test khẳng định).
- **Xoay vòng**: `POST /api/admin/secret-key/rotate` (SUPER_ADMIN + step-up).
  Khoá cũ bị `is_active = 0, revoked_at, revoke_reason = 'rotated'` **ngay trong cùng batch**;
  mọi phiên quản trị khác bị thu hồi, phiên hiện tại phải xác thực lại bằng khoá mới.
  Khoá mới do Worker sinh và **chỉ trả về một lần** trong phản hồi (`Cache-Control: no-store`);
  không lưu, không ghi audit log. Có thể gửi `secretKey` tự sinh từ két của bạn để Worker không bao giờ thấy bản rõ.
- **Thu hồi**: `POST /api/admin/secret-key/revoke` (SUPER_ADMIN + step-up) đặt `is_active = 0`
  và đóng **toàn bộ** phiên quản trị ⇒ không thể đăng nhập lại cho đến khi cài khoá mới.
- **Chống dò khoá**: 3 lần sai Secret Key trong 15 phút ⇒ khoá tạm thời (`secret_probe`), audit mức `critical`.
- **Không xuất hiện ở**: source code, bundle frontend, D1, audit log, thông báo lỗi. Test `11c`, `11g`
  quét toàn bộ bảng và toàn bộ audit log để khẳng định điều này.

## 9. Bảng route & API

| Đường dẫn UI | Bảo vệ |
| --- | --- |
| `/login`, `/register`, `/forgot-password` | công khai |
| `/admin/login` | công khai (trang riêng cho quản trị) |
| `/dashboard`, `/projects`, `/editor` | cần phiên **User** (guard ở UI; API kiểm tra lại) |
| `/admin`, `/admin/users`, `/admin/projects`, `/admin/ai`, `/admin/dbms`, `/admin/storage`, `/admin/logs`, `/admin/settings` | cần phiên **Admin** + quyền tương ứng |
| Mọi đường dẫn khác | Studio có thể mở công khai; thực thi SQL cần phiên User và SQLite workspace |

| API | Quyền |
| --- | --- |
| `GET /api/health` | công khai |
| `POST /api/auth/{register,login,forgot-password}` | công khai (same-origin) |
| `GET /api/auth/me`, `POST /api/auth/logout` | phiên User |
| `/api/projects*`, `POST /api/telemetry/conversion` | phiên User, chỉ dữ liệu của chủ sở hữu |
| `POST /api/admin-auth/{login,logout,step-up,bootstrap}` | theo luồng admin |
| `GET /api/admin-auth/me` | phiên Admin |
| `GET /api/admin/overview` | `admin.access` |
| `/api/admin/users*` | `users.read` / `users.manage` / `roles.assign` |
| `/api/admin/projects*`, `/api/admin/ai`, `/api/admin/dbms`, `/api/admin/storage` | quyền tương ứng |
| `/api/admin/audit-logs` | `audit.read` |
| `/api/admin/security*`, `/api/admin/secret-key/*`, `/api/admin/sessions*` | `security.manage` / `secretKey.manage` / `sessions.revoke` + step-up |
| `/api/sql/*` | phiên User + `studio.use`; workspace/project phải thuộc user trong session |
| `/api/admin/sql/workspaces` | phiên Admin + `projects.readAll` / `projects.manage` |

### SQL workspace

- D1 (`DB`) chỉ giữ metadata quyền sở hữu, truy vấn đã lưu và tối đa 100 mục lịch sử/workspace.
  SQL tùy ý chạy trong SQLite-backed Durable Object riêng cho từng workspace; không gửi SQL người
  dùng tới bảng hệ thống D1 và không tuyên bố mỗi user có D1 riêng.
- `POST /api/sql/workspaces` tạo metadata/project SQLite. Mỗi API execute/schema/tables/history đều
  xác thực session ở Worker và truy vấn owner ID từ session; `userId`/`role` trong request không được
  dùng để quyết định quyền. User khác nhận 404 thay vì biết workspace tồn tại.
- DB sandbox tối đa 1 MiB, SQL tối đa 16 KiB, tối đa 20 câu lệnh/request, tối đa 100 dòng và 256 KiB
  kết quả. DDL/DML được thực thi trong transaction; `PRAGMA`, attach, vacuum, transaction-control,
  trigger và virtual-table statements bị chặn.
- Chỉ hỗ trợ SQLite. `MAX_EXECUTION` được kiểm tra giữa các câu lệnh; một câu SQLite đồng bộ riêng lẻ
  không thể bị Worker hủy giữa chừng. Giới hạn CPU của Cloudflare vẫn là chặn cứng của runtime nhưng
  có thể kết thúc request trước khi API trả thông báo timeout SQL riêng.

## 10. Kiểm thử

```bash
npm test            # node --test tests/  (D1 thật qua node:sqlite)
```

Bộ test gọi trực tiếp `worker.fetch` với một D1 giả lập chạy trên SQLite thật
(`tests/d1-sqlite.ts`), nên mọi câu SQL, ràng buộc và chỉ mục đều được kiểm tra như trên Cloudflare.

| # | Yêu cầu | Test |
| --- | --- | --- |
| 1 | User đăng nhập thành công | `user-auth.test.ts` → “1. User đăng ký rồi đăng nhập…” |
| 2 | Admin đăng nhập với đủ 3 thông tin | `admin-auth.test.ts` → “2.” |
| 3 | User truy cập `/admin` bị từ chối | `rbac.test.ts` → “3.” |
| 4 | Admin dùng được khu vực User | `rbac.test.ts` → “4.” |
| 5 | User không gọi được Admin API | `rbac.test.ts` → “5.” (ADMIN bị giới hạn quyền) |
| 6 | Sai Secret Key bị từ chối | `admin-auth.test.ts` → “6.” |
| 7 | Sai mật khẩu bị từ chối | `admin-auth.test.ts` → “7.”, `user-auth.test.ts` → “1b.” |
| 8 | Khoá tạm thời khi thử quá nhiều | `admin-session.test.ts` → “8.”, “8b.” |
| 9 | Admin Session hết hạn 15 phút | `admin-session.test.ts` → “9.”, “9b.” |
| 10 | Đăng xuất thu hồi phiên | `admin-session.test.ts` → “10.”, `user-auth.test.ts` → “1.” |
| 11 | Khoá cũ mất hiệu lực sau xoay vòng | `security.test.ts` → “11.” … “11i.” |
| 12 | Admin không tự nâng thành Super Admin | `rbac.test.ts` → “12.”, “12b.” |
| 13 | Không giả mạo role từ frontend | `rbac.test.ts` → “13.” |

Ngoài ra: CSRF (`10b`), cross-origin (`10c`), mã khôi phục (`1d`), cô lập dự án (`1f`),
nguyên thuỷ mật mã và luật RBAC (`crypto.test.ts`).

## 11. Ghi chú vận hành

- Chạy song song: `npx wrangler dev` (cổng 8787, cần `.dev.vars`) và `npm run dev` (Vite 5173, proxy `/api`).
  Nếu chỉ chạy `npm run dev`, các trang đăng nhập sẽ báo “API chưa chạy…”.
- Có thể mở Studio tại `/` mà chưa đăng nhập; truy vấn SQL và Kho của tôi yêu cầu session User.
- Kho truy vấn hiện tại dùng `/api/sql/saved-queries` và D1, gắn với session Worker. Các tiện ích
  tài khoản cục bộ cũ trong `src/lib/library/store.ts` không được dùng làm danh tính hoặc quyền API.
- `audit_logs.metadata` được lọc bởi `redactMetadata()`: mọi khoá tên chứa
  `secret|password|token|hash|pepper|recovery|credential` bị loại bỏ.


