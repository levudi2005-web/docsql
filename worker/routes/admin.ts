import type { RouteContext, RoleName } from '../types.ts'
import { auditEvent } from '../lib/audit.ts'
import { clampInt, errorResponse, jsonResponse, nowSeconds, readJson, stringField, textResponse, toCsv } from '../lib/http.ts'
import { guardAdmin } from '../lib/guards.ts'
import { canAssignRoles, canManageUser, isRoleName } from '../lib/rbac.ts'
import {
  credentialHistory,
  credentialMetadata,
  getActiveCredential,
  revokeActiveSecretKey,
  rotateSecretKey,
} from '../lib/secretKey.ts'
import { EDITABLE_SETTING_KEYS, loadSecuritySettings, updateSecuritySettings } from '../lib/settings.ts'
import {
  clearAdminStepUp,
  clearStepUpsExcept,
  listAdminSessions,
  revokeAdminSession,
  revokeAdminSessionsForUser,
  revokeAllAdminSessions,
  revokeAllAdminSessionsExcept,
  revokeAllUserSessions,
} from '../lib/sessions.ts'
import { countProjects, deleteProject, findProject, listAllProjects, listProjectsByOwner, setProjectLock } from '../repo/projects.ts'
import { libraryStorageStats } from '../repo/files.ts'
import { countAdmins, findUserById, getUserRoles, listAdmins, listUsers, setUserRoles, setUserStatus } from '../repo/users.ts'
import { usageForUser } from '../repo/ai.ts'
import { loadAiSettings } from '../lib/aiSettings.ts'
import { findSqlWorkspaceByProject } from '../repo/sqlWorkspaces.ts'
import { deleteWorkspaceStorage } from './sql.ts'

/** Mốc thời gian khởi động isolate — dùng cho "thời gian hoạt động" ở trang Hệ thống. */
const BOOT_AT = nowSeconds()

function splitRoles(value: string | null | undefined): RoleName[] {
  return (value ?? '').split(',').map((item) => item.trim()).filter(isRoleName)
}

/** GET /api/admin/overview — số liệu tổng quan cho Admin Dashboard. */
export async function handleOverview(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'admin.access' })
  if (!guarded.ok) return guarded.response

  const now = nowSeconds()
  const usersTotal = await ctx.env.DB.prepare('SELECT COUNT(*) AS total FROM users').first<{ total: number }>()
  const adminsTotal = await countAdmins(ctx.env)
  const projects = await countProjects(ctx.env)
  const sessions = await ctx.env.DB.prepare(
    'SELECT '
    + '(SELECT COUNT(*) FROM user_sessions WHERE revoked_at IS NULL AND expires_at > ?) AS user_sessions, '
    + '(SELECT COUNT(*) FROM admin_sessions WHERE revoked_at IS NULL AND idle_expires_at > ?) AS admin_sessions, '
    + '(SELECT COUNT(*) FROM admin_sessions WHERE revoked_at IS NULL AND idle_expires_at > ? AND secret_verified_at IS NOT NULL) AS step_up_sessions',
  ).bind(now, now, now).first<{ user_sessions: number; admin_sessions: number; step_up_sessions: number }>()
  const failed = await ctx.env.DB.prepare('SELECT COUNT(*) AS total FROM admin_login_attempts WHERE success = 0 AND created_at > ?')
    .bind(now - 86_400).first<{ total: number }>()

  const recent = await ctx.env.DB.prepare(
    'SELECT id, created_at, actor_type, actor_email, actor_role, category, action, severity, target_type, target_id, ip '
    + 'FROM audit_logs ORDER BY created_at DESC LIMIT 10',
  ).all()

  return jsonResponse({
    stats: {
      usersTotal: Number(usersTotal?.total ?? 0),
      adminsTotal,
      projectsTotal: projects.total,
      projectsBytes: projects.bytes,
      userSessions: Number(sessions?.user_sessions ?? 0),
      adminSessions: Number(sessions?.admin_sessions ?? 0),
      stepUpSessions: Number(sessions?.step_up_sessions ?? 0),
      failedAdminLogins24h: Number(failed?.total ?? 0),
    },
    recentAudit: recent.results,
    policy: {
      adminIdleTimeoutSeconds: guarded.settings.adminIdleTimeoutSeconds,
      adminSessionMaxSeconds: guarded.settings.adminSessionMaxSeconds,
      adminLoginEnabled: guarded.settings.adminLoginEnabled,
    },
  })
}

/** GET /api/admin/users — danh sách người dùng (phân trang + tìm kiếm). */
export async function handleListUsers(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'users.read' })
  if (!guarded.ok) return guarded.response

  const query = (ctx.url.searchParams.get('query') ?? '').trim().slice(0, 120)
  const limit = clampInt(ctx.url.searchParams.get('limit'), 50, 1, 200)
  const offset = clampInt(ctx.url.searchParams.get('offset'), 0, 0, 100_000)
  const { rows, total } = await listUsers(ctx.env, query, limit, offset)

  return jsonResponse({
    users: rows.map((row) => ({
      id: row.id,
      email: row.email,
      displayName: row.display_name,
      status: row.status,
      roles: splitRoles(row.roles),
      projectCount: Number(row.project_count ?? 0),
      createdAt: row.created_at,
      lastLoginAt: row.last_login_at,
    })),
    total,
    limit,
    offset,
  })
}

