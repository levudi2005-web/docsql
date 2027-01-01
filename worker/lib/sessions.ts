import type { Env, RoleName } from '../types.ts'
import { generateToken, sha256Hex, timingSafeEqual } from './crypto.ts'
import { nowSeconds, parseCookies, serializeCookie } from './http.ts'
import { permissionsFor, primaryRole, type Permission } from './rbac.ts'
import { getUserRoles } from '../repo/users.ts'
import { loadSecuritySettings, type SecuritySettings } from './settings.ts'

/**
 * Cookie của User và Admin là hai họ tên khác nhau, khác Path, khác SameSite:
 * không có bất kỳ cookie nào dùng chung giữa hai luồng xác thực.
 */
export const USER_SESSION_COOKIE = 'docsql_user_session'
export const USER_CSRF_COOKIE = 'docsql_user_csrf'
export const ADMIN_SESSION_COOKIE = 'docsql_admin_session'
export const ADMIN_CSRF_COOKIE = 'docsql_admin_csrf'

/** Cookie phiên chỉ gửi tới API; cookie CSRF phải đọc được bằng JS nên Path là `/`. */
const SESSION_COOKIE_PATH = '/api'
const CSRF_COOKIE_PATH = '/'

export type UserSession = {
  sessionId: string
  userId: string
  email: string
  displayName: string
  roles: RoleName[]
  role: RoleName
  permissions: Permission[]
  csrfHash: string
  createdAt: number
  lastSeenAt: number
  expiresAt: number
}

export type AdminSession = UserSession & {
  credentialId: string | null
  idleExpiresAt: number
  secretVerifiedAt: number | null
}

type UserSessionRow = {
  id: string
  user_id: string
  created_at: number
  expires_at: number
  last_seen_at: number
  revoked_at: number | null
  csrf_hash: string
  email: string
  display_name: string
  status: string
}

type AdminSessionRow = UserSessionRow & {
  credential_id: string | null
  idle_expires_at: number
  secret_verified_at: number | null
}

export function clearCookies(kind: 'user' | 'admin', secure: boolean): string[] {
  const sessionName = kind === 'user' ? USER_SESSION_COOKIE : ADMIN_SESSION_COOKIE
  const csrfName = kind === 'user' ? USER_CSRF_COOKIE : ADMIN_CSRF_COOKIE
  const sameSite = kind === 'user' ? 'Lax' : 'Strict'
  return [
    serializeCookie(sessionName, '', { maxAge: 0, path: SESSION_COOKIE_PATH, httpOnly: true, secure, sameSite }),
    serializeCookie(csrfName, '', { maxAge: 0, path: CSRF_COOKIE_PATH, httpOnly: false, secure, sameSite }),
  ]
}

export function sessionCookies(
  kind: 'user' | 'admin',
  token: string,
  csrfToken: string,
  maxAge: number,
  secure: boolean,
): string[] {
  const sessionName = kind === 'user' ? USER_SESSION_COOKIE : ADMIN_SESSION_COOKIE
  const csrfName = kind === 'user' ? USER_CSRF_COOKIE : ADMIN_CSRF_COOKIE
  const sameSite = kind === 'user' ? 'Lax' : 'Strict'
  return [
    serializeCookie(sessionName, token, { maxAge, path: SESSION_COOKIE_PATH, httpOnly: true, secure, sameSite }),
    serializeCookie(csrfName, csrfToken, { maxAge, path: CSRF_COOKIE_PATH, httpOnly: false, secure, sameSite }),
  ]
}

/** Đối chiếu header X-CSRF-Token với bản băm lưu trong phiên (so sánh hằng thời gian). */
export async function csrfMatches(request: Request, csrfHash: string): Promise<boolean> {
  const provided = request.headers.get('x-csrf-token') ?? ''
  if (!provided) return false
  return timingSafeEqual(await sha256Hex(provided), csrfHash)
}

// ------------------------------------------------------------ User session ---
export type IssuedSession = { token: string; csrfToken: string; expiresAt: number; maxAge: number; sessionId: string }

export async function createUserSession(
  env: Env,
  userId: string,
  request: Request,
  ip: string,
  settings?: SecuritySettings,
): Promise<IssuedSession> {
  const activeSettings = settings ?? await loadSecuritySettings(env)
  const now = nowSeconds()
  const lifetime = Math.min(activeSettings.userSessionIdleSeconds, activeSettings.userSessionMaxSeconds)
  const expiresAt = now + lifetime
  const sessionId = `us_${generateToken(12)}`
  const token = generateToken(32)
  const csrfToken = generateToken(24)

  await env.DB.prepare(
    'INSERT INTO user_sessions (id, user_id, token_hash, csrf_hash, ip, user_agent, created_at, last_seen_at, expires_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(
    sessionId,
    userId,
    await sha256Hex(token),
    await sha256Hex(csrfToken),
    ip,
    request.headers.get('user-agent')?.slice(0, 200) ?? null,
    now,
    now,
    expiresAt,
  ).run()

  return { token, csrfToken, expiresAt, maxAge: lifetime, sessionId }
}

