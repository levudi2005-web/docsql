import type { RouteContext } from '../types.ts'
import { auditEvent } from '../lib/audit.ts'
import {
  equalizePasswordTiming,
  generateRecoveryCode,
  hashPassword,
  sha256Hex,
  timingSafeEqual,
  verifyPassword,
} from '../lib/crypto.ts'
import { appendCookies, errorResponse, isSecureRequest, jsonResponse, readJson, stringField } from '../lib/http.ts'
import { guardUser, publicUser } from '../lib/guards.ts'
import { lockoutState, pruneAttempts, recordAttempt } from '../lib/ratelimit.ts'
import { loadSecuritySettings } from '../lib/settings.ts'
import { clearCookies, createUserSession, revokeAllUserSessions, revokeUserSession, sessionCookies } from '../lib/sessions.ts'
import {
  createUser,
  findUserByEmail,
  isValidEmail,
  normalizeEmail,
  touchLastLogin,
  updatePasswordHash,
  updateRecoveryCodeHash,
} from '../repo/users.ts'

const MIN_PASSWORD_LENGTH = 10
const MAX_PASSWORD_LENGTH = 200

export function passwordProblem(password: string, minLength = MIN_PASSWORD_LENGTH): string | null {
  if (password.length < minLength) return 'password_too_short'
  if (password.length > MAX_PASSWORD_LENGTH) return 'password_too_long'
  if (!/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) return 'password_too_weak'
  return null
}

export function normalizeRecoveryCode(value: string): string {
  return value.trim().toUpperCase().replace(/\s+/g, '')
}

/** POST /api/auth/register — chỉ tạo tài khoản USER, không bao giờ nhận vai trò từ client. */
export async function handleRegister(ctx: RouteContext): Promise<Response> {
  const body = await readJson<Record<string, unknown>>(ctx.request)
  if (!body) return errorResponse('bad_request')

  const email = stringField(body, 'email', 254)
  const password = typeof body.password === 'string' ? body.password : ''
  const displayName = stringField(body, 'displayName', 80) || email.split('@')[0] || 'Thành viên'

  if (!isValidEmail(email)) return errorResponse('bad_request', { message: 'invalid_email' })
  const passwordIssue = passwordProblem(password)
  if (passwordIssue) return errorResponse('bad_request', { message: passwordIssue })

  const settings = await loadSecuritySettings(ctx.env)
  const existing = await findUserByEmail(ctx.env, email)
  if (existing) {
    await recordAttempt(ctx.env, 'user', { email: normalizeEmail(email), ip: ctx.ip, success: false, reason: 'email_taken' })
    return errorResponse('email_taken', { message: 'email_already_registered' })
  }

  const recoveryCode = generateRecoveryCode()
  const user = await createUser(ctx.env, {
    email,
    displayName,
    passwordHash: await hashPassword(password, settings.passwordIterations),
    recoveryCodeHash: await sha256Hex(normalizeRecoveryCode(recoveryCode)),
    roles: ['USER'],
  })

  const session = await createUserSession(ctx.env, user.id, ctx.request, ctx.ip, settings)
  await touchLastLogin(ctx.env, user.id)
  await recordAttempt(ctx.env, 'user', { email: user.email_normalized, ip: ctx.ip, success: true, reason: 'register' })
  await auditEvent(ctx, {
    actorType: 'user',
    actorId: user.id,
    actorEmail: user.email,
    actorRole: 'USER',
    category: 'auth',
    action: 'user.register',
    ip: ctx.ip,
    userAgent: ctx.request.headers.get('user-agent'),
    targetType: 'user',
    targetId: user.id,
  })

  const secure = isSecureRequest(ctx.url)
  const response = jsonResponse({
    user: { id: user.id, email: user.email, displayName: user.display_name, role: 'USER', roles: ['USER'] },
    recoveryCode,
    expiresAt: session.expiresAt,
  }, { status: 201 })
  return appendCookies(response, sessionCookies('user', session.token, session.csrfToken, session.maxAge, secure))
}

/** POST /api/auth/login — đăng nhập User bằng email + mật khẩu (mọi vai trò đều dùng được). */
export async function handleLogin(ctx: RouteContext): Promise<Response> {
  const body = await readJson<Record<string, unknown>>(ctx.request)
  if (!body) return errorResponse('bad_request')

  const email = normalizeEmail(stringField(body, 'email', 254))
  const password = typeof body.password === 'string' ? body.password : ''
  const settings = await loadSecuritySettings(ctx.env)
  const agent = ctx.request.headers.get('user-agent')

  const lockout = await lockoutState(ctx.env, 'user', email, ctx.ip, settings)
  if (lockout.locked && email) {
    await recordAttempt(ctx.env, 'user', { email, ip: ctx.ip, success: false, reason: 'locked' })
    return errorResponse('locked', { message: 'too_many_attempts', retryAfter: lockout.retryAfter })
  }

  const user = email ? await findUserByEmail(ctx.env, email) : null
  if (!user) {
    await equalizePasswordTiming(password, settings.passwordIterations)
    if (email) await recordAttempt(ctx.env, 'user', { email, ip: ctx.ip, success: false, reason: 'bad_email_password' })
    return errorResponse('invalid_credentials', { message: 'email_or_password_incorrect' })
  }

  const passwordOk = await verifyPassword(password, user.password_hash)
  if (!passwordOk) {
    await recordAttempt(ctx.env, 'user', { email, ip: ctx.ip, success: false, reason: 'bad_email_password' })
    await auditEvent(ctx, {
      actorType: 'anonymous',
      actorEmail: user.email,
      category: 'auth',
      action: 'user.login.failed',
      severity: 'warning',
      ip: ctx.ip,
      userAgent: agent,
      targetType: 'user',
      targetId: user.id,
      metadata: { reason: 'bad_email_password' },
    })
    return errorResponse('invalid_credentials', { message: 'email_or_password_incorrect' })
  }

  if (user.status !== 'active') {
    await recordAttempt(ctx.env, 'user', { email, ip: ctx.ip, success: false, reason: 'suspended' })
    return errorResponse('forbidden', { message: 'account_suspended' })
  }

  const session = await createUserSession(ctx.env, user.id, ctx.request, ctx.ip, settings)
  await touchLastLogin(ctx.env, user.id)
  await recordAttempt(ctx.env, 'user', { email, ip: ctx.ip, success: true, reason: 'ok' })
  await auditEvent(ctx, {
    actorType: 'user',
    actorId: user.id,
    actorEmail: user.email,
    category: 'auth',
    action: 'user.login',
    ip: ctx.ip,
    userAgent: agent,
    targetType: 'user',
    targetId: user.id,
  })
  if (ctx.ctx?.waitUntil) ctx.ctx.waitUntil(pruneAttempts(ctx.env, 'user'))

  const secure = isSecureRequest(ctx.url)
  const response = jsonResponse({ user: { id: user.id }, expiresAt: session.expiresAt })
  return appendCookies(response, sessionCookies('user', session.token, session.csrfToken, session.maxAge, secure))
}