/** PATCH /api/admin/users/:id — khoá / mở khoá tài khoản. */
export async function handleUpdateUser(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'users.manage' })
  if (!guarded.ok) return guarded.response

  const targetId = ctx.params.id
  const target = await findUserById(ctx.env, targetId)
  if (!target) return errorResponse('not_found')

  const body = await readJson<Record<string, unknown>>(ctx.request)
  const status = stringField(body, 'status', 20)
  if (status !== 'active' && status !== 'suspended') return errorResponse('bad_request', { message: 'invalid_status' })

  const targetRoles = await getUserRoles(ctx.env, targetId)
  if (!canManageUser(guarded.session.roles, guarded.session.userId, targetId, targetRoles)) {
    await auditEvent(ctx, {
      actorType: 'admin',
      actorId: guarded.session.userId,
      actorEmail: guarded.session.email,
      actorRole: guarded.session.role,
      category: 'security',
      action: 'admin.user_status.denied',
      severity: 'warning',
      targetType: 'user',
      targetId,
      ip: ctx.ip,
    })
    return errorResponse('forbidden', { message: 'cannot_manage_this_account' })
  }

  await setUserStatus(ctx.env, targetId, status)
  if (status === 'suspended') await revokeAllUserSessions(ctx.env, targetId, 'account_suspended')
  await auditEvent(ctx, {
    actorType: 'admin',
    actorId: guarded.session.userId,
    actorEmail: guarded.session.email,
    actorRole: guarded.session.role,
    category: 'admin',
    action: status === 'suspended' ? 'admin.user.suspended' : 'admin.user.reactivated',
    severity: status === 'suspended' ? 'notice' : 'info',
    targetType: 'user',
    targetId,
    ip: ctx.ip,
    metadata: { status },
  })

  return jsonResponse({ user: { id: targetId, status } })
}

/** GET /api/admin/users/:id — hồ sơ, dự án, phiên và mức dùng AI của một người dùng. */
export async function handleGetUser(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'users.read' })
  if (!guarded.ok) return guarded.response

  const target = await findUserById(ctx.env, ctx.params.id)
  if (!target) return errorResponse('not_found')

  const roles = await getUserRoles(ctx.env, target.id)
  const now = nowSeconds()
  const sessionRow = await ctx.env.DB.prepare(
    'SELECT COUNT(*) AS user_sessions FROM user_sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?',
  ).bind(target.id, now).first<{ user_sessions: number }>()
  const adminSessionRow = await ctx.env.DB.prepare(
    'SELECT COUNT(*) AS admin_sessions FROM admin_sessions WHERE user_id = ? AND revoked_at IS NULL AND idle_expires_at > ?',
  ).bind(target.id, now).first<{ admin_sessions: number }>()
  const projects = await listProjectsByOwner(ctx.env, target.id, 50)
  const activity = await ctx.env.DB.prepare(
    'SELECT id, created_at, actor_type, actor_email, category, action, level, severity, target_type, target_id, ip '
    + 'FROM audit_logs WHERE actor_id = ? OR target_id = ? ORDER BY created_at DESC LIMIT 20',
  ).bind(target.id, target.id).all<Record<string, unknown>>()
  const aiUsage = await usageForUser(ctx.env, target.id, now - 30 * 86_400)

  return jsonResponse({
    user: {
      id: target.id,
      email: target.email,
      displayName: target.display_name,
      status: target.status,
      roles,
      createdAt: target.created_at,
      updatedAt: target.updated_at,
      lastLoginAt: target.last_login_at,
    },
    sessions: {
      userSessions: Number(sessionRow?.user_sessions ?? 0),
      adminSessions: Number(adminSessionRow?.admin_sessions ?? 0),
    },
    projects: projects.map((row) => ({
      id: row.id,
      name: row.name,
      dbms: row.dbms,
      tableCount: row.table_count,
      updatedAt: row.updated_at,
      locked: Boolean(row.locked_at),
    })),
    aiUsage: { calls: aiUsage.calls, tokens: aiUsage.tokens, windowDays: 30 },
    activity: activity.results,
    canManage: canManageUser(guarded.session.roles, guarded.session.userId, target.id, roles),
  })
}