export async function readUserSession(
  env: Env,
  request: Request,
  settings?: SecuritySettings,
): Promise<UserSession | null> {
  const token = parseCookies(request.headers.get('cookie'))[USER_SESSION_COOKIE]
  if (!token) return null
  const activeSettings = settings ?? await loadSecuritySettings(env)
  const now = nowSeconds()

  const row = await env.DB.prepare(
    'SELECT s.id, s.user_id, s.created_at, s.expires_at, s.last_seen_at, s.revoked_at, s.csrf_hash, '
    + 'u.email, u.display_name, u.status FROM user_sessions s JOIN users u ON u.id = s.user_id '
    + 'WHERE s.token_hash = ?',
  ).bind(await sha256Hex(token)).first<UserSessionRow>()

  if (!row || row.revoked_at !== null || row.status !== 'active') return null
  if (row.expires_at <= now) return null
  if (row.last_seen_at + activeSettings.userSessionIdleSeconds <= now) return null

  const roles = await getUserRoles(env, row.user_id)
  const hardCap = row.created_at + activeSettings.userSessionMaxSeconds
  const expiresAt = Math.min(now + activeSettings.userSessionIdleSeconds, hardCap)

  await env.DB.prepare('UPDATE user_sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?')
    .bind(now, expiresAt, row.id).run()

  return {
    sessionId: row.id,
    userId: row.user_id,
    email: row.email,
    displayName: row.display_name,
    roles,
    role: primaryRole(roles),
    permissions: permissionsFor(roles),
    csrfHash: row.csrf_hash,
    createdAt: row.created_at,
    lastSeenAt: now,
    expiresAt,
  }
}

export async function revokeUserSession(env: Env, sessionId: string, reason: string): Promise<void> {
  await env.DB.prepare('UPDATE user_sessions SET revoked_at = ?, revoked_reason = ? WHERE id = ? AND revoked_at IS NULL')
    .bind(nowSeconds(), reason, sessionId).run()
}

export async function revokeAllUserSessions(env: Env, userId: string, reason: string, exceptSessionId?: string): Promise<number> {
  const result = await env.DB.prepare(
    'UPDATE user_sessions SET revoked_at = ?, revoked_reason = ? WHERE user_id = ? AND revoked_at IS NULL AND id != ?',
  ).bind(nowSeconds(), reason, userId, exceptSessionId ?? '').run()
  return Number(result.meta.changes ?? 0)
}

// ----------------------------------------------------------- Admin session ---
export async function createAdminSession(
  env: Env,
  userId: string,
  credentialId: string | null,
  request: Request,
  ip: string,
  settings?: SecuritySettings,
): Promise<IssuedSession> {
  const activeSettings = settings ?? await loadSecuritySettings(env)
  const now = nowSeconds()
  const idleExpiresAt = now + activeSettings.adminIdleTimeoutSeconds
  const expiresAt = Math.min(idleExpiresAt, now + activeSettings.adminSessionMaxSeconds)
  const sessionId = `as_${generateToken(12)}`
  const token = generateToken(32)
  const csrfToken = generateToken(24)

  await env.DB.prepare(
    'INSERT INTO admin_sessions (id, user_id, token_hash, csrf_hash, credential_id, ip, user_agent, created_at, '
    + 'last_seen_at, expires_at, idle_expires_at, secret_verified_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)',
  ).bind(
    sessionId,
    userId,
    await sha256Hex(token),
    await sha256Hex(csrfToken),
    credentialId,
    ip,
    request.headers.get('user-agent')?.slice(0, 200) ?? null,
    now,
    now,
    expiresAt,
    idleExpiresAt,
  ).run()

  return { token, csrfToken, expiresAt, maxAge: expiresAt - now, sessionId }
}

export async function readAdminSession(
  env: Env,
  request: Request,
  settings?: SecuritySettings,
): Promise<AdminSession | null> {
  const token = parseCookies(request.headers.get('cookie'))[ADMIN_SESSION_COOKIE]
  if (!token) return null
  const activeSettings = settings ?? await loadSecuritySettings(env)
  const now = nowSeconds()

  const row = await env.DB.prepare(
    'SELECT s.id, s.user_id, s.created_at, s.expires_at, s.last_seen_at, s.revoked_at, s.csrf_hash, '
    + 's.credential_id, s.idle_expires_at, s.secret_verified_at, u.email, u.display_name, u.status '
    + 'FROM admin_sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?',
  ).bind(await sha256Hex(token)).first<AdminSessionRow>()

  if (!row || row.revoked_at !== null || row.status !== 'active') return null
  if (row.expires_at <= now || row.idle_expires_at <= now) return null

  // Vai trò được đọc lại từ DB ở mọi yêu cầu: hạ quyền có hiệu lực ngay lập tức.
  const roles = await getUserRoles(env, row.user_id)
  if (!roles.includes('ADMIN') && !roles.includes('SUPER_ADMIN')) return null

  const idleExpiresAt = Math.min(now + activeSettings.adminIdleTimeoutSeconds, row.expires_at)
  await env.DB.prepare('UPDATE admin_sessions SET last_seen_at = ?, idle_expires_at = ? WHERE id = ?')
    .bind(now, idleExpiresAt, row.id).run()

  return {
    sessionId: row.id,
    userId: row.user_id,
    email: row.email,
    displayName: row.display_name,
    roles,
    role: primaryRole(roles),
    permissions: permissionsFor(roles),
    csrfHash: row.csrf_hash,
    createdAt: row.created_at,
    lastSeenAt: now,
    expiresAt: row.expires_at,
    credentialId: row.credential_id,
    idleExpiresAt,
    secretVerifiedAt: row.secret_verified_at,
  }
}

