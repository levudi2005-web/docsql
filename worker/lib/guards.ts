import type { RouteContext } from '../types.ts'
import { errorResponse, nowSeconds } from './http.ts'
import { can, type Permission } from './rbac.ts'
import { loadSecuritySettings, type SecuritySettings } from './settings.ts'
import { csrfMatches, readAdminSession, readUserSession, type AdminSession, type UserSession } from './sessions.ts'

export type Guarded<T> = { ok: true; session: T; settings: SecuritySettings } | { ok: false; response: Response }

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/** Route đọc dữ liệu phiên; route ghi phải kèm X-CSRF-Token khớp phiên. */
async function verifyCsrf(ctx: RouteContext, session: { csrfHash: string }): Promise<Response | null> {
  if (!MUTATING_METHODS.has(ctx.request.method)) return null
  const valid = await csrfMatches(ctx.request, session.csrfHash)
  return valid ? null : errorResponse('csrf_failed', { message: 'csrf_token_invalid' })
}

export async function guardUser(ctx: RouteContext): Promise<Guarded<UserSession>> {
  const settings = await loadSecuritySettings(ctx.env)
  const session = await readUserSession(ctx.env, ctx.request, settings)
  if (!session) return { ok: false, response: errorResponse('unauthenticated', { message: 'session_required' }) }
  const csrfError = await verifyCsrf(ctx, session)
  if (csrfError) return { ok: false, response: csrfError }
  // Chỉ dùng để ghi log (api_request_logs); quyền vẫn do RBAC quyết định.
  ctx.actor = { type: 'user', userId: session.userId }
  return { ok: true, session, settings }
}

export type AdminGuardOptions = { permission?: Permission; stepUp?: boolean }

/**
 * Cổng bảo vệ API quản trị: Admin Session còn hiệu lực → CSRF → quyền RBAC →
 * (tuỳ route) xác thực lại Secret Key gần đây. Không có nhánh nào tin Frontend.
 */
export async function guardAdmin(ctx: RouteContext, options: AdminGuardOptions = {}): Promise<Guarded<AdminSession>> {
  const settings = await loadSecuritySettings(ctx.env)
  const session = await readAdminSession(ctx.env, ctx.request, settings)
  if (!session) return { ok: false, response: errorResponse('unauthenticated', { message: 'admin_session_required' }) }

  const csrfError = await verifyCsrf(ctx, session)
  if (csrfError) return { ok: false, response: csrfError }

  if (options.permission && !can(session.roles, options.permission)) {
    return { ok: false, response: errorResponse('forbidden', { message: 'permission_denied' }) }
  }

  if (options.stepUp) {
    const verifiedAt = session.secretVerifiedAt ?? 0
    if (verifiedAt <= 0 || nowSeconds() - verifiedAt > settings.secretStepUpSeconds) {
      return { ok: false, response: errorResponse('step_up_required', { message: 'secret_key_verification_required' }) }
    }
  }

  // Chỉ dùng để ghi log (api_request_logs); quyền vẫn do RBAC quyết định.
  ctx.actor = { type: 'admin', userId: session.userId }
  return { ok: true, session, settings }
}

/** Hồ sơ công khai của tài khoản — không bao giờ gồm mật khẩu hay mã khôi phục. */
export function publicUser(session: UserSession): Record<string, unknown> {
  return {
    id: session.userId,
    email: session.email,
    displayName: session.displayName,
    role: session.role,
    roles: session.roles,
    permissions: session.permissions,
    session: {
      id: session.sessionId,
      createdAt: session.createdAt,
      expiresAt: session.expiresAt,
    },
  }
}

export function publicAdmin(session: AdminSession): Record<string, unknown> {
  return {
    id: session.userId,
    email: session.email,
    displayName: session.displayName,
    role: session.role,
    roles: session.roles,
    permissions: session.permissions,
    session: {
      id: session.sessionId,
      createdAt: session.createdAt,
      expiresAt: session.expiresAt,
      idleExpiresAt: session.idleExpiresAt,
      secretVerifiedAt: session.secretVerifiedAt,
    },
  }
}
