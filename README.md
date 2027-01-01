# SQL Studio

Giao diện thiết kế cơ sở dữ liệu: sơ đồ ER (React Flow), trình soạn SQL (Monaco), giả lập dữ liệu,
phân tích AI và tài liệu lược đồ. Công cụ chạy ngay trong trình duyệt (dữ liệu cục bộ trong `localStorage`);
tài khoản, phân quyền và dự án được xác thực bởi **Cloudflare Worker + D1**.

## Xác thực & phân quyền

Hệ thống tài khoản tách hẳn hai luồng (chi tiết: [`docs/AUTH.md`](docs/AUTH.md)):

| Trang | Mục đích |
| --- | --- |
| `/login`, `/register`, `/forgot-password` | Đăng nhập / đăng ký / khôi phục của **người dùng** (email + mật khẩu, mã khôi phục dùng một lần) |
| `/admin/login` | Đăng nhập **quản trị** riêng biệt: email + mật khẩu + **Admin Secret Key** |
| `/dashboard`, `/projects`, `/editor` | Khu vực người dùng (cần phiên User) |
| `/admin`, `/admin/users`, `/admin/projects`, `/admin/ai`, `/admin/dbms`, `/admin/storage`, `/admin/logs`, `/admin/settings` | Bảng điều khiển quản trị (cần phiên Admin + quyền RBAC) |
| mọi đường dẫn khác (`/`, `/designer`, `/converter`, …) | Studio SQL như trước, không cần đăng nhập |

- Ba vai trò: `USER` → `ADMIN` → `SUPER_ADMIN`; quyền luôn được kiểm tra tại Worker, không dựa vào menu.
- Không tự đăng ký / tự nâng cấp thành Admin; `ADMIN` không thể cấp quyền `ADMIN`/`SUPER_ADMIN`.
- Hai phiên độc lập: cookie `docsql_user_session` (Lax) và `docsql_admin_session` (Strict, Path `/api`),
  đều `HttpOnly` + `Secure`, kèm CSRF token và khả năng thu hồi; Admin Session hết hạn sau 15 phút rỗi.
- Admin Secret Key 160-bit sinh bằng CSPRNG, chỉ lưu `HMAC-SHA-256(ADMIN_KEY_PEPPER, key)`, có xoay vòng
  và thu hồi, chống dò khoá bằng khoá tạm thời.

## Khu vực quản trị (độc lập với người dùng)

Đường dẫn cố định: `/internal/a8f92d71c6e84b/admin` (đăng nhập) và `/internal/a8f92d71c6e84b/admin/*`
(`dashboard`, `users`, `projects`, `ai`, `ai/providers`, `ai/keys`, `ai/logs`, `ai/usage`, `logs`,
`security`, `settings`). Không có route quản trị nào nằm dưới `/user/...`; `/admin/*` cũ tự chuyển hướng.

- Đăng nhập ba yếu tố (email + mật khẩu + Admin Secret Key), phiên riêng (`docsql_admin_session`,
  SameSite=Strict, Path `/api`), hết hạn sau 15 phút rỗi, có step-up cho thao tác nhạy cảm.
- **Trung tâm AI**: công tắc `AI SYSTEM: ON/OFF` chặn thật ở backend, bật/tắt từng provider, quản lý
  model, API key (mã hoá AES-256-GCM, chỉ hiện `sk-****abcd`), chính sách hạn mức, logs AI + xuất CSV,
  thống kê token/chi phí ước tính theo provider/model/người dùng.
- **Người dùng & dự án**: hồ sơ chi tiết, khoá/mở tài khoản, thu hồi phiên, gán vai trò, khoá dự án
  kèm lý do (chủ sở hữu chỉ còn đọc được), xoá dự án phải xác nhận đúng tên.
- **Logs hệ thống** 5 mức (INFO/WARNING/ERROR/CRITICAL/SECURITY) và trang **Hệ thống** (phiên bản,
  uptime, trạng thái DB/provider, secret đã cấu hình, lỗi gần đây, lịch sử thao tác quản trị).
- Chi tiết bàn giao: `docs/ADMIN.md`.

## Tính năng giao diện

- **Phong cách Minimal Developer IDE**: thanh điều hướng ngang dạng kính, nền trung tính lạnh, bo góc vuông
  (2–6px), một màu tín hiệu cobalt, không gradient trang trí — xem `DESIGN_SYSTEM.md`.
