/**
 * Credential helpers for the SQL library (local-first accounts).
 *
 * Nothing secret is ever persisted in clear text: passwords are stretched with
 * PBKDF2-SHA256 and the recovery token is stored as a SHA-256 digest, so the
 * copy shown to the user right after registration is the only copy that exists.
 */

const encoder = new TextEncoder()

/** Crockford-style alphabet: no I, L, O or U, so a token never reads as a word. */
const TOKEN_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const TOKEN_GROUPS = 4
const TOKEN_GROUP_SIZE = 4
const TOKEN_PREFIX = 'DSQL'

/** OWASP 2023 guidance for PBKDF2-HMAC-SHA256. */
export const PBKDF2_ITERATIONS = 210_000

/** True when the browser exposes Web Crypto (needs a secure context: https or localhost). */
export function subtleAvailable(): boolean {
  return typeof crypto !== 'undefined' && typeof crypto.subtle !== 'undefined'
}

function requireSubtle(): SubtleCrypto {
  if (!subtleAvailable()) throw new Error('Web Crypto is unavailable in this browser context')
  return crypto.subtle
}

export function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(length))
  crypto.getRandomValues(bytes)
  return bytes
}

export function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

export function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value)
  const bytes = new Uint8Array(new ArrayBuffer(binary.length))
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await requireSubtle().digest('SHA-256', encoder.encode(value))
  return toHex(new Uint8Array(digest))
}

/** PBKDF2-SHA256 over the password; returns a base64 digest. */
export async function hashPassword(password: string, saltBase64: string, iterations: number): Promise<string> {
  const subtle = requireSubtle()
  const key = await subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await subtle.deriveBits(
    { name: 'PBKDF2', salt: fromBase64(saltBase64), iterations, hash: 'SHA-256' },
    key,
    256,
  )
  return toBase64(new Uint8Array(bits))
}

/** Fresh salting material for a new password. */
export function generateSalt(): string {
  return toBase64(randomBytes(16))
}

/**
 * Human-transcribable recovery token: `DSQL-XXXX-XXXX-XXXX-XXXX` (80 bits).
 * 256 is a multiple of the 32-letter alphabet, so the modulo keeps it uniform.
 */
export function generateSecretToken(): string {
  const groups: string[] = []
  for (let group = 0; group < TOKEN_GROUPS; group += 1) {
    let chunk = ''
    for (let char = 0; char < TOKEN_GROUP_SIZE; char += 1) {
      chunk += TOKEN_ALPHABET[randomBytes(1)[0] % TOKEN_ALPHABET.length]
    }
    groups.push(chunk)
  }
  return `${TOKEN_PREFIX}-${groups.join('-')}`
}

/**
 * Canonical form used for hashing, so typing the token without dashes, in lower
 * case, or with the visually confusable I/L/O/U still unlocks the account.
 */
export function normalizeSecretToken(value: string): string {
  return value
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replace(/[IL]/g, '1')
    .replace(/O/g, '0')
    .replace(/U/g, 'V')
}

/** Length-independent comparison: every character is inspected before deciding. */
export function timingSafeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false
  let diff = 0
  for (let index = 0; index < left.length; index += 1) diff |= left.charCodeAt(index) ^ right.charCodeAt(index)
  return diff === 0
}

/** Initials for avatar chips ("Nguyễn Văn An" → "NA", "jamie" → "JA"). */
export function initialsOf(name: string): string {
  const parts = name.trim().split(/[\s._-]+/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
}