/** POST /api/admin/users/:id/sessions/revoke — buộc một tài khoản đăng nhập lại. */
export async function handleRevokeUserSessions(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'users.manage' })
  if (!guarded.ok) return guarded.response

  const target = await findUserById(ctx.env, ctx.params.id)
  if (!target) return errorResponse('not_found')
  const targetRoles = await getUserRoles(ctx.env, target.id)
  if (!canManageUser(guarded.session.roles, guarded.session.userId, target.id, targetRoles)) {
    return errorResponse('forbidden', { message: 'cannot_manage_this_account' })
  }

  const userRevoked = await revokeAllUserSessions(ctx.env, target.id, 'revoked_by_admin')
  const adminRevoked = await revokeAdminSessionsForUser(ctx.env, target.id, 'revoked_by_admin', guarded.session.userId)
  await auditEvent(ctx, {
    actorType: 'admin',
    actorId: guarded.session.userId,
    actorEmail: guarded.session.email,
    actorRole: guarded.session.role,
    category: 'security',
    action: 'admin.user.sessions.revoked',
    severity: 'notice',
    targetType: 'user',
    targetId: target.id,
    ip: ctx.ip,
    metadata: { userRevoked, adminRevoked },
  })
  return jsonResponse({ ok: true, userRevoked, adminRevoked })
}

/**
 * PUT /api/admin/users/:id/roles — gán vai trò (chỉ SUPER_ADMIN).
 * Chặn tự đổi vai trò của mình và chặn mọi hình thức tự nâng cấp lên SUPER_ADMIN.
 */
export async function handleSetUserRoles(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'roles.assign' })
  if (!guarded.ok) return guarded.response

  const targetId = ctx.params.id
  const target = await findUserById(ctx.env, targetId)
  if (!target) return errorResponse('not_found')

  const body = await readJson<Record<string, unknown>>(ctx.request)
  if (!body) return errorResponse('bad_request')
  const raw = Array.isArray(body.roles) ? body.roles : null
  if (!raw) return errorResponse('bad_request', { message: 'roles_required' })
  const nextRoles = [...new Set(raw.filter((item): item is string => typeof item === 'string').map((item) => item.toUpperCase()))]
  if (!nextRoles.length || !nextRoles.every(isRoleName)) return errorResponse('bad_request', { message: 'invalid_roles' })

  const targetRoles = await getUserRoles(ctx.env, targetId)
  const decision = canAssignRoles(guarded.session.roles, guarded.session.userId, targetId, targetRoles, nextRoles as RoleName[])
  if (!decision.ok) {
    await auditEvent(ctx, {
      actorType: 'admin',
      actorId: guarded.session.userId,
      actorEmail: guarded.session.email,
      actorRole: guarded.session.role,
      category: 'security',
      action: 'admin.roles.denied',
      severity: 'critical',
      targetType: 'user',
      targetId,
      ip: ctx.ip,
      metadata: { reason: decision.reason, requested: nextRoles },
    })
    return errorResponse('forbidden', { message: decision.reason ?? 'role_change_denied' })
  }

  await setUserRoles(ctx.env, targetId, nextRoles as RoleName[], guarded.session.userId)
  // Hạ quyền có hiệu lực ngay: thu hồi mọi phiên quản trị của tài khoản bị đổi vai trò.
  const stillAdmin = nextRoles.includes('ADMIN') || nextRoles.includes('SUPER_ADMIN')
  if (!stillAdmin) {
    await revokeAdminSessionsForUser(ctx.env, targetId, 'role_revoked', guarded.session.userId)
  }

  await auditEvent(ctx, {
    actorType: 'admin',
    actorId: guarded.session.userId,
    actorEmail: guarded.session.email,
    actorRole: guarded.session.role,
    category: 'admin',
    action: 'admin.roles.updated',
    severity: 'critical',
    targetType: 'user',
    targetId,
    ip: ctx.ip,
    metadata: { previous: targetRoles, next: nextRoles },
  })

  return jsonResponse({ user: { id: targetId, roles: nextRoles } })
}

/** GET /api/admin/admins — danh sách tài khoản quản trị (chỉ SUPER_ADMIN). */
export async function handleListAdmins(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'admins.manage' })
  if (!guarded.ok) return guarded.response

  const rows = await listAdmins(ctx.env)
  return jsonResponse({
    admins: rows.map((row) => ({
      id: row.id,
      email: row.email,
      displayName: row.display_name,
      status: row.status,
      roles: splitRoles(row.roles),
      createdAt: row.created_at,
      lastLoginAt: row.last_login_at,
      activeSessions: Number(row.active_sessions ?? 0),
    })),
  })
}

/** GET /api/admin/sessions — phiên quản trị (ADMIN chỉ thấy phiên của chính mình). */
export async function handleListSessions(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'admin.access' })
  if (!guarded.ok) return guarded.response

  const isSuper = guarded.session.roles.includes('SUPER_ADMIN')
  const rows = await listAdminSessions(ctx.env, 100)
  const visible = isSuper ? rows : rows.filter((row) => row.user_id === guarded.session.userId)

  return jsonResponse({
    sessions: visible.map((row) => ({
      id: row.id,
      userId: row.user_id,
      email: row.email,
      displayName: row.display_name,
      ip: row.ip,
      userAgent: row.user_agent,
      createdAt: row.created_at,
      lastSeenAt: row.last_seen_at,
      expiresAt: row.expires_at,
      idleExpiresAt: row.idle_expires_at,
      secretVerifiedAt: row.secret_verified_at,
      revokedAt: row.revoked_at,
      revokedReason: row.revoked_reason,
      current: row.id === guarded.session.sessionId,
    })),
  })
}