- **5 nhóm điều hướng** (Tổng quan · Dự án · Thiết kế CSDL · Công cụ · AI & Tài liệu); bấm nhóm mở menu con.
  Kho của tôi, Cài đặt, Trợ giúp, Giao diện và Đăng nhập nằm trong menu tài khoản ở góc phải.
- **Đổi ngôn ngữ VI / EN** ngay trên thanh điều hướng (mặc định tiếng Việt, ghi nhớ lựa chọn).
- **Đổi màu giao diện**: 5 bảng màu (Cobalt, Tím, Xanh két, Hổ phách, Hồng) + chế độ Sáng / Tối / Hệ thống.
- **Xuất HTML · PNG · PDF** từ thanh công cụ của Thiết kế CSDL, Trình SQL và Tài liệu
  (`src/lib/export.ts`, `src/lib/diagramExport.ts`).
- Tự động lưu sơ đồ, ngôn ngữ và bảng màu vào `localStorage`.

## Nạp SQL vào trình soạn

Thanh **Nguồn SQL** phía trên trình soạn (`src/components/SqlSourceBar.tsx`) có ba lối vào:

1. **Soạn / dán** — gõ trực tiếp, dán bằng `Ctrl + V` hoặc nút “Dán từ bộ nhớ tạm” (nối thêm vào cuối nội dung đang có).
2. **Tệp từ máy** — chọn tệp hoặc kéo thả `.sql`, `.ddl`, `.txt` (tối đa 1 MB); nội dung nạp thẳng vào Monaco và hiện nhãn tệp kèm số dòng.
3. **Kho của tôi** — mở kho SQL cá nhân; **bắt buộc đăng nhập** (`src/components/LibraryModal.tsx`).

### Tài khoản và kho SQL

- Đăng ký bằng **tài khoản + email + mật khẩu**; mật khẩu được băm PBKDF2-SHA256 (210.000 vòng, muối riêng
  từng tài khoản) trước khi lưu — không bao giờ lưu bản rõ.
- Ngay sau khi đăng ký (hoặc khôi phục) hệ thống hiện **mã bí mật** dạng `DSQL-XXXX-XXXX-XXXX-XXXX` **một lần
  duy nhất**, kèm nút sao chép và tải tệp khôi phục. Chỉ bản băm SHA-256 của mã được lưu, nên phải lưu mã ngay.
- **Khôi phục**: nhập tài khoản/email + mã bí mật + mật khẩu mới. Mỗi lần khôi phục xoay vòng mã mới, mã cũ
  hết hiệu lực.
- **Đăng nhập mạng xã hội**: Google, Facebook, Discord, GitHub. Luồng OAuth thật cần một máy chủ trung gian
  trao đổi mã uỷ quyền (client secret không thể nằm trong trình duyệt): đặt biến môi trường
  `VITE_OAUTH_ENDPOINT=https://<broker>` và nút sẽ chuyển hướng tới
  `<broker>/oauth/<provider>/start?return_to=…`. Khi chưa cấu hình, nút vẫn dùng được ở chế độ thử nghiệm:
  tạo tài khoản liên kết với nhà cung cấp ngay trên thiết bị và **hiện rõ thông báo** đây là chế độ cục bộ.
- Dữ liệu nằm trong `localStorage` khoá `docsql.library.v1` (`accounts`, `items`, `session`). Muốn chuyển sang
  backend thật chỉ cần viết lại các hàm trong `src/lib/library/store.ts` (giữ nguyên chữ ký và mã lỗi
  `AuthFailure`), UI không truy cập kho lưu trữ trực tiếp.

## Công nghệ

Vite 8 · React 19 · TypeScript · `@xyflow/react` · `@monaco-editor/react` · `lucide-react` · oxlint · Cloudflare Workers (Static Assets + API) · D1 (toàn bộ dữ liệu, kể cả Kho SQL — không cần R2)

## Lệnh

