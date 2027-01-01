#!/usr/bin/env node
/**
 * Khởi tạo Super Admin đầu tiên bằng một request duy nhất.
 * Secret chỉ được in sau khi Worker xác nhận thành công; script không ghi file.
 */
import { randomBytes } from 'node:crypto'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const BASE32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const SAFE_ERROR_CODES = new Set([
  'bad_request',
  'bootstrap_completed',
  'bootstrap_disabled',
  'forbidden',
  'secret_not_configured',
])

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

function generateSecretKey() {
  const body = base32Encode(randomBytes(20)).padEnd(32, 'X').slice(0, 32)
  return `ADM-${body.match(/.{4}/g).join('-')}`
}

export function bootstrapEndpoint(baseUrl) {
  let url
  try {
    url = new URL(baseUrl)
  } catch {
    throw new Error('invalid_url')
  }

  const hostname = url.hostname.toLowerCase()
  const isLoopback = hostname === 'localhost'
    || hostname.endsWith('.localhost')
    || hostname === '127.0.0.1'
    || hostname === '[::1]'
  const isSecure = url.protocol === 'https:'
  const isLocalHttp = url.protocol === 'http:' && isLoopback

  if (!url.hostname || (!isSecure && !isLocalHttp) || url.username || url.password || url.search || url.hash) {
    throw new Error('insecure_or_invalid_url')
  }

  const prefix = url.pathname.replace(/\/+$/, '')
  return `${url.origin}${prefix}/api/admin-auth/bootstrap`
}

export async function runBootstrap({
  baseUrl = process.argv[2] ?? process.env.DOCSQL_URL ?? 'http://127.0.0.1:8787',
  env = process.env,
  fetchImpl = fetch,
  log = console.log,
  reportError = console.error,
} = {}) {
  let endpoint
  try {
    endpoint = bootstrapEndpoint(baseUrl)
  } catch {
    reportError('✖ URL không hợp lệ; URL production bắt buộc phải dùng HTTPS.')
    return false
  }

  const token = env.DOCSQL_BOOTSTRAP_TOKEN ?? ''
  const email = env.ADMIN_EMAIL ?? ''
  const password = env.ADMIN_PASSWORD ?? ''
  const displayName = env.ADMIN_NAME ?? 'Super Admin'

  if (!token || token.length < 16) {
    reportError('✖ Thiếu DOCSQL_BOOTSTRAP_TOKEN (>= 16 ký tự). Đặt bằng: wrangler secret put BOOTSTRAP_TOKEN')
    return false
  }
  if (!email || !password) {
    reportError('✖ Thiếu ADMIN_EMAIL hoặc ADMIN_PASSWORD trong biến môi trường.')
    return false
  }
  if (password.length < 12 || !/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) {
    reportError('✖ ADMIN_PASSWORD phải >= 12 ký tự, gồm cả chữ và số.')
    return false
  }

  const secretKey = generateSecretKey()
  let response
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-bootstrap-token': token },
      body: JSON.stringify({ email, password, displayName, secretKey }),
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    })
  } catch {
    reportError('✖ Không thể xác nhận kết quả do lỗi mạng hoặc redirect. Không chạy lại ngay; hãy xác minh trạng thái bootstrap trước.')
    return false
  }

  let payload
  try {
    payload = await response.json()
  } catch {
    payload = null
  }

  if (!response.ok) {
    const candidate = payload?.error?.code
    const code = SAFE_ERROR_CODES.has(candidate) ? candidate : `http_${response.status}`
    reportError(`✖ Khởi tạo thất bại: ${code}`)
    if (code === 'bootstrap_completed') reportError('  → Đã có quản trị viên. Dùng trang quản trị để xoay vòng khoá.')
    if (code === 'bootstrap_disabled') reportError('  → Worker chưa đặt secret BOOTSTRAP_TOKEN.')
    if (code === 'secret_not_configured') reportError('  → Worker chưa đặt secret ADMIN_KEY_PEPPER.')
    return false
  }

  if (
    payload?.ok !== true
    || typeof payload.admin?.email !== 'string'
    || typeof payload.credential?.fingerprint !== 'string'
    || typeof payload.recoveryCode !== 'string'
  ) {
    reportError('✖ Phản hồi không xác nhận bootstrap thành công. Không chạy lại ngay; hãy xác minh trạng thái bootstrap trước.')
    return false
  }

  log('✔ Đã tạo Super Admin:', email)
  log('  Secret Key fingerprint:', payload.credential.fingerprint)
  log('')
  log('  ┌──────────────────────────────────────────────────────────────────────┐')
  log('  │  ADMIN SECRET KEY — CHỈ HIỆN MỘT LẦN, HÃY LƯU VÀO KÉT AN TOÀN        │')
  log('  └──────────────────────────────────────────────────────────────────────┘')
  log('  ' + secretKey)
  log('')
  log('  Mã khôi phục tài khoản (dùng cho /forgot-password):')
  log('  ' + payload.recoveryCode)
  log('')
  log('  Máy chủ chỉ giữ bản băm HMAC-SHA-256 của khoá. Không ghi khoá vào tệp,')
  log('  ảnh chụp, transcript terminal, output chuyển hướng hay chat.')
  return true
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  if (!await runBootstrap()) process.exitCode = 1
}
