import type { D1PreparedStatement, Env, RoleName, UserRow } from '../types.ts'
import { generateToken } from '../lib/crypto.ts'
import { nowSeconds } from '../lib/http.ts'
import { isRoleName, ROLE_ID } from '../lib/rbac.ts'

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 254
}

export async function findUserByEmail(env: Env, email: string): Promise<UserRow | null> {
  return env.DB.prepare('SELECT * FROM users WHERE email_normalized = ?').bind(normalizeEmail(email)).first<UserRow>()
}

export async function findUserById(env: Env, id: string): Promise<UserRow | null> {
  return env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<UserRow>()
}

export type CreateUserInput = {
  email: string
  displayName: string
  passwordHash: string
  recoveryCodeHash: string | null
  roles: RoleName[]
}

export async function createUser(env: Env, input: CreateUserInput): Promise<UserRow> {
  const now = nowSeconds()
  const id = `usr_${generateToken(12)}`
  const email = input.email.trim()
  const normalized = normalizeEmail(email)

  const statements = [
    env.DB.prepare(
      'INSERT INTO users (id, email, email_normalized, display_name, password_hash, recovery_code_hash, status, '
      + 'created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(id, email, normalized, input.displayName, input.passwordHash, input.recoveryCodeHash, 'active', now, now),
  ]
  for (const role of input.roles) {
    statements.push(
      env.DB.prepare('INSERT INTO user_roles (user_id, role_id, assigned_by, assigned_at) VALUES (?, ?, ?, ?)')
        .bind(id, ROLE_ID[role], null, now),
    )
  }
  await env.DB.batch(statements)

  return {
    id,
    email,
    email_normalized: normalized,
    display_name: input.displayName,
    password_hash: input.passwordHash,
    recovery_code_hash: input.recoveryCodeHash,
    status: 'active',
    created_at: now,
    updated_at: now,
    last_login_at: null,
  }
}

/** Tạo Super Admin đầu tiên cùng credential trong một giao dịch D1 nguyên tử. */
export async function createBootstrapAdmin(
  env: Env,
  input: {
    id: string
    email: string
    displayName: string
    passwordHash: string
    recoveryCodeHash: string
    credentialInsert: D1PreparedStatement
  },
): Promise<UserRow> {
  const now = nowSeconds()
  const email = input.email.trim()
  const normalized = normalizeEmail(email)

  await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO users (id, email, email_normalized, display_name, password_hash, recovery_code_hash, status, '
      + 'created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(input.id, email, normalized, input.displayName, input.passwordHash, input.recoveryCodeHash, 'active', now, now),
    env.DB.prepare('INSERT INTO user_roles (user_id, role_id, assigned_by, assigned_at) VALUES (?, ?, ?, ?)')
      .bind(input.id, ROLE_ID.SUPER_ADMIN, null, now),
    input.credentialInsert,
  ])

  return {
    id: input.id,
    email,
    email_normalized: normalized,
    display_name: input.displayName,
    password_hash: input.passwordHash,
    recovery_code_hash: input.recoveryCodeHash,
    status: 'active',
    created_at: now,
    updated_at: now,
    last_login_at: null,
  }
}

export async function getUserRoles(env: Env, userId: string): Promise<RoleName[]> {
  const rows = await env.DB.prepare(
    'SELECT r.name AS name FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?',
  ).bind(userId).all<{ name: string }>()
  const roles = rows.results.map((row) => row.name).filter(isRoleName)
  return roles.length ? roles : ['USER']
}

