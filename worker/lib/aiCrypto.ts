import type { Env } from '../types.ts'
import { base64ToBytes, bytesToBase64, randomBytes, sha256Hex } from './crypto.ts'

/**
 * Bảo vệ API key của nhà cung cấp AI:
 *  - DB chỉ giữ ciphertext AES-256-GCM + nonce; khoá giải mã nằm trong Worker
 *    secret `AI_KEY_ENCRYPTION_KEY` (32 byte, dạng hex hoặc base64).
 *  - Không có khoá thì từ chối lưu key thay vì lưu bản rõ.
 *  - Frontend chỉ nhận `keyMasked` (sk-****abcd) và `fingerprint` 16 hex.
 *  - Khoá không bao giờ xuất hiện trong audit log / usage log (xem redactMetadata).
 */
const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** Khoá 32 byte: hex 64 ký tự hoặc base64 của đúng 32 byte. */
function parseEncryptionKey(env: Env): Uint8Array | null {
  const raw = env.AI_KEY_ENCRYPTION_KEY?.trim()
  if (!raw) return null
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    const bytes = new Uint8Array(32)
    for (let index = 0; index < 32; index += 1) bytes[index] = Number.parseInt(raw.slice(index * 2, index * 2 + 2), 16)
    return bytes
  }
  const decoded = base64ToBytes(raw.replace(/-/g, '+').replace(/_/g, '/'))
  return decoded.length === 32 ? decoded : null
}

export function aiEncryptionConfigured(env: Env): boolean {
  return parseEncryptionKey(env) !== null
}

async function importKey(env: Env): Promise<CryptoKey | null> {
  const bytes = parseEncryptionKey(env)
  if (!bytes) return null
  return crypto.subtle.importKey('raw', bytes as never, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

export type EncryptedSecret = { cipher: string; iv: string }

export async function encryptApiKey(env: Env, plaintext: string): Promise<EncryptedSecret> {
  const key = await importKey(env)
  if (!key) throw new Error('AI_KEY_ENCRYPTION_KEY is not configured')
  const iv = randomBytes(12)
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as never },
    key,
    encoder.encode(plaintext),
  )
  return { cipher: bytesToBase64(new Uint8Array(cipher)), iv: bytesToBase64(iv) }
}

export async function decryptApiKey(env: Env, secret: EncryptedSecret): Promise<string | null> {
  const key = await importKey(env)
  if (!key || !secret.cipher || !secret.iv) return null
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: base64ToBytes(secret.iv) as never },
      key,
      base64ToBytes(secret.cipher) as never,
    )
    return decoder.decode(plain)
  } catch {
    // Sai khoá / dữ liệu hỏng: coi như không có key, không ném lỗi ra ngoài.
    return null
  }
}

/** `sk-****abcd` — chỉ phần đầu nhận diện + 4 ký tự cuối, không bao giờ đủ để dùng. */
export function maskApiKey(plaintext: string): string {
  const value = plaintext.trim()
  if (value.length < 10) return '****'
  const dash = value.indexOf('-')
  const prefix = dash > 0 && dash <= 6 ? value.slice(0, dash + 1) : value.slice(0, 3)
  return `${prefix}****${value.slice(-4)}`
}

/** 16 hex đầu của SHA-256(key): nhận diện một key cụ thể mà không lộ nội dung. */
export async function apiKeyFingerprint(plaintext: string): Promise<string> {
  return (await sha256Hex(plaintext.trim())).slice(0, 16)
}