/** POST /api/auth/logout — thu hồi phiên trong D1 rồi xoá cookie. */
export async function handleLogout(ctx: RouteContext): Promise<Response> {
  const guarded = await guardUser(ctx)
  // Thiếu / sai CSRF token thì báo lỗi; hết phiên thì đăng xuất vẫn idempotent (200).
  if (!guarded.ok && guarded.response.status === 403) return guarded.response
  if (guarded.ok) {
    await revokeUserSession(ctx.env, guarded.session.sessionId, 'logout')
    await auditEvent(ctx, {
      actorType: 'user',
      actorId: guarded.session.userId,
      actorEmail: guarded.session.email,
      category: 'auth',
      action: 'user.logout',
      ip: ctx.ip,
      userAgent: ctx.request.headers.get('user-agent'),
    })
  }
  const response = jsonResponse({ ok: true })
  return appendCookies(response, clearCookies('user', isSecureRequest(ctx.url)))
}

/** GET /api/auth/me — hồ sơ phiên hiện tại (không trả mật khẩu / mã khôi phục). */
export async function handleMe(ctx: RouteContext): Promise<Response> {
  const guarded = await guardUser(ctx)
  if (!guarded.ok) return guarded.response
  return jsonResponse({ user: publicUser(guarded.session) })
}

/**
 * POST /api/auth/forgot-password — khôi phục bằng email + mã khôi phục dùng một lần.
 * Hệ thống không dùng dịch vụ email/OTP trả phí nên mã khôi phục (CSPRNG, chỉ lưu bản băm)
 * đóng vai trò liên kết đặt lại mật khẩu. Mỗi lần khôi phục xoay vòng mã mới và thu hồi mọi phiên cũ.
 */
export async function handleForgotPassword(ctx: RouteContext): Promise<Response> {
  const body = await readJson<Record<string, unknown>>(ctx.request)
  if (!body) return errorResponse('bad_request')

  const email = normalizeEmail(stringField(body, 'email', 254))
  const recoveryCode = normalizeRecoveryCode(stringField(body, 'recoveryCode', 80))
  const newPassword = typeof body.newPassword === 'string' ? body.newPassword : ''
  const settings = await loadSecuritySettings(ctx.env)

  if (passwordProblem(newPassword)) return errorResponse('bad_request', { message: 'password_too_weak' })

  const lockout = await lockoutState(ctx.env, 'user', email, ctx.ip, settings)
  if (lockout.locked) {
    return errorResponse('locked', { message: 'too_many_attempts', retryAfter: lockout.retryAfter })
  }

  const user = email ? await findUserByEmail(ctx.env, email) : null
  const storedHash = user?.recovery_code_hash ?? ''
  const matches = Boolean(storedHash) && timingSafeEqual(await sha256Hex(recoveryCode), storedHash)
  if (!user || !matches) {
    await recordAttempt(ctx.env, 'user', { email: email || 'unknown', ip: ctx.ip, success: false, reason: 'bad_recovery_code' })
    return errorResponse('invalid_credentials', { message: 'recovery_details_incorrect' })
  }

  const nextRecoveryCode = generateRecoveryCode()
  await updatePasswordHash(ctx.env, user.id, await hashPassword(newPassword, settings.passwordIterations))
  await updateRecoveryCodeHash(ctx.env, user.id, await sha256Hex(normalizeRecoveryCode(nextRecoveryCode)))
  const revoked = await revokeAllUserSessions(ctx.env, user.id, 'password_reset')
  await recordAttempt(ctx.env, 'user', { email, ip: ctx.ip, success: true, reason: 'password_reset' })
  await auditEvent(ctx, {
    actorType: 'anonymous',
    actorEmail: user.email,
    category: 'auth',
    action: 'user.password_reset',
    severity: 'notice',
    ip: ctx.ip,
    userAgent: ctx.request.headers.get('user-agent'),
    targetType: 'user',
    targetId: user.id,
    metadata: { revokedSessions: revoked },
  })

  const response = jsonResponse({ ok: true, recoveryCode: nextRecoveryCode })
  return appendCookies(response, clearCookies('user', isSecureRequest(ctx.url)))
}