/** DELETE /api/admin/sessions/:id — thu hồi một Admin Session (cần step-up). */
export async function handleRevokeSession(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'sessions.revoke', stepUp: true })
  if (!guarded.ok) return guarded.response

  const sessionId = ctx.params.id
  await revokeAdminSession(ctx.env, sessionId, 'revoked_by_admin', guarded.session.userId)
  await auditEvent(ctx, {
    actorType: 'admin',
    actorId: guarded.session.userId,
    actorEmail: guarded.session.email,
    actorRole: guarded.session.role,
    category: 'security',
    action: 'admin.session.revoked',
    severity: 'notice',
    targetType: 'admin_session',
    targetId: sessionId,
    ip: ctx.ip,
  })

  const response = jsonResponse({ ok: true })
  return response
}

/** POST /api/admin/sessions/revoke-all — thu hồi mọi Admin Session (cần step-up). */
export async function handleRevokeAllSessions(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'sessions.revoke', stepUp: true })
  if (!guarded.ok) return guarded.response

  const body = await readJson<Record<string, unknown>>(ctx.request)
  const keepCurrent = body?.keepCurrent !== false
  const revoked = await revokeAllAdminSessions(
    ctx.env,
    'revoked_all_by_admin',
    guarded.session.userId,
    keepCurrent ? guarded.session.sessionId : undefined,
  )
  await auditEvent(ctx, {
    actorType: 'admin',
    actorId: guarded.session.userId,
    actorEmail: guarded.session.email,
    actorRole: guarded.session.role,
    category: 'security',
    action: 'admin.session.revoked_all',
    severity: 'critical',
    ip: ctx.ip,
    metadata: { revoked, keepCurrent },
  })

  return jsonResponse({ ok: true, revoked })
}

/** Bộ lọc dùng chung cho Logs hệ thống (JSON và CSV). */
function systemLogQuery(url: URL): { where: string; params: unknown[] } {
  const clauses: string[] = []
  const params: unknown[] = []
  const push = (clause: string, value: unknown): void => {
    clauses.push(clause)
    params.push(value)
  }
  const category = (url.searchParams.get('category') ?? '').trim().slice(0, 40)
  const action = (url.searchParams.get('action') ?? '').trim().slice(0, 80)
  const level = (url.searchParams.get('level') ?? '').trim().toUpperCase().slice(0, 20)
  const actor = (url.searchParams.get('actor') ?? '').trim().slice(0, 120)
  const status = (url.searchParams.get('status') ?? '').trim().toLowerCase()
  const from = clampInt(url.searchParams.get('from'), 0, 0, Number.MAX_SAFE_INTEGER)
  const to = clampInt(url.searchParams.get('to'), 0, 0, Number.MAX_SAFE_INTEGER)
  const before = clampInt(url.searchParams.get('before'), 0, 0, Number.MAX_SAFE_INTEGER)

  if (category) push('category = ?', category)
  if (action) push('action LIKE ?', `${action}%`)
  if (level) push('level = ?', level)
  if (actor) {
    clauses.push("(COALESCE(actor_email, '') LIKE ? OR COALESCE(actor_id, '') = ?)")
    params.push(`%${actor}%`, actor)
  }
  if (from > 0) push('created_at >= ?', from)
  if (to > 0) push('created_at <= ?', to)
  if (before > 0) push('created_at < ?', before)
  if (status === 'failed') {
    clauses.push("(action LIKE '%.failed' OR action LIKE '%.denied' OR action LIKE '%.rejected' OR level IN ('ERROR', 'CRITICAL'))")
  } else if (status === 'ok') {
    clauses.push("NOT (action LIKE '%.failed' OR action LIKE '%.denied' OR action LIKE '%.rejected' OR level IN ('ERROR', 'CRITICAL'))")
  }
  return { where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params }
}

const LOG_COLUMNS = 'id, created_at, actor_type, actor_id, actor_email, actor_role, category, action, severity, level, '
  + 'target_type, target_id, ip, metadata'

const LOG_STATUS_SQL = "CASE WHEN action LIKE '%.failed' OR action LIKE '%.denied' OR action LIKE '%.rejected' "
  + "OR level IN ('ERROR', 'CRITICAL') THEN 'failed' ELSE 'ok' END AS status"

