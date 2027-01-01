import type { Env } from '../types.ts'
import { nowSeconds } from '../lib/http.ts'

/**
 * Kho dữ liệu cho đăng nhập liên kết (OAuth).
 *
 * `oauth_states` chỉ lưu BẢN BĂM của state (một lần dùng, hết hạn 10 phút) —
 * kẻ đọc được DB cũng không thể tái tạo URL callback hợp lệ.
 */

export type OAuthIdentityRow = {
  id: string
  user_id: string
  provider: string
  provider_account_id: string
  email: string | null
  display_name: string | null
  linked_at: number
  last_login_at: number | null
}

export type OAuthStateRow = {
  state_hash: string
  provider: string
  code_verifier: string | null
  redirect_to: string | null
  link_user_id: string | null
  created_at: number
  expires_at: number
  consumed_at: number | null
}

export async function createOAuthState(
  env: Env,
  input: {
    stateHash: string
    provider: string
    codeVerifier: string | null
    redirectTo: string | null
    linkUserId: string | null
    expiresAt: number
  },
): Promise<void> {
  await env.DB.prepare(
    'INSERT INTO oauth_states (state_hash, provider, code_verifier, redirect_to, link_user_id, created_at, expires_at, consumed_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, NULL)',
  ).bind(
    input.stateHash,
    input.provider,
    input.codeVerifier,
    input.redirectTo,
    input.linkUserId,
    nowSeconds(),
    input.expiresAt,
  ).run()
}

/**
 * Lấy và đánh dấu đã dùng một state. Trả về null nếu không tồn tại, đã dùng,
 * sai provider hoặc đã hết hạn.
 */
export async function consumeOAuthState(env: Env, stateHash: string, provider: string): Promise<OAuthStateRow | null> {
  const row = await env.DB.prepare('SELECT * FROM oauth_states WHERE state_hash = ?').bind(stateHash).first<OAuthStateRow>()
  const now = nowSeconds()
  if (!row || row.consumed_at !== null || row.provider !== provider || row.expires_at <= now) return null
  const result = await env.DB.prepare(
    'UPDATE oauth_states SET consumed_at = ? WHERE state_hash = ? AND consumed_at IS NULL',
  ).bind(now, stateHash).run()
  if (Number(result.meta.changes ?? 0) !== 1) return null
  return row
}

export async function pruneOAuthStates(env: Env): Promise<void> {
  await env.DB.prepare('DELETE FROM oauth_states WHERE expires_at < ?').bind(nowSeconds() - 3600).run()
}

export async function findOAuthIdentity(env: Env, provider: string, accountId: string): Promise<OAuthIdentityRow | null> {
  return env.DB.prepare('SELECT * FROM oauth_identities WHERE provider = ? AND provider_account_id = ?')
    .bind(provider, accountId).first<OAuthIdentityRow>()
}

export async function findOAuthIdentityForUser(env: Env, userId: string, provider: string): Promise<OAuthIdentityRow | null> {
  return env.DB.prepare('SELECT * FROM oauth_identities WHERE user_id = ? AND provider = ?')
    .bind(userId, provider).first<OAuthIdentityRow>()
}

export async function linkOAuthIdentity(
  env: Env,
  input: { id: string; userId: string; provider: string; accountId: string; email: string | null; displayName: string | null },
): Promise<void> {
  const now = nowSeconds()
  await env.DB.prepare(
    'INSERT INTO oauth_identities (id, user_id, provider, provider_account_id, email, display_name, linked_at, last_login_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?) '
    + 'ON CONFLICT (provider, provider_account_id) DO UPDATE SET email = excluded.email, display_name = excluded.display_name',
  ).bind(input.id, input.userId, input.provider, input.accountId, input.email, input.displayName, now, now).run()
}

export async function touchOAuthIdentityLogin(env: Env, id: string): Promise<void> {
  await env.DB.prepare('UPDATE oauth_identities SET last_login_at = ? WHERE id = ?').bind(nowSeconds(), id).run()
}

export async function unlinkOAuthIdentity(env: Env, userId: string, provider: string): Promise<boolean> {
  const result = await env.DB.prepare('DELETE FROM oauth_identities WHERE user_id = ? AND provider = ?')
    .bind(userId, provider).run()
  return Number(result.meta.changes ?? 0) > 0
}

export async function listOAuthIdentitiesForUser(
  env: Env,
  userId: string,
): Promise<Array<{ provider: string; email: string | null; displayName: string | null; linkedAt: number; lastLoginAt: number | null }>> {
  const rows = await env.DB.prepare(
    'SELECT provider, email, display_name, linked_at, last_login_at FROM oauth_identities WHERE user_id = ? ORDER BY linked_at ASC',
  ).bind(userId).all<OAuthIdentityRow>()
  return rows.results.map((row) => ({
    provider: row.provider,
    email: row.email,
    displayName: row.display_name,
    linkedAt: row.linked_at,
    lastLoginAt: row.last_login_at,
  }))
}
