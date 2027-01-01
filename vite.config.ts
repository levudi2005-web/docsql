import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    // `npm run dev` (Vite) chuyển tiếp /api/* sang Worker chạy bằng `wrangler dev`
    // (cổng 8787) để cookie HttpOnly của phiên hoạt động đúng như trên Cloudflare.
    proxy: {
      '/api': { target: 'http://127.0.0.1:8787', changeOrigin: false },
    },
  },
})