/** GET /api/admin/logs (bí danh /api/admin/audit-logs) — Logs hệ thống có bộ lọc. */
export async function handleAuditLogs(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'audit.read' })
  if (!guarded.ok) return guarded.response

  const { where, params } = systemLogQuery(ctx.url)
  const limit = clampInt(ctx.url.searchParams.get('limit'), 100, 1, 500)
  const rows = await ctx.env.DB.prepare(
    `SELECT ${LOG_COLUMNS}, ${LOG_STATUS_SQL} FROM audit_logs ${where} ORDER BY created_at DESC, id DESC LIMIT ?`,
  ).bind(...params, limit).all<Record<string, unknown>>()

  return jsonResponse({
    logs: rows.results.map((row) => ({ ...row, metadata: safeParse(row.metadata) })),
    levels: ['INFO', 'WARNING', 'ERROR', 'CRITICAL', 'SECURITY'],
  })
}

/** GET /api/admin/logs.csv — xuất Logs hệ thống theo bộ lọc hiện tại. */
export async function handleSystemLogsCsv(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'audit.read' })
  if (!guarded.ok) return guarded.response

  const { where, params } = systemLogQuery(ctx.url)
  const rows = await ctx.env.DB.prepare(
    `SELECT ${LOG_COLUMNS}, ${LOG_STATUS_SQL} FROM audit_logs ${where} ORDER BY created_at DESC, id DESC LIMIT 5000`,
  ).bind(...params).all<Record<string, unknown>>()
  const csv = toCsv(
    rows.results.map((row) => ({
      ...row,
      created_at: new Date(Number(row.created_at ?? 0) * 1000).toISOString(),
      metadata: safeParse(row.metadata),
    })),
    ['id', 'created_at', 'level', 'category', 'action', 'status', 'severity', 'actor_email', 'actor_role', 'target_type', 'target_id', 'ip', 'metadata'],
  )
  return textResponse(csv, 'text/csv; charset=utf-8', { filename: 'system-logs.csv' })
}

function safeParse(value: unknown): unknown {
  if (typeof value !== 'string' || !value) return null
  try {
    return JSON.parse(value) as unknown
  } catch {
    return null
  }
}

/** GET /api/admin/security — cấu hình bảo mật + siêu dữ liệu Secret Key (không có khoá/bản băm). */
export async function handleGetSecurity(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'security.manage' })
  if (!guarded.ok) return guarded.response

  const settings = await loadSecuritySettings(ctx.env)
  const active = await getActiveCredential(ctx.env)
  const history = await credentialHistory(ctx.env, 10)

  return jsonResponse({
    settings: {
      adminLoginEnabled: settings.adminLoginEnabled,
      adminIdleTimeoutSeconds: settings.adminIdleTimeoutSeconds,
      adminSessionMaxSeconds: settings.adminSessionMaxSeconds,
      userSessionIdleSeconds: settings.userSessionIdleSeconds,
      userSessionMaxSeconds: settings.userSessionMaxSeconds,
      maxFailedLogins: settings.maxFailedLogins,
      lockoutSeconds: settings.lockoutSeconds,
      secretProbeThreshold: settings.secretProbeThreshold,
      secretStepUpSeconds: settings.secretStepUpSeconds,
    },
    secretKey: {
      configured: Boolean(active),
      pepperConfigured: Boolean(ctx.env.ADMIN_KEY_PEPPER),
      active: active ? credentialMetadata(active) : null,
      history: history.map(credentialMetadata),
    },
    editableKeys: EDITABLE_SETTING_KEYS,
  })
}

/** PATCH /api/admin/security — đổi cấu hình bảo mật (SUPER_ADMIN + xác thực lại Secret Key). */
export async function handleUpdateSecurity(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'security.manage', stepUp: true })
  if (!guarded.ok) return guarded.response

  const body = await readJson<Record<string, unknown>>(ctx.request)
  if (!body) return errorResponse('bad_request')

  const patch: Record<string, unknown> = {}
  for (const key of EDITABLE_SETTING_KEYS) {
    if (key in body) patch[key] = body[key]
  }
  if (!Object.keys(patch).length) return errorResponse('bad_request', { message: 'no_editable_settings' })

  const settings = await updateSecuritySettings(ctx.env, patch, guarded.session.userId)
  await auditEvent(ctx, {
    actorType: 'admin',
    actorId: guarded.session.userId,
    actorEmail: guarded.session.email,
    actorRole: guarded.session.role,
    category: 'security',
    action: 'security.settings.updated',
    severity: 'critical',
    ip: ctx.ip,
    metadata: { changed: Object.keys(patch).join(','), values: patch },
  })

  return jsonResponse({
    settings: {
      adminLoginEnabled: settings.adminLoginEnabled,
      adminIdleTimeoutSeconds: settings.adminIdleTimeoutSeconds,
      adminSessionMaxSeconds: settings.adminSessionMaxSeconds,
      maxFailedLogins: settings.maxFailedLogins,
      lockoutSeconds: settings.lockoutSeconds,
      secretProbeThreshold: settings.secretProbeThreshold,
      secretStepUpSeconds: settings.secretStepUpSeconds,
    },
  })
}

