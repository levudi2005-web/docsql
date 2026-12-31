# SQL Studio

Giao diện thiết kế cơ sở dữ liệu: sơ đồ ER (React Flow), trình soạn SQL (Monaco), giả lập dữ liệu,
phân tích AI và tài liệu lược đồ. Dữ liệu được lưu cục bộ trong trình duyệt (`localStorage`).

## Tính năng giao diện

- **Phong cách "Plum & Coral"**: thanh điều hướng + topbar tím đậm, nội dung nền tím nhạt, thẻ trắng bo tròn,
  nút gradient coral, hàng đang chọn đảo màu tím đậm.
- **Đổi ngôn ngữ VI / EN** ngay trên topbar (mặc định tiếng Việt, ghi nhớ lựa chọn).
- **Đổi màu giao diện**: 5 bảng màu (Coral, Tím, Bạc hà, Hổ phách, Hồng) + chế độ Sáng / Tối.
- **Nút đóng / mở thanh bên** đặt ở trên cùng của sidebar (thu gọn thành rail chỉ có icon).
- Tự động lưu sơ đồ, ngôn ngữ và bảng màu vào `localStorage`.

## Công nghệ

Vite 8 · React 19 · TypeScript · `@xyflow/react` · `@monaco-editor/react` · `lucide-react` · oxlint · Cloudflare Workers (Static Assets)

## Lệnh

```bash
npm install          # cài phụ thuộc
npm run dev          # chạy dev server
npm run build        # typecheck + build vào dist/
npm run preview      # xem bản build
npm run lint         # oxlint
npm run preview:cf   # build + chạy thử bằng wrangler (giống môi trường Cloudflare)
npm run deploy       # build + deploy lên Cloudflare Workers
```

## Triển khai lên Cloudflare

Dự án đã cấu hình sẵn `wrangler.jsonc` (Static Assets, SPA fallback) cùng `public/_redirects` và `public/_headers`.

**Cách 1 — kết nối GitHub (khuyến nghị)**

1. Cloudflare Dashboard → **Workers & Pages** → **Create** → **Import a repository** → chọn `levudi2005-web/docsql`.
2. Build command: `npm run build` · Build output directory: `dist`.
3. Mỗi lần push lên nhánh `main`, Cloudflare tự build và phát hành.

**Cách 2 — deploy từ máy**

```bash
npx wrangler login   # đăng nhập Cloudflare một lần
npm run deploy
```

`wrangler.jsonc` dùng `assets.not_found_handling = "single-page-application"` nên mọi đường dẫn SPA đều trả về `index.html`.

## Cấu trúc

```
src/
  App.tsx                 # shell: sidebar + topbar + nội dung + toast
  i18n.tsx                # từ điển VI/EN + I18nProvider + useI18n()
  theme.ts                # danh sách bảng màu + đọc/ghi cài đặt
  types.ts                # kiểu dữ liệu + sơ đồ mẫu
  App.css / index.css     # token màu, layout, component
  components/
    Sidebar.tsx Header.tsx Designer.tsx DetailPanel.tsx TableNode.tsx
    WorkspacePage.tsx AIAssistant.tsx
```