```bash
npm install          # cài phụ thuộc
npm run dev          # chạy dev server (proxy /api → wrangler dev ở cổng 8787)
npm run build        # typecheck + build vào dist/
npm run test         # unit + tích hợp API (node --test, D1 giả lập bằng node:sqlite)
npm run preview      # xem bản build
npm run lint         # oxlint
npm run preview:cf   # build + chạy thử bằng wrangler (giống môi trường Cloudflare)
npm run deploy       # build + deploy lên Cloudflare Workers
npm run db:migrate:local    # áp migration D1 vào bản local
npm run db:migrate:remote   # áp migration D1 lên Cloudflare
npm run bootstrap:admin     # khởi tạo Super Admin đầu tiên (xem docs/AUTH.md §7)
```

### Chạy thử toàn bộ hệ thống ở máy

```bash
# .dev.vars (không commit) — xem docs/AUTH.md §6
# ADMIN_KEY_PEPPER=<chuỗi ngẫu nhiên >= 32 byte>
# BOOTSTRAP_TOKEN=<chuỗi ngẫu nhiên >= 16 ký tự>
npm run db:migrate:local
npm run preview:cf   # Worker trên http://127.0.0.1:8787
npm run dev          # Vite trên http://localhost:5173, /api được proxy sang Worker
```


## Triển khai lên Cloudflare

Dự án đã cấu hình sẵn `wrangler.jsonc` (Static Assets, SPA fallback) và `public/_headers`.

> Không dùng `public/_redirects`: quy tắc `/* /index.html 200` trùng với
> `assets.not_found_handling = "single-page-application"` nên Cloudflare từ chối deploy
> (`Invalid _redirects configuration: Infinite loop detected`, mã 100324). SPA fallback do
> `wrangler.jsonc` đảm nhiệm.

**Cách 1 — kết nối GitHub (khuyến nghị)**

1. Cloudflare Dashboard → **Workers & Pages** → **Create** → **Import a repository** → chọn `levudi2005-web/docsql`.
2. Build command: `npm run build` · Build output directory: `dist`.
3. Mỗi lần push lên nhánh `main`, Cloudflare tự build và phát hành.

**Cách 2 — deploy từ máy**

```bash
npx wrangler login   # đăng nhập Cloudflare một lần
npm run deploy
```

`wrangler.jsonc` dùng `assets.not_found_handling = "single-page-application"` nên mọi đường dẫn SPA đều trả về `index.html`;
riêng `/api/*` đi vào Worker (`assets.run_worker_first`).

**Cần chuẩn bị trước lần deploy đầu tiên**

```bash
# D1: chỉ tạo MỚI khi chưa có database. Nếu `docsql-auth` đã tồn tại, lấy ID thật:
#   npx wrangler d1 list            → copy cột Database ID của docsql-auth
# rồi dán vào wrangler.jsonc (d1_databases[0].database_id). UUID toàn số 0 là giá trị mẫu:
# `npm run verify:deploy` (chạy tự động trước `npm run deploy`) sẽ chặn deploy.
npx wrangler d1 create docsql-auth            # chỉ khi chưa có database docsql-auth
npx wrangler secret put ADMIN_KEY_PEPPER      # bắt buộc, xem docs/AUTH.md §6
npx wrangler secret put BOOTSTRAP_TOKEN       # để khởi tạo Super Admin
npm run db:migrate:remote
npm run deploy
npm run bootstrap:admin -- https://docsql.<account>.workers.dev
npx wrangler secret delete BOOTSTRAP_TOKEN    # sau khi đã có Super Admin
```

## Cấu trúc