/**
 * POST /api/admin/secret-key/rotate — xoay vòng Secret Key (SUPER_ADMIN + step-up).
 * Khoá cũ bị thu hồi tức thì. Khoá mới do CSPRNG sinh và CHỈ trả về đúng một lần
 * trong phản hồi này (không lưu bản rõ, không ghi log). Không cần gửi khoá cũ.
 */
export async function handleRotateSecretKey(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'secretKey.manage', stepUp: true })
  if (!guarded.ok) return guarded.response

  const body = await readJson<Record<string, unknown>>(ctx.request)
  const label = stringField(body, 'label', 60) || `rotation-${new Date().toISOString().slice(0, 10)}`
  const provided = stringField(body, 'secretKey', 120) || undefined

  let rotation
  try {
    rotation = await rotateSecretKey(ctx.env, { label, actorId: guarded.session.userId, providedSecret: provided })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'rotation_failed'
    return errorResponse('bad_request', { message })
  }

  // Khoá cũ chết ⇒ mọi phiên khác bị thu hồi, phiên hiện tại phải xác thực lại khoá mới.
  const revoked = await revokeAllAdminSessionsExcept(ctx.env, guarded.session.sessionId, 'secret_key_rotated', guarded.session.userId)
  await clearStepUpsExcept(ctx.env, guarded.session.sessionId)

  await auditEvent(ctx, {
    actorType: 'admin',
    actorId: guarded.session.userId,
    actorEmail: guarded.session.email,
    actorRole: guarded.session.role,
    category: 'security',
    action: 'security.secret_key.rotated',
    severity: 'critical',
    ip: ctx.ip,
    metadata: { fingerprint: rotation.credential.key_fingerprint, label, revokedSessions: revoked },
  })

  return jsonResponse({
    credential: credentialMetadata(rotation.credential),
    secretKey: rotation.revealedOnce,
    revealedOnce: Boolean(rotation.revealedOnce),
    reauthRequired: true,
    revokedSessions: revoked,
  })
}

/** POST /api/admin/secret-key/revoke — thu hồi khoá hiện tại (khoá lại toàn bộ đăng nhập Admin). */
export async function handleRevokeSecretKey(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'secretKey.manage', stepUp: true })
  if (!guarded.ok) return guarded.response

  const revokedKeys = await revokeActiveSecretKey(ctx.env, guarded.session.userId, 'revoked_by_super_admin')
  await clearAdminStepUp(ctx.env, 'secret_key_revoked', guarded.session.userId)
  await auditEvent(ctx, {
    actorType: 'admin',
    actorId: guarded.session.userId,
    actorEmail: guarded.session.email,
    actorRole: guarded.session.role,
    category: 'security',
    action: 'security.secret_key.revoked',
    severity: 'critical',
    ip: ctx.ip,
    metadata: { revokedKeys },
  })

  return jsonResponse({ ok: true, revokedKeys, adminLoginBlocked: true })
}

/** GET /api/admin/projects — toàn bộ dự án của mọi người dùng (chỉ đọc siêu dữ liệu). */
export async function handleListProjects(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'projects.readAll' })
  if (!guarded.ok) return guarded.response

  const limit = clampInt(ctx.url.searchParams.get('limit'), 100, 1, 200)
  const offset = clampInt(ctx.url.searchParams.get('offset'), 0, 0, 100_000)
  const state = (ctx.url.searchParams.get('state') ?? '') as 'locked' | 'open' | ''
  const { rows, total } = await listAllProjects(ctx.env, limit, offset, {
    query: (ctx.url.searchParams.get('query') ?? '').trim().slice(0, 120) || undefined,
    dbms: (ctx.url.searchParams.get('dbms') ?? '').trim().slice(0, 40) || undefined,
    state: state === 'locked' || state === 'open' ? state : '',
  })

  return jsonResponse({
    projects: rows.map((row) => ({
      id: row.id,
      name: row.name,
      dbms: row.dbms,
      description: row.description,
      tableCount: row.table_count,
      dataBytes: Number(row.data_bytes ?? 0),
      ownerId: row.owner_id,
      ownerEmail: row.owner_email,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      locked: Boolean(row.locked_at),
      lockedAt: row.locked_at ?? null,
      lockReason: row.lock_reason ?? null,
    })),
    total,
    limit,
    offset,
  })
}