export async function touchAdminStepUp(env: Env, sessionId: string): Promise<number> {
  const now = nowSeconds()
  await env.DB.prepare('UPDATE admin_sessions SET secret_verified_at = ? WHERE id = ?').bind(now, sessionId).run()
  return now
}

/** Thu hồi mọi Admin Session và xoá dấu xác thực lại Secret Key. */
export async function clearAdminStepUp(env: Env, reason: string, revokedBy: string | null): Promise<void> {
  await env.DB.prepare(
    'UPDATE admin_sessions SET secret_verified_at = NULL, revoked_at = ?, revoked_reason = ?, revoked_by = ? '
    + 'WHERE revoked_at IS NULL',
  ).bind(nowSeconds(), reason, revokedBy).run()
}

/** Thu hồi mọi Admin Session trừ phiên đang dùng (dùng sau khi xoay vòng khoá). */
export async function revokeAllAdminSessionsExcept(
  env: Env,
  exceptSessionId: string,
  reason: string,
  revokedBy: string | null,
): Promise<number> {
  const result = await env.DB.prepare(
    'UPDATE admin_sessions SET revoked_at = ?, revoked_reason = ?, revoked_by = ? WHERE revoked_at IS NULL AND id != ?',
  ).bind(nowSeconds(), reason, revokedBy, exceptSessionId).run()
  return Number(result.meta.changes ?? 0)
}

/** Bắt mọi phiên khác xác thực lại Secret Key, giữ nguyên phiên hiện tại. */
export async function clearStepUpsExcept(env: Env, exceptSessionId: string): Promise<void> {
  await env.DB.prepare('UPDATE admin_sessions SET secret_verified_at = NULL WHERE id != ? AND revoked_at IS NULL')
    .bind(exceptSessionId).run()
}

/** Thu hồi toàn bộ Admin Session (tuỳ chọn giữ lại phiên hiện tại). */
export async function revokeAllAdminSessions(
  env: Env,
  reason: string,
  revokedBy: string | null,
  exceptSessionId?: string,
): Promise<number> {
  const result = await env.DB.prepare(
    'UPDATE admin_sessions SET revoked_at = ?, revoked_reason = ?, revoked_by = ? WHERE revoked_at IS NULL AND id != ?',
  ).bind(nowSeconds(), reason, revokedBy, exceptSessionId ?? '').run()
  return Number(result.meta.changes ?? 0)
}

export async function revokeAdminSession(env: Env, sessionId: string, reason: string, revokedBy: string | null): Promise<void> {
  await env.DB.prepare(
    'UPDATE admin_sessions SET revoked_at = ?, revoked_reason = ?, revoked_by = ? WHERE id = ? AND revoked_at IS NULL',
  ).bind(nowSeconds(), reason, revokedBy, sessionId).run()
}

/** Thu hồi toàn bộ phiên quản trị của một tài khoản (dùng khi bị hạ quyền / khoá). */
export async function revokeAdminSessionsForUser(
  env: Env,
  userId: string,
  reason: string,
  revokedBy: string | null,
): Promise<number> {
  const result = await env.DB.prepare(
    'UPDATE admin_sessions SET revoked_at = ?, revoked_reason = ?, revoked_by = ? WHERE user_id = ? AND revoked_at IS NULL',
  ).bind(nowSeconds(), reason, revokedBy, userId).run()
  return Number(result.meta.changes ?? 0)
}

export type AdminSessionListRow = {
  id: string
  user_id: string
  email: string
  display_name: string
  ip: string | null
  user_agent: string | null
  created_at: number
  last_seen_at: number
  expires_at: number
  idle_expires_at: number
  secret_verified_at: number | null
  revoked_at: number | null
  revoked_reason: string | null
}

export async function listAdminSessions(env: Env, limit = 100): Promise<AdminSessionListRow[]> {
  const rows = await env.DB.prepare(
    'SELECT s.id, s.user_id, u.email, u.display_name, s.ip, s.user_agent, s.created_at, s.last_seen_at, '
    + 's.expires_at, s.idle_expires_at, s.secret_verified_at, s.revoked_at, s.revoked_reason '
    + 'FROM admin_sessions s JOIN users u ON u.id = s.user_id ORDER BY s.last_seen_at DESC LIMIT ?',
  ).bind(limit).all<AdminSessionListRow>()
  return rows.results
}