```
src/
  App.tsx                 # bảng định tuyến cấp cao nhất + shell studio
  appearance.tsx          # provider sáng/tối + màu chủ đạo dùng chung
  i18n.tsx                # từ điển VI/EN + I18nProvider + useI18n()
  i18n.auth.ts            # từ điển cho luồng xác thực người dùng
  i18n.admin.ts           # từ điển riêng cho khu vực quản trị (adm.*)
  theme.ts                # danh sách bảng màu + đọc/ghi cài đặt
  types.ts                # kiểu dữ liệu + sơ đồ mẫu
  App.css / index.css     # layout + component của studio
  auth/
    UserAuth.tsx          # phiên người dùng  (/api/auth/*)
    AdminAuth.tsx         # phiên quản trị   (/api/admin-auth/*)
    messages.ts           # ánh xạ lỗi API → khoá i18n (không lộ thông điệp thô)
  nav.ts                  # kiến trúc điều hướng: 5 nhóm + PageId
  admin/routes.ts         # đường dẫn quản trị cố định + 5 nhóm điều hướng admin
  styles/
    tokens.css            # design token (nguồn sự thật duy nhất)
    shell.css             # thanh điều hướng ngang, menu kính, menu Xuất, chuyển trang
    auth.css              # trang đăng nhập người dùng
    admin.css             # bảng điều khiển quản trị (adm-*)
  components/
    Header.tsx AccountMenu.tsx ExportMenu.tsx ProjectsPage.tsx
    Designer.tsx DetailPanel.tsx TableNode.tsx
    WorkspacePage.tsx AIAssistant.tsx ConverterPage.tsx
    SqlSourceBar.tsx          # nguồn SQL: soạn/dán, tệp từ máy, mở kho
    LibraryModal.tsx          # kho truy vấn local-first (localStorage)
    auth/                     # /login, /register, /forgot-password, /dashboard, /projects
    admin/                    # đăng nhập + 11 trang quản trị (dashboard, users, projects, ai, …)
  lib/
    api.ts                    # fetch + CSRF + chuẩn hoá lỗi
    router.tsx                # router History API (không thêm dependency)
    contrast.ts               # đo tương phản WCAG, chọn mực đọc được
    library/                  # kho SQL cá nhân (local-first)
      crypto.ts               # PBKDF2, SHA-256, sinh mã bí mật
      oauth.ts                # danh sách nhà cung cấp + mối nối VITE_OAUTH_ENDPOINT
      store.ts                # tài khoản, phiên, truy vấn đã lưu
  model/                      # parser, normalizer, transformer, routing, advisor…
  styles/
    tokens.css                # token thiết kế (nguồn sự thật duy nhất)
    auth.css                  # bề mặt xác thực (`auth-*`) và quản trị (`adm-*`)
worker/                       # Cloudflare Worker API
  index.ts                    # bộ định tuyến /api/*, same-origin guard
  lib/                        # crypto, http, rbac, sessions, settings, ratelimit, secretKey, audit,
                              # aiCrypto (AES-256-GCM), aiSettings, aiProvider, aiGateway
  repo/                       # truy vấn D1: users, projects, ai (provider/model/key/usage),
                              # conversations, files, oauth, observability (api_request_logs,
                              # system_metrics, daily_usage_statistics)
  routes/                     # auth, adminAuth, admin, adminAi, ai (cổng AI cho người dùng), projects
migrations/
  0001_auth_foundation.sql    # schema D1 (users, roles, sessions, audit_logs, …)
  0002_admin_ai_system.sql    # level log, khoá dự án, ai_settings/providers/models/credentials/usage
  0003_ai_history_files_oauth.sql   # hội thoại AI, kho tệp, OAuth, DeepSeek mặc định
  0004_identity_profiles.sql        # hồ sơ, tuỳ chọn, token đặt lại mật khẩu / xác minh email
  0005_workspaces_projects.sql      # workspace, thành viên, thiết lập/phiên bản/nhật ký dự án
  0006_sql_studio.sql               # thư viện SQL: thư mục, tài liệu, phiên bản, thẻ, lịch sử, mẫu
  0007_ai_platform.sql              # thiết lập AI theo tài khoản, tệp đính kèm, lời gọi công cụ
  0008_admin_rbac_observability.sql # danh mục quyền, log HTTP, số liệu, tổng hợp ngày
  0009_notifications_settings.sql   # thông báo, cờ tính năng, cấu hình website, bảo trì
  0010_triggers_constraints.sql     # backfill dữ liệu cũ + trigger + UNIQUE bộ phận
  0011_seed_defaults.sql            # seed quyền, ma trận vai trò–quyền, cấu hình, cờ tính năng
  0012_library_files_d1_content.sql # Kho SQL lưu nội dung văn bản trong D1 (bỏ R2)
scripts/
  bootstrap-admin.mjs         # khởi tạo Super Admin đầu tiên
tests/                        # node --test + D1 giả lập (node:sqlite)
docs/AUTH.md                  # tài liệu chi tiết xác thực & phân quyền
docs/ADMIN.md                 # bàn giao hệ thống quản trị & trung tâm AI
docs/DATABASE.md              # thiết kế CSDL D1: bảng, khoá, ràng buộc, chỉ mục, migration, seed
public/_headers
wrangler.jsonc                # Worker + Static Assets + D1 (không còn r2_buckets)
```
