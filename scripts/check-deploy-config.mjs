#!/usr/bin/env node
/**
 * Kiểm tra cấu hình trước khi deploy lên Cloudflare Workers.
 *
 * Hai lỗi triển khai đã từng gặp và được chặn tại đây:
 *  1. `public/_redirects` chứa `/* /index.html 200` — trùng với
 *     `assets.not_found_handling = "single-page-application"`, Cloudflare báo
 *     "Invalid _redirects configuration: Infinite loop detected (code 100324)".
 *  2. `d1_databases[].database_id` vẫn là UUID toàn số 0 (giá trị mẫu) — deploy sẽ
 *     trỏ vào database không tồn tại. Script KHÔNG tạo database mới, chỉ nhắc
 *     cách lấy ID thật của database đang có.
 *  3. `r2_buckets` còn sót lại — Kho SQL đã chuyển hẳn sang D1, bindings R2 sẽ
 *     khiến Cloudflare đòi bật dịch vụ R2 (cần thẻ thanh toán) và deploy thất bại
 *     trên gói Free, nên bị chặn ngay tại đây.
 *
 * Cách dùng:
 *   node scripts/check-deploy-config.mjs        # hoặc: npm run verify:deploy
 *   npm run deploy                              # đã tự chạy bước này trước khi build
 */
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const CONFIG = join(root, 'wrangler.jsonc')
const REDIRECTS = join(root, 'public', '_redirects')

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** UUID toàn số 0 = giá trị mẫu trong wrangler.jsonc, chưa phải database thật. */
const isPlaceholder = (id) => /^0+$/.test(id.replace(/-/g, ''))
/** Quy tắc catch-all biến mọi đường dẫn thành index.html (trùng SPA fallback của Assets). */
const SPA_FALLBACK_RE = /^\/\*\s+\/index\.html(\s+200)?\s*$/i

const problems = []
const notes = []

if (!existsSync(CONFIG)) {
  console.error('✗ Không tìm thấy wrangler.jsonc')
  process.exit(1)
}
const raw = readFileSync(CONFIG, 'utf8')

// ---------------------------------------------------------------- assets ----
const spaFallback = /"not_found_handling"\s*:\s*"single-page-application"/.test(raw)
if (!spaFallback) notes.push('assets.not_found_handling không đặt "single-page-application" — route SPA sẽ 404 khi tải lại trang.')
if (!/"run_worker_first"\s*:\s*\[[^\]]*"\/api\/\*"/.test(raw)) {
  notes.push('assets.run_worker_first thiếu "/api/*" — API có thể không tới Worker.')
}

// ------------------------------------------------------------ _redirects ----
if (existsSync(REDIRECTS)) {
  const rules = readFileSync(REDIRECTS, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
  const catchAll = rules.filter((line) => SPA_FALLBACK_RE.test(line))
  if (catchAll.length > 0) {
    problems.push(
      `public/_redirects có quy tắc catch-all "${catchAll[0]}"` +
        (spaFallback ? ' — trùng với assets.not_found_handling nên Cloudflare báo lỗi 100324 (vòng lặp vô hạn).' : '.'),
    )
    problems.push('Cách sửa: xoá quy tắc đó (hoặc xoá hẳn public/_redirects) và để SPA fallback cho wrangler.jsonc.')
  }
}

// ------------------------------------------------------------- D1 bindings --
const ids = [...raw.matchAll(/"database_id"\s*:\s*"([^"]*)"/g)].map((match) => match[1])
const names = [...raw.matchAll(/"database_name"\s*:\s*"([^"]*)"/g)].map((match) => match[1])

if (ids.length === 0) {
  problems.push('wrangler.jsonc không có "database_id" nào trong d1_databases.')
}
ids.forEach((id, index) => {
  const label = names[index] ?? `d1_databases[${index}]`
  if (isPlaceholder(id)) {
    problems.push(`${label}: database_id vẫn là UUID toàn số 0 ("${id}") — không được deploy thật với giá trị mẫu.`)
  } else if (!UUID_RE.test(id)) {
    problems.push(`${label}: database_id không phải UUID hợp lệ ("${id}").`)
  }
})

// ------------------------------------------------------------ R2 bindings ---
// Kho SQL đã chuyển sang D1: mọi binding R2 còn sót lại phải bị chặn.
const r2Blocks = [...raw.matchAll(/"r2_buckets"\s*:\s*\[([\s\S]*?)\]/g)]
if (r2Blocks.length > 0) {
  const buckets = [...r2Blocks[0][1].matchAll(/"bucket_name"\s*:\s*"([^"]*)"/g)].map((match) => match[1])
  problems.push(
    `wrangler.jsonc vẫn còn "r2_buckets"${buckets.length ? ` (${buckets.join(', ')})` : ''}` +
      ' — Kho SQL giờ lưu trong D1, hãy xoá khối r2_buckets (R2 đòi bật dịch vụ trả phí).',
  )
}

if (problems.length > 0) {
  console.error('✗ Chưa thể deploy — cấu hình còn lỗi:')
  for (const problem of problems) console.error(`  - ${problem}`)
  if (ids.some(isPlaceholder)) {
    console.error('')
    console.error('Lấy Database ID của D1 đang có (KHÔNG tạo database mới):')
    console.error('  1) npx wrangler login')
    console.error('  2) npx wrangler d1 list          # tìm dòng docsql-auth → copy cột Database ID')
    console.error('  3) dán vào wrangler.jsonc → d1_databases[0].database_id')
    console.error('  (hoặc Cloudflare Dashboard → Storage & Databases → D1 → docsql-auth → Database ID)')
  }
  process.exit(1)
}

for (const note of notes) console.warn(`! ${note}`)
console.log(`✓ wrangler.jsonc: ${ids.length} D1 binding có database_id hợp lệ (${names.join(', ') || 'không tên'})`)
console.log('✓ wrangler.jsonc: không còn r2_buckets (Kho SQL lưu trong D1)')
console.log('✓ public/_redirects: không có quy tắc SPA catch-all gây vòng lặp')
