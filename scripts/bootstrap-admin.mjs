#!/usr/bin/env node
/**
 * Khởi tạo Super Admin đầu tiên cho SQL Studio.
 *
 * Script sinh Admin Secret Key ngay trên máy bạn bằng CSPRNG của Node
 * (`crypto.randomBytes`), gửi tới Worker đúng MỘT lần rồi in ra terminal.
 * Khoá không được ghi xuống tệp, không nằm trong mã nguồn, không đi vào log:
 * Worker chỉ lưu HMAC-SHA-256(pepper, key) với pepper là Worker Secret.
 *
 * Cách dùng (PowerShell):
 *   $env:DOCSQL_BOOTSTRAP_TOKEN = "<token đã đặt bằng wrangler secret put BOOTSTRAP_TOKEN>"
 *   $env:ADMIN_EMAIL = "admin@your-domain.tld"
 *   $env:ADMIN_PASSWORD = "<mật khẩu >= 12 ký tự, có chữ và số>"
 *   node scripts/bootstrap-admin.mjs                 # mặc định http://127.0.0.1:8787
 *   node scripts/bootstrap-admin.mjs https://docsql.example.workers.dev
 */
import { randomBytes } from 'node:crypto'

const BASE32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

function base32Encode(bytes) {
  let out = ''
  let buffer = 0
  let bits = 0
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += BASE32[(buffer >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += BASE32[(buffer << (5 - bits)) & 31]
  return out
}

/** Sinh khoá 160-bit: ADM-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX */
function generateSecretKey() {
  const body = base32Encode(randomBytes(20)).padEnd(32, 'X').slice(0, 32)
  return `ADM-${body.match(/.{4}/g).join('-')}`
}

const baseUrl = (process.argv[2] ?? process.env.DOCSQL_URL ?? 'http://127.0.0.1:8787').replace(/\/$/, '')
const token = process.env.DOCSQL_BOOTSTRAP_TOKEN ?? ''
const email = process.env.ADMIN_EMAIL ?? ''
const password = process.env.ADMIN_PASSWORD ?? ''
const displayName = process.env.ADMIN_NAME ?? 'Super Admin'

if (!token || token.length < 16) {
  console.error('✖ Thiếu DOCSQL_BOOTSTRAP_TOKEN (>= 16 ký tự). Đặt bằng: wrangler secret put BOOTSTRAP_TOKEN')
  process.exit(1)
}
if (!email || !password) {
  console.error('✖ Thiếu ADMIN_EMAIL hoặc ADMIN_PASSWORD trong biến môi trường.')
  process.exit(1)
}
if (password.length < 12 || !/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) {
  console.error('✖ ADMIN_PASSWORD phải >= 12 ký tự, gồm cả chữ và số.')
  process.exit(1)
}

const secretKey = generateSecretKey()

const response = await fetch(`${baseUrl}/api/admin-auth/bootstrap`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-bootstrap-token': token },
  body: JSON.stringify({ email, password, displayName, secretKey }),
})

const payload = await response.json().catch(() => ({}))

if (!response.ok) {
  const code = payload?.error?.code ?? response.status
  const message = payload?.error?.message ?? 'bootstrap_failed'
  console.error(`✖ Khởi tạo thất bại: ${code} (${message})`)
  if (code === 'bootstrap_completed') console.error('  → Đã có quản trị viên. Dùng trang /internal/a8f92d71c6e84b/admin/settings để xoay vòng khoá.')
  if (code === 'bootstrap_disabled') console.error('  → Worker chưa đặt secret BOOTSTRAP_TOKEN.')
  if (code === 'secret_not_configured') console.error('  → Worker chưa đặt secret ADMIN_KEY_PEPPER.')
  process.exit(1)
}

console.log('✔ Đã tạo Super Admin:', payload.admin?.email)
console.log('  Secret Key fingerprint:', payload.credential?.fingerprint)
console.log('')
console.log('  ┌──────────────────────────────────────────────────────────────────────┐')
console.log('  │  ADMIN SECRET KEY — CHỈ HIỆN MỘT LẦN, HÃY LƯU VÀO KÉT AN TOÀN        │')
console.log('  └──────────────────────────────────────────────────────────────────────┘')
console.log('  ' + secretKey)
console.log('')
console.log('  Mã khôi phục tài khoản (dùng cho /forgot-password):')
console.log('  ' + (payload.recoveryCode ?? '(không có)'))
console.log('')
console.log('  Máy chủ chỉ giữ bản băm HMAC-SHA-256 của khoá. Nếu mất khoá, hãy đăng nhập')
console.log('  bằng phiên hiện có rồi xoay vòng tại /internal/a8f92d71c6e84b/admin/settings, hoặc thu hồi khoá và')
console.log('  khởi tạo lại từ D1. Không bao giờ ghi khoá vào tệp, ảnh chụp hay chat.')