/** PATCH /api/admin/projects/:id — khoá / mở khoá dự án kèm lý do. */
export async function handleUpdateProject(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'projects.manage' })
  if (!guarded.ok) return guarded.response

  const project = await findProject(ctx.env, ctx.params.id)
  if (!project) return errorResponse('not_found')
  const body = await readJson<Record<string, unknown>>(ctx.request)
  if (!body || typeof body.locked !== 'boolean') return errorResponse('bad_request', { message: 'locked_required' })

  const reason = stringField(body, 'reason', 200) || null
  if (body.locked && !reason) return errorResponse('bad_request', { message: 'reason_required' })
  const updated = await setProjectLock(ctx.env, project.id, body.locked, guarded.session.userId, reason)
  if (!updated) return errorResponse('not_found')

  await auditEvent(ctx, {
    actorType: 'admin',
    actorId: guarded.session.userId,
    actorEmail: guarded.session.email,
    actorRole: guarded.session.role,
    category: 'admin',
    action: body.locked ? 'admin.project.locked' : 'admin.project.unlocked',
    severity: body.locked ? 'warning' : 'notice',
    targetType: 'project',
    targetId: project.id,
    ip: ctx.ip,
    metadata: { name: project.name, reason },
  })
  return jsonResponse({
    project: { id: updated.id, locked: Boolean(updated.locked_at), lockedAt: updated.locked_at, lockReason: updated.lock_reason },
  })
}

/**
 * DELETE /api/admin/projects/:id — xoá dự án. Bắt buộc xác nhận bằng đúng tên dự
 * án (`?confirm=<name>`) để không có thao tác xoá dữ liệu do vô tình.
 */
export async function handleDeleteProject(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'projects.manage' })
  if (!guarded.ok) return guarded.response

  const projectId = ctx.params.id
  const project = await findProject(ctx.env, projectId)
  if (!project) return errorResponse('not_found')

  const confirm = (ctx.url.searchParams.get('confirm') ?? '').trim()
  if (confirm !== project.name) return errorResponse('bad_request', { message: 'confirm_project_name' })
  if (project.locked_at) return errorResponse('conflict', { message: 'unlock_project_first' })

  const sqlWorkspace = await findSqlWorkspaceByProject(ctx.env, projectId)
  if (sqlWorkspace && !(await deleteWorkspaceStorage(ctx, sqlWorkspace))) {
    return errorResponse('storage_unavailable', { message: 'sql_workspace_cleanup_failed' })
  }

  // Ghi lại bản tóm tắt trước khi xoá để còn dấu vết kiểm toán.
  await auditEvent(ctx, {
    actorType: 'admin',
    actorId: guarded.session.userId,
    actorEmail: guarded.session.email,
    actorRole: guarded.session.role,
    category: 'admin',
    action: 'admin.project.deleted',
    severity: 'warning',
    targetType: 'project',
    targetId: projectId,
    ip: ctx.ip,
    metadata: {
      name: project.name,
      dbms: project.dbms,
      ownerId: project.owner_id,
      tableCount: project.table_count,
      bytes: project.data.length,
    },
  })
  await deleteProject(ctx.env, projectId)

  return jsonResponse({ ok: true })
}