/** Ghi đè toàn bộ vai trò; luôn giữ tối thiểu vai trò USER. */
export async function setUserRoles(env: Env, userId: string, roles: RoleName[], actorId: string): Promise<void> {
  const now = nowSeconds()
  const unique = [...new Set(roles)]
  if (!unique.length) unique.push('USER')
  const statements = [env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(userId)]
  for (const role of unique) {
    statements.push(
      env.DB.prepare('INSERT INTO user_roles (user_id, role_id, assigned_by, assigned_at) VALUES (?, ?, ?, ?)')
        .bind(userId, ROLE_ID[role], actorId, now),
    )
  }
  statements.push(env.DB.prepare('UPDATE users SET updated_at = ? WHERE id = ?').bind(now, userId))
  await env.DB.batch(statements)
}

export async function touchLastLogin(env: Env, userId: string): Promise<void> {
  await env.DB.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').bind(nowSeconds(), userId).run()
}

export async function updatePasswordHash(env: Env, userId: string, hash: string): Promise<void> {
  await env.DB.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
    .bind(hash, nowSeconds(), userId).run()
}

export async function updateRecoveryCodeHash(env: Env, userId: string, hash: string): Promise<void> {
  await env.DB.prepare('UPDATE users SET recovery_code_hash = ?, updated_at = ? WHERE id = ?')
    .bind(hash, nowSeconds(), userId).run()
}

export async function setUserStatus(env: Env, userId: string, status: 'active' | 'suspended'): Promise<void> {
  await env.DB.prepare('UPDATE users SET status = ?, updated_at = ? WHERE id = ?')
    .bind(status, nowSeconds(), userId).run()
}

export type UserListRow = {
  id: string
  email: string
  display_name: string
  status: string
  created_at: number
  last_login_at: number | null
  roles: string
  project_count: number
}

export async function listUsers(env: Env, query: string, limit: number, offset: number): Promise<{ rows: UserListRow[]; total: number }> {
  const pattern = `%${query.replace(/[%_]/g, (match) => `\\${match}`)}%`
  const where = query ? "WHERE u.email_normalized LIKE ? ESCAPE '\\' OR u.display_name LIKE ? ESCAPE '\\'" : ''
  const params = query ? [pattern, pattern] : []

  const totalRow = await env.DB.prepare(`SELECT COUNT(*) AS total FROM users u ${where}`)
    .bind(...params).first<{ total: number }>()

  const rows = await env.DB.prepare(
    'SELECT u.id, u.email, u.display_name, u.status, u.created_at, u.last_login_at, '
    + "COALESCE((SELECT GROUP_CONCAT(r.name, ',') FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id), 'USER') AS roles, "
    + '(SELECT COUNT(*) FROM projects p WHERE p.owner_id = u.id) AS project_count '
    + `FROM users u ${where} ORDER BY u.created_at DESC LIMIT ? OFFSET ?`,
  ).bind(...params, limit, offset).all<UserListRow>()

  return { rows: rows.results, total: Number(totalRow?.total ?? 0) }
}

export async function countAdmins(env: Env): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(DISTINCT ur.user_id) AS total FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE r.name IN ('ADMIN', 'SUPER_ADMIN')",
  ).first<{ total: number }>()
  return Number(row?.total ?? 0)
}

export type AdminListRow = {
  id: string
  email: string
  display_name: string
  status: string
  created_at: number
  last_login_at: number | null
  roles: string
  active_sessions: number
}

/** Danh sách tài khoản có quyền quản trị (kèm vai trò và số phiên đang mở). */
export async function listAdmins(env: Env): Promise<AdminListRow[]> {
  const rows = await env.DB.prepare(
    "SELECT u.id, u.email, u.display_name, u.status, u.created_at, u.last_login_at, GROUP_CONCAT(r.name, ',') AS roles, "
    + '(SELECT COUNT(*) FROM admin_sessions s WHERE s.user_id = u.id AND s.revoked_at IS NULL AND s.idle_expires_at > ?) AS active_sessions '
    + 'FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id '
    + "WHERE r.name IN ('ADMIN', 'SUPER_ADMIN') GROUP BY u.id ORDER BY u.created_at ASC",
  ).bind(nowSeconds()).all<AdminListRow>()
  return rows.results
}
