# USaD SQL Studio — Hệ thống thiết kế (Minimal Developer IDE)

> **DESIGN_SYSTEM.md LÀ QUY CHUẨN THIẾT KẾ CHÍNH THỨC VÀ BẮT BUỘC CHO TOÀN BỘ HỆ THỐNG USaD SQL STUDIO.**
>
> **MỌI TRANG, COMPONENT, MODAL, FORM, BẢNG DỮ LIỆU VÀ TÍNH NĂNG MỚI ĐỀU PHẢI TUÂN THỦ DESIGN SYSTEM NÀY.**
>
> Tài liệu này là **hợp đồng giao diện** của USaD SQL Studio (React 19 + Vite + TypeScript).
> Mọi màn hình, thành phần và trạng thái mới đều phải đọc giá trị từ token trong
> `src/styles/tokens.css`. Không hard-code màu, cỡ chữ, bo góc hay bóng đổ trong component.
>
> **Nguyên tắc tối thượng: READABILITY FIRST — USABILITY FIRST — CONSISTENCY FIRST.**

## Mục lục

1. [Định hướng thiết kế](#1-định-hướng-thiết-kế)
2. [Cấu trúc tệp & kiến trúc token](#2-cấu-trúc-tệp--kiến-trúc-token)
3. [Bảng màu](#3-bảng-màu)
4. [Chế độ sáng / tối & bộ màu nhấn](#4-chế-độ-sáng--tối--bộ-màu-nhấn)
5. [Tương phản & màu mực thích ứng](#5-tương-phản--màu-mực-thích-ứng)
6. [Kiểu chữ, khoảng cách, bo góc, bóng](#6-kiểu-chữ-khoảng-cách-bo-góc-bóng)
7. [Chuyển động](#7-chuyển-động)
8. [Hiệu ứng kính trong suốt](#8-hiệu-ứng-kính-trong-suốt)
9. [Khung ứng dụng & điều hướng ngang](#9-khung-ứng-dụng--điều-hướng-ngang)
10. [Bản đồ trang & quy tắc riêng từng trang](#10-bản-đồ-trang--quy-tắc-riêng-từng-trang)
11. [Xuất HTML · PNG · PDF](#11-xuất-html--png--pdf)
12. [Trạng thái & phản hồi](#12-trạng-thái--phản-hồi)
13. [Responsive](#13-responsive)
14. [Khả năng truy cập](#14-khả-năng-truy-cập)
15. [Ngôn ngữ & quy tắc tiếng Việt (bắt buộc)](#15-ngôn-ngữ--quy-tắc-tiếng-việt-bắt-buộc)
16. [Bề mặt nghịch đảo: admin console](#16-bề-mặt-nghịch-đảo-admin-console)

---

## 1. Định hướng thiết kế

| Nguyên tắc | Ý nghĩa thực tế trong sản phẩm |
| --- | --- |
| **IDE tối giản (Linear · VS Code)** | Bề mặt phẳng, viền 1px mảnh, bo góc vuông (2–6px), bóng đổ gần như không có. Không gradient trang trí. |
| **Nội dung là vua** | Không gian làm việc (sơ đồ, trình soạn SQL) chiếm phần lớn diện tích; thanh công cụ gọn, có thứ tự. |
| **Không khẩu hiệu** | Không còn khối giới thiệu (eyebrow + phụ đề dài). Mỗi trang chỉ có tên chức năng và công cụ. |
| **Một nguồn sự thật** | `src/styles/tokens.css` là nơi duy nhất định nghĩa giá trị. Component chỉ tiêu thụ token. |
| **Sáng/tối ngang hàng** | Mọi cặp màu phải đạt tối thiểu 4.5:1 ở **cả hai** chế độ. |
| **Chuyển động có lý do** | 120–220ms, chỉ để giải thích thay đổi (vị trí, xuất hiện, nhấn). Tôn trọng `prefers-reduced-motion`. |
| **Tiếng Việt là gốc** | Giao diện, chú thích trợ năng và tài liệu mặc định bằng tiếng Việt có dấu (xem §15). |

## 2. Cấu trúc tệp & kiến trúc token

```
src/
├─ styles/tokens.css   # NGUỒN SỰ THẬT: màu, spacing, radius, shadow, glass, type, motion
├─ styles/shell.css    # thanh điều hướng ngang, menu kính, menu tài khoản, menu Xuất, chuyển trang
├─ styles/auth.css     # trang đăng nhập + admin console (bề mặt nghịch đảo)
├─ index.css           # reset, font, thanh cuộn, vòng focus, prefers-reduced-motion
├─ App.css             # thành phần nội dung trang (chỉ đọc token)
├─ nav.ts              # kiến trúc thông tin: 5 nhóm điều hướng + PageId
├─ lib/export.ts       # xuất HTML/PNG/PDF (không phụ thuộc thư viện ngoài)
├─ lib/diagramExport.ts# dựng sơ đồ CSDL thành SVG độc lập
└─ components/*.tsx    # chỉ dùng className → class trong App.css / shell.css
```

**Ba tầng token**: primitive (`--brand-800`, `--blue-600`…) → semantic (`--surface-primary`,
`--text-secondary`, `--accent-solid`…) → alias tương thích (`--shell`, `--page-bg`, `--text-2`…) khai
báo trên `.app-shell`. Code mới dùng tên ngữ nghĩa; **không viết `#hex` ngoài `tokens.css`**.

## 3. Bảng màu

Gốc trung tính lạnh (graphite/slate) + **một** màu tín hiệu cobalt.

| Nhóm | Token | Light | Dark |
| --- | --- | --- | --- |
| Nền ứng dụng | `--background-app` | `#f4f6f9` | `#0f1419` |
| Bề mặt | `--surface-primary` | `#ffffff` | `#161c23` |
| | `--surface-secondary` | `#f8fafc` | `#1b222a` |
| | `--surface-tertiary` | `#eef1f5` | `#212a33` |
| | `--surface-canvas` (sơ đồ) | `#fcfdfe` | `#141a20` |
| | `--surface-inverse` | `#18202b` | `#0b1015` |
| Chữ | `--text-primary` | `#10151c` | `#edf1f6` |
| | `--text-secondary` | `#4a5563` | `#a3aebd` |
| | `--text-tertiary` | `#5f6b7a` | `#8794a4` |
| | `--text-disabled` | `#98a2b0` | `#5f6b7a` |
| Viền | `--border-default` | `#e2e6ec` | `#262f3a` |
| | `--border-subtle` | `#eef1f5` | `#1e262f` |
| | `--border-strong` | `#cdd4dd` | `#36424f` |
| Accent | `--accent` (nét/biểu tượng) | `#3b82f6` | `#60a5fa` |
| | `--accent-solid` (nền mang chữ) | `#2563eb` | `#2563eb` |
| | `--accent-soft` | `#e8f0ff` | tint 16% |
| | `--accent-ink` (chữ trên `-soft`) | `#1e40af` | `#93b4ff` |
| Trạng thái | `--status-{success,warning,danger,info}` + `-soft` + `-ink` | xem `tokens.css` | bản dark đã nâng sáng |
| Dữ liệu | `--cat-*` (+ `-ink`) | chấm DBMS, avatar, biểu tượng chỉ số | |

## 4. Chế độ sáng / tối & bộ màu nhấn

- `ThemeMode`: `light`, `dark`, `system` (mặc định `system`); lưu ở `localStorage['docsql.settings']`.
- `<html data-theme="light|dark" data-accent="cobalt|violet|teal|amber|rose">`; script trong `index.html`
  chạy trước khi vẽ để chống nháy màu.
- **Cobalt là mặc định**. Preset cũ (`coral`, `mint`) đã bị bỏ; giá trị lạ trong localStorage tự rơi về
  `cobalt` nên không làm hỏng dữ liệu người dùng.
- Mỗi preset chỉ đổi họ accent; nền/chữ/viền giữ nguyên nên tương phản không phụ thuộc màu người dùng chọn.
- Bất biến: chữ trên `--accent-solid` luôn ≥ 4.5:1 (mực trắng trên `#2563eb` / `#5b3fd6` / `#0f766e` /
  `#b45309` / `#be123c`).

## 5. Tương phản & màu mực thích ứng

1. **Bề mặt có token riêng** → dùng thẳng cặp token đã kiểm: `--surface-*` + `--text-*`;
   `--accent-solid` + `--text-on-accent`.
2. **Bề mặt lấy từ dữ liệu/người dùng** (màu bảng trong sơ đồ, swatch accent, avatar) → gọi
   `readableInk()` / `readableInkForGradient()` trong `src/lib/contrast.ts` (WCAG 2.x).
3. **Nền “vùng chết”** → không đặt chữ trực tiếp; dùng chip tint 14% + màu `-ink`.

**Cấm**: chữ trắng trên `--accent` tín hiệu; placeholder mờ (đã ép `--text-tertiary`, `opacity: 1`);
`filter: brightness()` để sửa tương phản; báo trạng thái chỉ bằng màu; viết màu trực tiếp trong component.

Số đo (light): `--text-primary` 17.6:1 · `--text-secondary` 7.4:1 · `--text-tertiary` 5.6:1 (5.1:1 trên
`--surface-tertiary`) · trắng trên `--accent-solid` 5.2:1.

## 6. Kiểu chữ, khoảng cách, bo góc, bóng

| Token | Giá trị | Dùng cho |
| --- | --- | --- |
| `--font-sans` | Inter → Be Vietnam Pro → Segoe UI | giao diện |
| `--font-mono` | JetBrains Mono → Cascadia Mono → Consolas | SQL, tên bảng/cột, số liệu |
| `--text-page-title` | 22px | `h1` trong `.page-bar` |
| `--text-section-title` | 16px | tiêu đề modal/khối |
| `--text-card-title` | 13px | tiêu đề thẻ |
| `--text-body` / `--text-table` / `--text-button` | 13.5 / 12.5 / 12.5px | nội dung / bảng / nút |
| `--space-1…8` | 4…40px | thang khoảng cách (bội của 4) |
| `--radius-xs/sm/md/lg/xl/2xl` | 2 / 3 / 4 / 6 / 6 / 8px | bo vuông |

Bóng `--shadow-xs/sm/md/lg` chỉ để tách lớp nhẹ (menu, modal, toast); nền càng tối thì bóng càng ít hiệu
lực → dùng viền `--border-inverse` thay bóng.

## 7. Chuyển động

- `--duration-fast: 120ms`, `--duration-base: 160ms`, `--duration-slow: 220ms`;
  `--ease-standard: cubic-bezier(0.2, 0.7, 0.3, 1)`.
- Chỉ animate `transform`, `opacity`, màu và viền; không bounce, không phóng to quá mức.
- **Mục điều hướng**: nền đổi nhẹ (`--accent-soft`), vạch chỉ báo 2px trượt ra từ giữa
  (`.topnav-button::after`, `scaleX`), mũi tên xoay 180°.
- **Menu/dropdown**: `menu-in` = fade-in + `translateY(-4px)` → `none` (160ms).
- **Chuyển trang**: `.page-enter` = fade + `translateY(4px)` → `none` (220ms), gắn `key={page}`.
- `prefers-reduced-motion` vô hiệu mọi animation (`index.css`, `App.css`, `shell.css` đều có luật riêng).

## 8. Hiệu ứng kính trong suốt

Áp dụng **có kiểm soát** — chỉ cho 4 loại thành phần:

| Thành phần | Class | Token |
| --- | --- | --- |
| Thanh điều hướng trên | `.topbar` | `--glass-bg`, `--glass-blur`, `--glass-border` |
| Menu con của nhóm | `.topnav-menu` | `--glass-bg-strong`, `--glass-shadow` |
| Menu tài khoản, menu Xuất | `.account-panel`, `.export-dropdown` | như trên |
| Bảng điều hướng mobile | `.topnav-sheet` | như trên |

Yêu cầu: nền trắng trong suốt nhẹ (`rgba(255,255,255,.78–.9)`), `backdrop-filter: blur(14px)`, viền mỏng
`--glass-border`, **không** giảm tương phản chữ, **không** dùng cho thẻ nội dung hay toàn trang.

## 9. Khung ứng dụng & điều hướng ngang

### 9.1 Kiến trúc thông tin — đúng 5 nhóm

| Nhóm | Mục trong menu con | Vì sao ở đây |
| --- | --- | --- |
| **Tổng quan** | Tổng quan | số liệu và hoạt động thật của không gian |
| **Dự án** | Dự án · Dự án mới | vòng đời lược đồ: tìm, lọc, tạo, đổi tên, xoá |
| **Thiết kế CSDL** | Sơ đồ CSDL | ERD · bảng · cột · quan hệ · phiên bản · nhập/xuất SQL |
| **Công cụ** | Trình SQL · Chuyển đổi CSDL · Giả lập dữ liệu | việc hằng ngày trên lược đồ |
| **AI & Tài liệu** | Phân tích AI · Tài liệu · Hỏi AI | phân tích, tài liệu sinh từ lược đồ, trợ lý AI |

- Định nghĩa duy nhất ở `src/nav.ts` (`navGroups`, `pageIds`, `groupOfPage`). Không rải mục điều hướng ra
  nơi khác, không thêm nhóm thứ sáu.
- **Bấm nhóm → mở menu con** (kính): mỗi mục có tên + một dòng mô tả ngắn, mục đang mở có dấu tích.
- Chỉ báo nhóm đang hoạt động: nền `--accent-soft` + vạch dưới 2px.
- Việc của tài khoản (**Kho của tôi · Cài đặt · Trợ giúp · Giao diện · Đăng nhập**) nằm trong
  `.account-panel` ở góc phải — không chiếm chỗ trên thanh điều hướng.
- Hành động nhanh trên thanh: Trợ lý AI, Ngôn ngữ, Sáng/Tối.

### 9.2 Thành phần của thanh

`Header.tsx` → `.topbar` (48px, kính): `.topbar-brand` (logo + tên) · `.topnav` (5 nhóm) ·
`.topbar-actions` (`.topbar-icon`, `.account-trigger`). Trên ≤ 900px: `.topnav` ẩn, `.topbar-burger`
mở `.topnav-sheet` (danh sách đầy đủ theo nhóm).

## 10. Bản đồ trang & quy tắc riêng từng trang

| `?view=` | Thành phần | Khối CSS chính | Quy tắc riêng |
| --- | --- | --- | --- |
| `dashboard` | `WorkspacePage → Dashboard` | `.page-bar`, `.stat-strip`, `.dashboard-columns` | 4 chỉ số trong **một** dải thống nhất (không phải 4 thẻ bo tròn); danh sách dự án + hoạt động + trạng thái kết nối; mọi số đọc từ store thật. |
| `projects` | `ProjectsPage` | `.page-bar-tools`, `.project-table`, `.project-dialog` | bảng có tìm kiếm, lọc DBMS, sắp xếp, mở / đặt đang mở / đổi tên / xoá (hai bước), tạo dự án (trống hoặc mẫu). |
| `designer` | `Designer` | `.designer-page`, `.workspace-grid`, `.canvas-shell` | canvas là trọng tâm; toolbar: mô hình (MCD/MLD/MPD/ERD/DFD) · zoom · tự sắp xếp · thêm bảng/quan hệ · hoàn tác/làm lại · **Xuất** · ẩn/hiện chi tiết. |
| `playground` | `SqlPlayground` | `.playground-layout`, `.query-toolbar`, `.monaco-wrap`, `.results-panel` | editor Monaco là trung tâm; toolbar: dự án · **Xuất** · xoá · định dạng · chạy; explorer bên phải đọc bảng thật của dự án đang mở. |
| `converter` | `ConverterPage` | `.converter-layout`, `.report-*` | theo quy trình cấu hình → xem trước → xác nhận hai bước. |
| `simulator` | `DataSimulator` | `.simulator-layout` | danh sách dự án/bảng đọc từ store, không có lựa chọn giả. |
| `analyzer` | `Analyzer` | `.analysis-*` | có ghi chú rõ khi số liệu là bản xem trước. |
| `docs` | `Documentation` | `.docs-layout`, `.docs-section`, `.docs-rel-list` | nội dung sinh từ lược đồ đang mở (bảng, quan hệ thật) + **Xuất** HTML/PNG/PDF. |
| `/login` · `/register` · `/forgot-password` | `auth/*` | `.auth-*` | bảng thương hiệu nghịch đảo + thẻ form đặc. |
| `/internal/a8f92d71c6e84b/admin` (đăng nhập) · `/internal/a8f92d71c6e84b/admin/*` | `admin/*` | `.adm-*` | bảng điều khiển sáng kiểu developer §16. |
| `/dashboard`, `/projects` (người dùng) | `UserPages` | `.user-shell`, `.user-bar` | dữ liệu máy chủ, tách khỏi studio. |

**Quy tắc chung cho mọi trang**: không lặp lại thành phần, không đặt quá nhiều thẻ thông tin, không chú
thích dài, thao tác liên quan đặt gần nhau, nội dung chính chiếm diện tích lớn nhất.

## 11. Xuất HTML · PNG · PDF

- `ExportMenu.tsx` — nút **Xuất** duy nhất (menu kính 3 lựa chọn). Chỉ đặt ở trang có nội dung xuất được:
  **Thiết kế CSDL** (sơ đồ), **Trình SQL** (vùng làm việc), **Tài liệu** (tài liệu).
- `lib/diagramExport.ts` — `buildDiagramSvg(nodes, edges, dark)` vẽ lại sơ đồ từ dữ liệu (không chụp
  khung nhìn) → ảnh chứa **toàn bộ** sơ đồ kể cả khi lớn hơn màn hình.
- `lib/export.ts`:
  - **HTML** — `exportHtml`: nhân bản vùng làm việc + nhúng toàn bộ CSS cùng nguồn vào tài liệu độc lập
    (đúng `data-theme`/`data-accent` nên giữ nguyên màu sắc; mở trực tiếp bằng trình duyệt).
  - **PNG** — `exportPng`: sơ đồ vẽ qua SVG → canvas (canvas không nhiễm); vùng DOM vẽ qua `foreignObject`
    + CSS nhúng, kích thước lấy theo `scrollWidth/scrollHeight` nên phần cuộn vẫn vào ảnh. Tỉ lệ 2×.
  - **PDF** — `exportPdf`: chia ảnh thành trang A4 ngang (842×595pt), nhúng JPEG `/DCTDecode`, tự dựng
    bảng `xref` (PDF 1.4). Nội dung dài tự sang trang, không cắt mất thành phần.
- Không có nút giả: mọi lựa chọn đều tạo tệp thật và báo kết quả qua toast (`exp.done` / `exp.failed`).
  `tests/export.test.ts` kiểm tra `buildDiagramSvg` và `buildPdf` (kể cả bảng xref).

## 12. Trạng thái & phản hồi

- **Rỗng** (`.result-empty`): tiêu đề ngắn + một câu hướng dẫn + một hành động.
- **Đang tải**: chỉ báo mảnh (`.spin` 16px) kèm nhãn tiếng Việt.
- **Lỗi** (`.sql-validation-errors`, `.field-error`): `--status-danger-soft` / `-ink`, nói rõ *cái gì sai*
  và *cách sửa*.
- **Thành công**: `.toast-message` (`role="status"`, tự ẩn sau 3.6s, có nút đóng).
- **Xoá**: hai bước (bấm → `icon-button-danger-armed` → bấm lại), không dùng `window.confirm`.

## 13. Responsive

| Khổ | Hành vi |
| --- | --- |
| ≥ 1181px | thanh điều hướng đầy đủ nhãn; menu con có mô tả |
| 901–1180px | nhãn nhóm ẩn, chỉ còn biểu tượng; menu con vẫn đầy đủ |
| ≤ 900px | `.topnav` ẩn → `.topbar-burger` mở `.topnav-sheet`; `.stat-strip` 2 cột; bảng dự án ẩn cột phụ; `.app-main` đệm 12px |
| ≤ 640px | ẩn nhãn ngôn ngữ; dialog tạo dự án một cột; menu Xuất/tài khoản căn phải |

Mục điều hướng không bao giờ tràn hay chồng lên nhau (`.topnav` ẩn nhãn trước khi hết chỗ).

## 14. Khả năng truy cập

- Nút chỉ có biểu tượng: bắt buộc `aria-label` + `title`.
- Nhóm điều hướng: `aria-haspopup`, `aria-expanded`; menu `role="menu"`, mục `role="menuitem"`; đóng bằng
  `Escape` hoặc bấm ra ngoài.
- Vòng focus dùng chung `:focus-visible` (`index.css`); không bao giờ `outline: none` mà không thay thế.
- Vùng bấm ≥ 30×30px (mục điều hướng 30px, hàng bảng 32px).
- Không truyền tin chỉ bằng màu; bảng dùng `<th scope="col">`; form có `<label>`/`aria-label`.
- `prefers-reduced-motion` và `prefers-color-scheme` được tôn trọng.

## 15. Ngôn ngữ & quy tắc tiếng Việt (bắt buộc)

> Mọi nội dung hiển thị cho người dùng — nhãn, nút, tiêu đề, mô tả, trợ giúp, thông báo lỗi, trạng thái
> rỗng, chú thích trợ năng (`aria-label`, `title`, `alt`), thông báo hệ thống và tài liệu — **bắt buộc
> viết bằng tiếng Việt có dấu, đúng chính tả, đúng thuật ngữ**; tiếng Việt là mặc định (`vi`), tiếng Anh
> chỉ là bản dịch thứ cấp. Mọi chuỗi mới khai báo trong `src/i18n.tsx` theo cặp `[vi, en]` và đọc qua
> `t('khoá')`. Nghiêm cấm viết cứng chuỗi trong component và để sót chuỗi chưa dịch.

Quy ước thuật ngữ: bảng · cột/trường · khóa chính/khóa ngoại · quan hệ · lược đồ · chuyển đổi CSDL ·
giả lập dữ liệu · xuất SQL · kết nối.

Giọng văn: ngắn, chủ động, hướng hành động. ✅ "Thêm bảng" · ❌ "ADD TABLE" · ❌ "Them bang".

## 16. Admin control panel

Khu vực quản trị (`/internal/a8f92d71c6e84b/admin/*`) là **hệ thống độc lập** với khu vực người dùng:
đường dẫn riêng, cookie riêng, API riêng (`/api/admin*`), stylesheet riêng `src/styles/admin.css`
(tiền tố `.adm-*`), từ điển riêng `src/i18n.admin.ts`.

Phong cách: **Light Developer Control Panel** — cùng ngôn ngữ với studio (nền trắng/xám lạnh, một màu
nhấn cobalt, bo góc 2–8px, viền 1px, bóng mờ) chứ không phải bảng điều khiển tối:

- Thanh điều hướng kính (`.adm-topbar`) với **đúng 5 nhóm**: Tổng quan · Người dùng & Dự án ·
  Quản lý AI · Logs & Giám sát · Hệ thống & Bảo mật. Mỗi nhóm mở menu con (`.adm-navmenu`).
- Trang đăng nhập (`.adm-login`) dùng chính bảng màu sáng đó, không còn "luôn tối"; khối `--adm-*`
  trong `tokens.css` chỉ còn là token dự phòng, không được tham chiếu trong `admin.css`.
- Thẻ nội dung **không** dùng kính; chỉ thanh điều hướng, menu con, menu tài khoản, sheet di động và
  modal dùng `--glass-*` (giống quy tắc §1 của studio).
- Bảng số liệu dùng `.adm-stat` (nhãn nhỏ in hoa + số lớn), bảng dữ liệu `.adm-table`, huy hiệu
  `.adm-badge` (ok/warn/danger/muted/accent), công tắc `.adm-switch`, biểu đồ cột SVG `.adm-chart`.
- Responsive: ≤ 980px ẩn `.adm-nav`, mở `.adm-sheet` bằng `.adm-burger`; ≤ 620px form và mô tả
  chuyển một cột, bảng cuộn ngang trong `.adm-table-wrap`.
- Chuyển động 120–220ms; `prefers-reduced-motion` tắt animation của menu/modal/chuyển trang.
- Không có số liệu giả: mọi thẻ số liệu đọc từ `/api/admin/*`; không có dữ liệu thì hiển thị
  trạng thái rỗng (`adm.empty`, `adm.dashboard.noAiData`, `adm.aiLogs.empty`).

Các trang dùng chung `.adm-shell` + `.adm-topbar` với trang người dùng (`/dashboard`, `/projects`) để
hai khu vực có cùng nhịp thị giác nhưng không chia sẻ phiên hay API.