/** GET /api/admin/system — trạng thái máy chủ, DB, provider AI, phiên bản, cấu hình. */
export async function handleSystemStatus(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'system.read' })
  if (!guarded.ok) return guarded.response

  const now = nowSeconds()
  let databaseOk = true
  let tableCount = 0
  const counts = { users: 0, projects: 0, auditLogs: 0, aiLogs: 0, adminSessions: 0, userSessions: 0 }
  try {
    const tables = await ctx.env.DB.prepare("SELECT COUNT(*) AS total FROM sqlite_master WHERE type = 'table'")
      .first<{ total: number }>()
    tableCount = Number(tables?.total ?? 0)
    const row = await ctx.env.DB.prepare(
      'SELECT (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM projects) AS projects, '
      + '(SELECT COUNT(*) FROM audit_logs) AS audit_logs, (SELECT COUNT(*) FROM ai_usage_logs) AS ai_logs, '
      + '(SELECT COUNT(*) FROM admin_sessions WHERE revoked_at IS NULL AND idle_expires_at > ?) AS admin_sessions, '
      + '(SELECT COUNT(*) FROM user_sessions WHERE revoked_at IS NULL AND expires_at > ?) AS user_sessions',
    ).bind(now, now).first<Record<string, number>>()
    counts.users = Number(row?.users ?? 0)
    counts.projects = Number(row?.projects ?? 0)
    counts.auditLogs = Number(row?.audit_logs ?? 0)
    counts.aiLogs = Number(row?.ai_logs ?? 0)
    counts.adminSessions = Number(row?.admin_sessions ?? 0)
    counts.userSessions = Number(row?.user_sessions ?? 0)
  } catch {
    databaseOk = false
  }

  const providers = await ctx.env.DB.prepare(
    'SELECT id, slug, name, kind, is_enabled, health, health_message, last_checked_at FROM ai_providers ORDER BY priority ASC',
  ).all<Record<string, unknown>>()
  const aiSettings = await loadAiSettings(ctx.env)
  const security = await loadSecuritySettings(ctx.env)
  const activeCredential = await getActiveCredential(ctx.env)
  const recentErrors = await ctx.env.DB.prepare(
    "SELECT id, created_at, category, action, level, actor_email, metadata FROM audit_logs "
    + "WHERE level IN ('ERROR', 'CRITICAL') ORDER BY created_at DESC LIMIT 10",
  ).all<Record<string, unknown>>()
  const adminActions = await ctx.env.DB.prepare(
    "SELECT id, created_at, actor_email, actor_role, action, level, target_type, target_id, ip FROM audit_logs "
    + "WHERE category IN ('admin', 'security') ORDER BY created_at DESC LIMIT 20",
  ).all<Record<string, unknown>>()

  return jsonResponse({
    app: {
      version: ctx.env.APP_VERSION ?? '0.0.0-dev',
      environment: ctx.env.ENVIRONMENT ?? 'unknown',
      uptimeSeconds: Math.max(0, now - BOOT_AT),
      bootedAt: BOOT_AT,
      serverTime: now,
    },
    database: { ok: databaseOk, tables: tableCount, counts },
    storage: {
      aiEncryptionConfigured: Boolean(ctx.env.AI_KEY_ENCRYPTION_KEY),
      adminPepperConfigured: Boolean(ctx.env.ADMIN_KEY_PEPPER),
      bootstrapTokenConfigured: Boolean(ctx.env.BOOTSTRAP_TOKEN),
    },
    ai: {
      enabled: aiSettings.enabled,
      disabledReason: aiSettings.disabledReason,
      updatedAt: aiSettings.updatedAt,
      dailyCallLimit: aiSettings.dailyCallLimit,
      userDailyCallLimit: aiSettings.userDailyCallLimit,
      dailyTokenLimit: aiSettings.dailyTokenLimit,
      providers: providers.results.map((row) => ({
        id: String(row.id),
        slug: String(row.slug),
        name: String(row.name),
        kind: String(row.kind),
        enabled: Number(row.is_enabled) === 1,
        health: String(row.health),
        healthMessage: row.health_message ?? null,
        lastCheckedAt: row.last_checked_at ?? null,
      })),
    },
    security: {
      adminLoginEnabled: security.adminLoginEnabled,
      adminIdleTimeoutSeconds: security.adminIdleTimeoutSeconds,
      adminSessionMaxSeconds: security.adminSessionMaxSeconds,
      maxFailedLogins: security.maxFailedLogins,
      lockoutSeconds: security.lockoutSeconds,
      secretStepUpSeconds: security.secretStepUpSeconds,
      secretKeyConfigured: Boolean(activeCredential),
    },
    recentErrors: recentErrors.results.map((row) => ({ ...row, metadata: safeParse(row.metadata) })),
    adminActions: adminActions.results,
  })
}

const DBMS_REGISTRY = [
  { id: 'mysql', name: 'MySQL', family: 'sql' },
  { id: 'mariadb', name: 'MariaDB', family: 'sql' },
  { id: 'postgresql', name: 'PostgreSQL', family: 'sql' },
  { id: 'sqlserver', name: 'SQL Server', family: 'sql' },
  { id: 'sqlite', name: 'SQLite', family: 'sql' },
  { id: 'oracle', name: 'Oracle', family: 'sql' },
]

/** GET /api/admin/dbms — danh mục DBMS hỗ trợ + thống kê chuyển đổi đã ghi nhận. */
export async function handleDbmsRegistry(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'dbms.manage' })
  if (!guarded.ok) return guarded.response

  const rows = await ctx.env.DB.prepare(
    "SELECT metadata, created_at FROM audit_logs WHERE category = 'converter' AND action = 'converter.completed' "
    + 'ORDER BY created_at DESC LIMIT 500',
  ).all<{ metadata: string | null; created_at: number }>()

  const conversions = new Map<string, number>()
  for (const row of rows.results) {
    const parsed = typeof row.metadata === 'string' && row.metadata ? safeParse(row.metadata) : null
    if (!parsed || typeof parsed !== 'object') continue
    const record = parsed as Record<string, unknown>
    const pair = `${String(record.from ?? 'unknown')} → ${String(record.to ?? 'unknown')}`
    conversions.set(pair, (conversions.get(pair) ?? 0) + 1)
  }

  return jsonResponse({
    engines: DBMS_REGISTRY,
    converterRuns: rows.results.length,
    conversions: [...conversions.entries()].map(([pair, count]) => ({ pair, count })).slice(0, 20),
    note: 'Trình chuyển đổi SQL chạy trong trình duyệt; Worker chỉ lưu số liệu tổng hợp.',
  })
}

/**
 * GET /api/admin/storage — dung lượng lưu trong D1: dự án và Kho SQL.
 * Không còn Cloudflare R2 nên không có đối tượng ngoài database để liệt kê.
 */
export async function handleStorage(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'storage.manage' })
  if (!guarded.ok) return guarded.response

  const projects = await countProjects(ctx.env)
  const library = await libraryStorageStats(ctx.env)

  return jsonResponse({
    d1: { projects: projects.total, projectBytes: projects.bytes },
    library: { files: library.count, contentBytes: library.contentBytes, legacy: library.legacy },
  })
}