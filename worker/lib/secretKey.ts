import type { AdminCredentialRow, D1PreparedStatement, Env } from '../types.ts'
import {
  generateAdminSecretKey,
  generateToken,
  hmacSha256Hex,
  isValidAdminSecretKeyFormat,
  normalizeAdminSecretKey,
  sha256Hex,
  timingSafeEqual,
} from './crypto.ts'
import { nowSeconds } from './http.ts'

/**
 * Admin Secret Key không bao giờ được lưu ở dạng bản rõ:
 *  - DB chỉ giữ HMAC-SHA-256(pepper, key) → kể cả lộ D1 cũng không khôi phục được khoá.
 *  - Pepper nằm trong Cloudflare Worker Secrets (`ADMIN_KEY_PEPPER`).
 *  - `key_fingerprint` là 12 ký tự đầu của SHA-256(key), chỉ để người vận hành
 *    nhận diện khoá nào đang hiệu lực — không thể suy ngược khoá.
 */

export function getPepper(env: Env): string | null {
  const pepper = env.ADMIN_KEY_PEPPER
  return pepper && pepper.length >= 16 ? pepper : null
}

export async function keyFingerprint(secret: string): Promise<string> {
  return (await sha256Hex(normalizeAdminSecretKey(secret))).slice(0, 12)
}

export async function hashSecretKey(env: Env, secret: string): Promise<string | null> {
  const pepper = getPepper(env)
  if (!pepper) return null
  return hmacSha256Hex(pepper, normalizeAdminSecretKey(secret))
}

export async function getActiveCredential(env: Env): Promise<AdminCredentialRow | null> {
  return env.DB.prepare('SELECT * FROM admin_credentials WHERE is_active = 1').first<AdminCredentialRow>()
}

export type SecretVerification = { ok: boolean; credentialId: string | null; reason?: 'no_active_key' | 'mismatch' | 'no_pepper' }

/** So khớp khoá nhập vào với khoá đang hiệu lực (so sánh hằng thời gian). */
export async function verifySecretKey(env: Env, provided: string): Promise<SecretVerification> {
  if (!getPepper(env)) return { ok: false, credentialId: null, reason: 'no_pepper' }
  const credential = await getActiveCredential(env)
  if (!credential) return { ok: false, credentialId: null, reason: 'no_active_key' }

  const normalized = normalizeAdminSecretKey(provided)
  if (!normalized) return { ok: false, credentialId: credential.id, reason: 'mismatch' }

  const candidate = await hashSecretKey(env, normalized)
  if (!candidate) return { ok: false, credentialId: credential.id, reason: 'no_pepper' }
  return timingSafeEqual(candidate, credential.key_hash)
    ? { ok: true, credentialId: credential.id }
    : { ok: false, credentialId: credential.id, reason: 'mismatch' }
}

export type CredentialInput = { secret: string; label: string; createdBy: string | null }

export type PreparedCredential = {
  credential: AdminCredentialRow
  insert: D1PreparedStatement
}

/** Chuẩn bị credential để có thể lưu cùng các dữ liệu liên quan trong một D1 batch. */
export async function prepareCredential(env: Env, input: CredentialInput): Promise<PreparedCredential> {
  const hash = await hashSecretKey(env, input.secret)
  if (!hash) throw new Error('ADMIN_KEY_PEPPER is not configured')
  const now = nowSeconds()
  const id = `cred_${generateToken(12)}`
  const fingerprint = await keyFingerprint(input.secret)
  const credential: AdminCredentialRow = {
    id,
    label: input.label,
    key_hash: hash,
    key_fingerprint: fingerprint,
    pepper_version: 1,
    is_active: 1,
    created_at: now,
    created_by: input.createdBy,
    revoked_at: null,
    revoked_by: null,
    revoke_reason: null,
  }
  const insert = env.DB.prepare(
    'INSERT INTO admin_credentials (id, label, key_hash, key_fingerprint, pepper_version, is_active, created_at, created_by) '
    + 'VALUES (?, ?, ?, ?, 1, 1, ?, ?)',
  ).bind(id, input.label, hash, fingerprint, now, input.createdBy)

  return { credential, insert }
}

/** Ghi khoá mới thành khoá duy nhất đang hiệu lực (khoá cũ bị thu hồi). */
export async function storeCredential(
  env: Env,
  input: CredentialInput,
  revokeReason = 'rotated',
): Promise<AdminCredentialRow> {
  const prepared = await prepareCredential(env, input)
  const now = nowSeconds()

  await env.DB.batch([
    env.DB.prepare(
      'UPDATE admin_credentials SET is_active = 0, revoked_at = ?, revoked_by = ?, revoke_reason = ? WHERE is_active = 1',
    ).bind(now, input.createdBy, revokeReason),
    prepared.insert,
  ])

  return prepared.credential
}

export type RotationResult = { credential: AdminCredentialRow; revealedOnce: string | null }

/**
 * Xoay vòng khoá. `providedSecret` rỗng ⇒ Worker tự sinh bằng CSPRNG và trả về
 * đúng một lần cho người gọi (không lưu, không log). Khoá cũ bị thu hồi ngay.
 */
export async function rotateSecretKey(
  env: Env,
  options: { label: string; actorId: string; providedSecret?: string },
): Promise<RotationResult> {
  const provided = options.providedSecret?.trim()
  if (provided && !isValidAdminSecretKeyFormat(provided)) throw new Error('invalid_secret_key_format')
  const secret = provided ? normalizeAdminSecretKey(provided) : generateAdminSecretKey()
  const credential = await storeCredential(
    env,
    { secret, label: options.label, createdBy: options.actorId },
    'rotated',
  )
  return { credential, revealedOnce: provided ? null : secret }
}

/** Thu hồi khoá đang hiệu lực (không có khoá mới ⇒ không thể đăng nhập Admin). */
export async function revokeActiveSecretKey(env: Env, actorId: string, reason = 'revoked'): Promise<number> {
  const result = await env.DB.prepare(
    'UPDATE admin_credentials SET is_active = 0, revoked_at = ?, revoked_by = ?, revoke_reason = ? WHERE is_active = 1',
  ).bind(nowSeconds(), actorId, reason).run()
  return Number(result.meta.changes ?? 0)
}

export type CredentialMetadata = {
  id: string
  label: string
  fingerprint: string
  createdAt: number
  createdBy: string | null
  revokedAt: number | null
  revokeReason: string | null
  active: boolean
}

/** Thông tin khoá để hiển thị — tuyệt đối không có `key_hash`. */
export function credentialMetadata(row: AdminCredentialRow): CredentialMetadata {
  return {
    id: row.id,
    label: row.label,
    fingerprint: row.key_fingerprint,
    createdAt: row.created_at,
    createdBy: row.created_by,
    revokedAt: row.revoked_at,
    revokeReason: row.revoke_reason,
    active: row.is_active === 1,
  }
}

export async function credentialHistory(env: Env, limit = 10): Promise<AdminCredentialRow[]> {
  const rows = await env.DB.prepare('SELECT * FROM admin_credentials ORDER BY created_at DESC LIMIT ?')
    .bind(limit).all<AdminCredentialRow>()
  return rows.results
}
