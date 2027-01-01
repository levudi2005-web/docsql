/**
 * Tiện ích HTTP: phản hồi JSON an toàn, cookie, IP máy khách, kiểm tra
 * same-origin. Mọi phản hồi /api/* đều `no-store` và không bị nhúng iframe.
 */

const BASE_HEADERS: Record<string, string> = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store, no-cache, must-revalidate',
  pragma: 'no-cache',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
}

export function jsonResponse(data: unknown, init: { status?: number; headers?: Record<string, string> } = {}): Response {
  return new Response(JSON.stringify(data), {
    status: init.status ?? 200,
    headers: { ...BASE_HEADERS, ...init.headers },
  })
}

export type ErrorCode =
  | 'bad_request'
  | 'invalid_credentials'
  | 'email_taken'
  | 'rate_limited'
  | 'locked'
  | 'unauthenticated'
  | 'forbidden'
  | 'step_up_required'
  | 'not_found'
  | 'method_not_allowed'
  | 'conflict'
  | 'secret_not_configured'
  | 'bootstrap_disabled'
  | 'bootstrap_completed'
  | 'csrf_failed'
  | 'storage_unavailable'
  | 'ai_disabled'
  | 'ai_limit_exceeded'
  | 'ai_not_configured'
  | 'upstream_error'
  | 'internal_error'

const STATUS_BY_CODE: Record<ErrorCode, number> = {
  bad_request: 400,
  invalid_credentials: 401,
  email_taken: 409,
  rate_limited: 429,
  locked: 429,
  unauthenticated: 401,
  forbidden: 403,
  step_up_required: 403,
  not_found: 404,
  method_not_allowed: 405,
  conflict: 409,
  secret_not_configured: 503,
  bootstrap_disabled: 403,
  bootstrap_completed: 409,
  csrf_failed: 403,
  storage_unavailable: 503,
  ai_disabled: 503,
  ai_limit_exceeded: 429,
  ai_not_configured: 503,
  upstream_error: 502,
  internal_error: 500,
}

/**
 * Phản hồi lỗi. `message` chỉ là thông điệp chung, không bao giờ chứa thông tin
 * nhạy cảm (email tồn tại hay không, khoá đúng hay sai, ...).
 */
export function errorResponse(code: ErrorCode, init: { status?: number; message?: string; retryAfter?: number } = {}): Response {
  const headers: Record<string, string> = {}
  if (init.retryAfter) headers['retry-after'] = String(Math.max(1, Math.ceil(init.retryAfter)))
  return jsonResponse(
    { error: { code, message: init.message ?? code }, retryAfter: init.retryAfter ?? null },
    { status: init.status ?? STATUS_BY_CODE[code], headers },
  )
}

export async function readJson<T>(request: Request): Promise<T | null> {
  try {
    const text = await request.text()
    if (!text) return null
    if (text.length > 64_000) return null
    const parsed: unknown = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as T
  } catch {
    return null
  }
}

export function stringField(body: Record<string, unknown> | null, key: string, maxLength = 320): string {
  const value = body?.[key]
  if (typeof value !== 'string') return ''
  // Cắt ký tự điều khiển để không thể chèn dòng mới vào log/cookie.
  let cleaned = ''
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    if (code >= 0x20 && code !== 0x7f) cleaned += char
  }
  return cleaned.trim().slice(0, maxLength)
}

// --------------------------------------------------------------------- cookie
export type CookieOptions = {
  maxAge?: number
  path?: string
  httpOnly?: boolean
  secure?: boolean
  sameSite?: 'Strict' | 'Lax' | 'None'
}

export function parseCookies(header: string | null): Record<string, string> {
  const cookies: Record<string, string> = {}
  if (!header) return cookies
  for (const part of header.split(';')) {
    const separator = part.indexOf('=')
    if (separator < 0) continue
    const name = part.slice(0, separator).trim()
    const value = part.slice(separator + 1).trim()
    if (name) cookies[name] = decodeURIComponent(value)
  }
  return cookies
}

export function serializeCookie(name: string, value: string, options: CookieOptions = {}): string {
  const segments = [`${name}=${encodeURIComponent(value)}`, `Path=${options.path ?? '/'}`]
  if (typeof options.maxAge === 'number') {
    segments.push(`Max-Age=${Math.max(0, Math.floor(options.maxAge))}`)
    segments.push(`Expires=${new Date(Date.now() + Math.max(0, options.maxAge) * 1000).toUTCString()}`)
  }
  if (options.httpOnly !== false) segments.push('HttpOnly')
  if (options.secure) segments.push('Secure')
  segments.push(`SameSite=${options.sameSite ?? 'Lax'}`)
  return segments.join('; ')
}

/** Trả về `true` khi nên gắn cờ Secure (https hoặc localhost). */
export function isSecureRequest(url: URL): boolean {
  return url.protocol === 'https:' || url.hostname === 'localhost' || url.hostname === '127.0.0.1'
}

export function appendCookies(response: Response, cookies: string[]): Response {
  if (!cookies.length) return response
  const headers = new Headers(response.headers)
  for (const cookie of cookies) headers.append('set-cookie', cookie)
  return new Response(response.body, { status: response.status, headers })
}

export function getClientIp(request: Request): string {
  return (
    request.headers.get('cf-connecting-ip')
    ?? request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    ?? 'unknown'
  ).slice(0, 64)
}

/**
 * Chặn CSRF ở mức yêu cầu: với mọi lệnh ghi, `Origin` (nếu có) phải trùng host
 * của API và `Sec-Fetch-Site` (nếu có) không được là cross-site.
 */
export function isSameOrigin(request: Request, url: URL): boolean {
  const origin = request.headers.get('origin')
  if (origin) {
    try {
      if (new URL(origin).host !== url.host) return false
    } catch {
      return false
    }
  }
  const fetchSite = request.headers.get('sec-fetch-site')
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') return false
  return true
}

export function nowSeconds(): number {
  return Math.floor(Date.now() / 1000)
}

/** Phản hồi văn bản (CSV, log tải về): vẫn `no-store` và chặn nhúng iframe. */
export function textResponse(
  body: string,
  contentType: string,
  init: { status?: number; filename?: string } = {},
): Response {
  const headers: Record<string, string> = { ...BASE_HEADERS, 'content-type': contentType }
  if (init.filename) headers['content-disposition'] = `attachment; filename="${init.filename}"`
  return new Response(body, { status: init.status ?? 200, headers })
}

/** Ghép CSV an toàn: bọc mọi ô trong dấu ngoặc kép, chống injection bằng tiền tố '. */
export function toCsv(rows: Array<Record<string, unknown>>, columns: string[]): string {
  const escape = (value: unknown): string => {
    const text = value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value)
    const guarded = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
    return `"${guarded.replace(/"/g, '""')}"`
  }
  const lines = [columns.map((column) => escape(column)).join(',')]
  for (const row of rows) lines.push(columns.map((column) => escape(row[column])).join(','))
  return `${lines.join('\r\n')}\r\n`
}

/**
 * Đọc số nguyên trong khoảng, dùng cho mọi tham số truy vấn phân trang/lọc.
 * Tham số vắng mặt (null) hoặc rỗng phải dùng `fallback` — không được coi là 0.
 */
export function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (value === null || value === undefined || value === '') return fallback
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(parsed)))
}
