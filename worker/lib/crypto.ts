/**
 * Nguyên thuỷ mật mã cho Worker. Chỉ dùng Web Crypto (có sẵn trong Cloudflare
 * Workers và Node 20+), không phụ thuộc thư viện ngoài.
 */

const encoder = new TextEncoder()

export const PASSWORD_ALGORITHM = 'pbkdf2_sha256'
export const DEFAULT_PBKDF2_ITERATIONS = 210_000
const MAX_PBKDF2_ITERATIONS = 1_000_000

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(buffer).set(bytes)
  return buffer
}

function logCryptoFailure(operation: string, error: unknown): void {
  const details = error instanceof Error
    ? {
        errorType: error.name,
        message: 'Web Crypto API operation failed',
        stack: error.stack?.split('\n').slice(1).join('\n').slice(0, 3000),
      }
    : { errorType: 'NonError', message: 'A non-Error value was thrown' }
  console.error('[docsql-crypto] Web Crypto operation failed', { operation, ...details })
}

async function subtleOperation<T>(operation: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    logCryptoFailure(operation, error)
    throw error
  }
}

/** Sinh số ngẫu nhiên mật mã (CSPRNG) — không bao giờ dùng Math.random(). */
export function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length)
  try {
    crypto.getRandomValues(bytes)
  } catch (error) {
    logCryptoFailure('crypto.getRandomValues', error)
    throw error
  }
  return bytes
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0')
  return out
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** Base64 thuần JS để mã nguồn chạy được cả trong Worker lẫn Node mà không cần btoa/atob. */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = ''
  for (let index = 0; index < bytes.length; index += 3) {
    const b0 = bytes[index]
    const b1 = bytes[index + 1]
    const b2 = bytes[index + 2]
    out += BASE64_ALPHABET[b0 >> 2]
    out += BASE64_ALPHABET[((b0 & 3) << 4) | ((b1 ?? 0) >> 4)]
    out += b1 === undefined ? '=' : BASE64_ALPHABET[((b1 & 15) << 2) | ((b2 ?? 0) >> 6)]
    out += b2 === undefined ? '=' : BASE64_ALPHABET[b2 & 63]
  }
  return out
}

export function base64ToBytes(value: string): Uint8Array {
  const clean = value.replace(/[^A-Za-z0-9+/]/g, '')
  const bytes: number[] = []
  for (let index = 0; index < clean.length; index += 4) {
    const c0 = BASE64_ALPHABET.indexOf(clean[index])
    const c1 = BASE64_ALPHABET.indexOf(clean[index + 1])
    const c2 = BASE64_ALPHABET.indexOf(clean[index + 2])
    const c3 = BASE64_ALPHABET.indexOf(clean[index + 3])
    if (c0 < 0 || c1 < 0) break
    bytes.push((c0 << 2) | (c1 >> 4))
    if (c2 >= 0) bytes.push(((c1 & 15) << 4) | (c2 >> 2))
    if (c2 >= 0 && c3 >= 0) bytes.push(((c2 & 3) << 6) | c3)
  }
  return new Uint8Array(bytes)
}

// Crockford base32: không có I, L, O, U nên không đọc nhầm khi gõ tay.
const BASE32_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

export function base32Encode(bytes: Uint8Array): string {
  let out = ''
  let buffer = 0
  let bits = 0
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += BASE32_ALPHABET[(buffer >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(buffer << (5 - bits)) & 31]
  return out
}

/** So sánh chuỗi theo thời gian hằng (chống timing attack). */
export function timingSafeEqual(left: string, right: string): boolean {
  const a = encoder.encode(left)
  const b = encoder.encode(right)
  const length = Math.max(a.length, b.length)
  let diff = a.length ^ b.length
  for (let index = 0; index < length; index += 1) {
    diff |= (a[index] ?? 0) ^ (b[index] ?? 0)
  }
  return diff === 0
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await subtleOperation('crypto.subtle.digest(SHA-256)', () =>
    crypto.subtle.digest('SHA-256', toArrayBuffer(encoder.encode(value))))
  return bytesToHex(new Uint8Array(digest))
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await subtleOperation('crypto.subtle.importKey(HMAC/SHA-256)', () =>
    crypto.subtle.importKey(
      'raw',
      toArrayBuffer(encoder.encode(secret)),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    ))
  const signature = await subtleOperation('crypto.subtle.sign(HMAC/SHA-256)', () =>
    crypto.subtle.sign('HMAC', key, toArrayBuffer(encoder.encode(message))))
  return bytesToHex(new Uint8Array(signature))
}

async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<string> {
  const key = await subtleOperation('crypto.subtle.importKey(PBKDF2)', () =>
    crypto.subtle.importKey(
      'raw',
      toArrayBuffer(encoder.encode(password)),
      'PBKDF2',
      false,
      ['deriveBits'],
    ))
  const bits = await subtleOperation('crypto.subtle.deriveBits(PBKDF2/SHA-256)', () =>
    crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt: toArrayBuffer(salt), iterations, hash: 'SHA-256' },
      key,
      256,
    ))
  return bytesToBase64(new Uint8Array(bits))
}

/** Băm mật khẩu: `pbkdf2_sha256$<iterations>$<salt_b64>$<hash_b64>`. */
export async function hashPassword(password: string, iterations = DEFAULT_PBKDF2_ITERATIONS): Promise<string> {
  const salt = randomBytes(16)
  const hash = await pbkdf2(password, salt, iterations)
  return `${PASSWORD_ALGORITHM}$${iterations}$${bytesToBase64(salt)}$${hash}`
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$')
  if (parts.length !== 4 || parts[0] !== PASSWORD_ALGORITHM) return false
  const iterations = Number(parts[1])
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > MAX_PBKDF2_ITERATIONS) return false
  const actual = await pbkdf2(password, base64ToBytes(parts[2]), iterations)
  return timingSafeEqual(actual, parts[3])
}

/**
 * Chạy PBKDF2 trên một mật khẩu không tồn tại để thời gian phản hồi của
 * "email chưa đăng ký" không khác "sai mật khẩu".
 */
export async function equalizePasswordTiming(password: string, iterations: number): Promise<void> {
  await pbkdf2(password, randomBytes(16), Math.min(Math.max(iterations, 1), MAX_PBKDF2_ITERATIONS))
}

/** Token phiên: 32 byte ngẫu nhiên, base64url (đủ cho cookie HttpOnly). */
export function generateToken(bytes = 32): string {
  return bytesToBase64(randomBytes(bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** Khoá bí mật quản trị: 160 bit ngẫu nhiên, 8 nhóm 4 ký tự Crockford base32. */
export function generateAdminSecretKey(): string {
  const body = base32Encode(randomBytes(20)).padEnd(32, 'X').slice(0, 32)
  const groups = body.match(/.{4}/g) ?? []
  return `ADM-${groups.join('-')}`
}

/** Mã khôi phục dùng một lần cho tài khoản User: 160 bit. */
export function generateRecoveryCode(): string {
  const body = base32Encode(randomBytes(20)).padEnd(32, 'X').slice(0, 32)
  const groups = body.match(/.{4}/g) ?? []
  return `DSQL-${groups.join('-')}`
}

/** Chuẩn hoá Secret Key do người dùng nhập (bỏ khoảng trắng, viết hoa). */
export function normalizeAdminSecretKey(value: string): string {
  return value.trim().toUpperCase().replace(/\s+/g, '')
}

export function isValidAdminSecretKeyFormat(value: string): boolean {
  const normalized = normalizeAdminSecretKey(value)
  return /^ADM(-[0-9A-HJKMNP-TV-Z]{4}){8}$/.test(normalized)
}
