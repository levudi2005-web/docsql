import type { RouteContext } from '../types.ts'
import { auditEvent } from '../lib/audit.ts'
import {
  equalizePasswordTiming,
  generateToken,
  generateRecoveryCode,
  hashPassword,
  isValidAdminSecretKeyFormat,
  sha256Hex,
  timingSafeEqual,
  verifyPassword,
} from '../lib/crypto.ts'
import { appendCookies, errorResponse, isSecureRequest, jsonResponse, readJson, stringField } from '../lib/http.ts'
import { guardAdmin, publicAdmin } from '../lib/guards.ts'
import { lockoutState, pruneAttempts, recordAttempt } from '../lib/ratelimit.ts'
import { getPepper, prepareCredential, verifySecretKey } from '../lib/secretKey.ts'
import { loadSecuritySettings } from '../lib/settings.ts'
import { clearCookies, createAdminSession, revokeAdminSession, sessionCookies, touchAdminStepUp } from '../lib/sessions.ts'
import {
  countAdmins,
  createBootstrapAdmin,
  findUserByEmail,
  getUserRoles,
  isValidEmail,
  normalizeEmail,
  touchLastLogin,
} from '../repo/users.ts'

const ADMIN_GENERIC_ERROR = { message: 'admin_credentials_incorrect' }

function logBootstrapFailure(stage: string, error: unknown, sensitiveValues: string[]): void {
  const redact = (value: string): string => {
    let safe = value
    for (const secret of sensitiveValues) {
      if (secret) safe = safe.split(secret).join('[REDACTED]')
    }
    return safe.slice(0, 4000)
  }
  const details = error instanceof Error
    ? {
        errorType: error.name,
        message: redact(error.message),
        stack: error.stack ? redact(error.stack) : undefined,
      }
    : { errorType: 'NonError', message: 'A non-Error value was thrown' }
  console.error('[docsql-bootstrap] stage failed', { stage, ...details })
}

/**
 * POST /api/admin-auth/login — luồng bắt buộc:
 *   1. Administrator Email + Password
 *   2. Admin Secret Key (HMAC-SHA-256 + pepper)
 *   3. Tài khoản phải có vai trò ADMIN hoặc SUPER_ADMIN
 * Sai bất kỳ bước nào ⇒ cùng một lỗi chung, không tiết lộ bước nào sai.
 */
export async function handleAdminLogin(ctx: RouteContext): Promise<Response> {
  const body = await readJson<Record<string, unknown>>(ctx.request)
  if (!body) return errorResponse('bad_request')

  const email = normalizeEmail(stringField(body, 'email', 254))
  const password = typeof body.password === 'string' ? body.password : ''
  const secretKey = stringField(body, 'secretKey', 120)
  const settings = await loadSecuritySettings(ctx.env)
  const agent = ctx.request.headers.get('user-agent')

  if (!getPepper(ctx.env)) return errorResponse('secret_not_configured', { message: 'admin_login_unavailable' })
  if (!settings.adminLoginEnabled) return errorResponse('forbidden', { message: 'admin_login_disabled' })

  const lockout = await lockoutState(ctx.env, 'admin', email, ctx.ip, settings)
  if (lockout.locked) {
    await recordAttempt(ctx.env, 'admin', { email, ip: ctx.ip, success: false, reason: 'locked' })
    await auditEvent(ctx, {
      actorType: 'anonymous',
      actorEmail: email || null,
      category: 'security',
      action: 'admin.login.locked',
      severity: 'warning',
      ip: ctx.ip,
      userAgent: agent,
      metadata: { reason: lockout.reason, retryAfter: lockout.retryAfter },
    })
    return errorResponse('locked', { message: 'too_many_attempts', retryAfter: lockout.retryAfter })
  }

  const fail = async (reason: string): Promise<Response> => {
    await recordAttempt(ctx.env, 'admin', { email: email || 'unknown', ip: ctx.ip, success: false, reason })
    const isSecret = reason === 'bad_secret'
    await auditEvent(ctx, {
      actorType: 'anonymous',
      actorEmail: email || null,
      category: isSecret ? 'security' : 'auth',
      action: isSecret ? 'admin.secret_key.rejected' : 'admin.login.failed',
      severity: isSecret || reason === 'not_admin' ? 'critical' : 'warning',
      ip: ctx.ip,
      userAgent: agent,
      targetType: 'admin_login',
      targetId: email || null,
      metadata: { reason },
    })
    return errorResponse('invalid_credentials', ADMIN_GENERIC_ERROR)
  }

  // Bước 1 — email + mật khẩu
  const user = email ? await findUserByEmail(ctx.env, email) : null
  if (!user) {
    await equalizePasswordTiming(password, settings.passwordIterations)
    return fail('bad_email_password')
  }
  if (!(await verifyPassword(password, user.password_hash)) || user.status !== 'active') {
    return fail('bad_email_password')
  }

  // Bước 2 — Admin Secret Key
  const secret = await verifySecretKey(ctx.env, secretKey)
  if (!secret.ok) return fail('bad_secret')

  // Bước 3 — vai trò ADMIN hoặc SUPER_ADMIN
  const roles = await getUserRoles(ctx.env, user.id)
  if (!roles.includes('ADMIN') && !roles.includes('SUPER_ADMIN')) return fail('not_admin')

  const session = await createAdminSession(ctx.env, user.id, secret.credentialId, ctx.request, ctx.ip, settings)
  await touchLastLogin(ctx.env, user.id)
  await recordAttempt(ctx.env, 'admin', { email, ip: ctx.ip, success: true, reason: 'ok' })
  await auditEvent(ctx, {
    actorType: 'admin',
    actorId: user.id,
    actorEmail: user.email,
    actorRole: roles.includes('SUPER_ADMIN') ? 'SUPER_ADMIN' : 'ADMIN',
    category: 'auth',
    action: 'admin.login',
    severity: 'notice',
    ip: ctx.ip,
    userAgent: agent,
    targetType: 'admin_session',
    targetId: session.sessionId,
  })
  if (ctx.ctx?.waitUntil) ctx.ctx.waitUntil(pruneAttempts(ctx.env, 'admin'))

  const secure = isSecureRequest(ctx.url)
  const response = jsonResponse({
    admin: {
      id: user.id,
      email: user.email,
      displayName: user.display_name,
      roles,
      expiresAt: session.expiresAt,
      idleExpiresAt: session.expiresAt,
    },
  })
  return appendCookies(response, sessionCookies('admin', session.token, session.csrfToken, session.maxAge, secure))
}

/** POST /api/admin-auth/logout — thu hồi Admin Session (không ảnh hưởng User Session). */
export async function handleAdminLogout(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx)
  // Thiếu / sai CSRF token thì phải báo lỗi, không được lặng lẽ thành công.
  if (!guarded.ok && guarded.response.status === 403) return guarded.response
  if (guarded.ok) {
    await revokeAdminSession(ctx.env, guarded.session.sessionId, 'logout', guarded.session.userId)
    await auditEvent(ctx, {
      actorType: 'admin',
      actorId: guarded.session.userId,
      actorEmail: guarded.session.email,
      actorRole: guarded.session.role,
      category: 'auth',
      action: 'admin.logout',
      ip: ctx.ip,
      userAgent: ctx.request.headers.get('user-agent'),
    })
  }
  const response = jsonResponse({ ok: true })
  return appendCookies(response, clearCookies('admin', isSecureRequest(ctx.url)))
}

/** GET /api/admin-auth/me — hồ sơ + hạn phiên để giao diện đếm ngược. */
export async function handleAdminMe(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx)
  if (!guarded.ok) return guarded.response
  const settings = guarded.settings
  return jsonResponse({
    admin: publicAdmin(guarded.session),
    policy: {
      idleTimeoutSeconds: settings.adminIdleTimeoutSeconds,
      sessionMaxSeconds: settings.adminSessionMaxSeconds,
      stepUpSeconds: settings.secretStepUpSeconds,
    },
  })
}

/**
 * POST /api/admin-auth/step-up — xác thực lại Admin Secret Key trước thao tác
 * cực kỳ nhạy cảm (xoay vòng / thu hồi khoá, đổi cấu hình bảo mật, thu hồi phiên).
 */
export async function handleAdminStepUp(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx)
  if (!guarded.ok) return guarded.response

  const body = await readJson<Record<string, unknown>>(ctx.request)
  const secretKey = stringField(body, 'secretKey', 120)
  const settings = guarded.settings
  const email = guarded.session.email
  const agent = ctx.request.headers.get('user-agent')

  const lockout = await lockoutState(ctx.env, 'admin', email, ctx.ip, settings)
  if (lockout.locked) {
    return errorResponse('locked', { message: 'too_many_attempts', retryAfter: lockout.retryAfter })
  }

  const secret = await verifySecretKey(ctx.env, secretKey)
  if (!secret.ok) {
    await recordAttempt(ctx.env, 'admin', { email, ip: ctx.ip, success: false, reason: 'bad_secret' })
    await auditEvent(ctx, {
      actorType: 'admin',
      actorId: guarded.session.userId,
      actorEmail: email,
      actorRole: guarded.session.role,
      category: 'security',
      action: 'admin.step_up.rejected',
      severity: 'critical',
      ip: ctx.ip,
      userAgent: agent,
      metadata: { reason: secret.reason },
    })
    return errorResponse('invalid_credentials', ADMIN_GENERIC_ERROR)
  }

  const verifiedAt = await touchAdminStepUp(ctx.env, guarded.session.sessionId)
  await auditEvent(ctx, {
    actorType: 'admin',
    actorId: guarded.session.userId,
    actorEmail: email,
    actorRole: guarded.session.role,
    category: 'security',
    action: 'admin.step_up',
    ip: ctx.ip,
    userAgent: agent,
  })
  return jsonResponse({ verifiedAt, validUntil: verifiedAt + settings.secretStepUpSeconds })
}

/**
 * POST /api/admin-auth/bootstrap — khởi tạo Super Admin đầu tiên.
 * Yêu cầu Worker secret BOOTSTRAP_TOKEN, chỉ chạy được khi CHƯA có quản trị nào,
 * và Secret Key do người vận hành tự sinh bằng CSPRNG rồi gửi vào đúng một lần.
 */
export async function handleAdminBootstrap(ctx: RouteContext): Promise<Response> {
  const expected = ctx.env.BOOTSTRAP_TOKEN
  if (!expected || expected.length < 16) return errorResponse('bootstrap_disabled', { message: 'bootstrap_not_configured' })
  const provided = ctx.request.headers.get('x-bootstrap-token') ?? ''
  if (!timingSafeEqual(provided, expected)) return errorResponse('forbidden', { message: 'bootstrap_token_invalid' })
  if (!getPepper(ctx.env)) return errorResponse('secret_not_configured', { message: 'admin_key_pepper_missing' })
  if ((await countAdmins(ctx.env)) > 0) return errorResponse('bootstrap_completed')

  const body = await readJson<Record<string, unknown>>(ctx.request)
  if (!body) return errorResponse('bad_request')

  const email = stringField(body, 'email', 254)
  const password = typeof body.password === 'string' ? body.password : ''
  const displayName = stringField(body, 'displayName', 80) || 'Super Admin'
  const secretKey = stringField(body, 'secretKey', 120)

  if (!isValidEmail(email)) return errorResponse('bad_request', { message: 'invalid_email' })
  if (password.length < 12 || !/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) {
    return errorResponse('bad_request', { message: 'password_too_weak' })
  }
  if (!isValidAdminSecretKeyFormat(secretKey)) return errorResponse('bad_request', { message: 'invalid_secret_key' })

  const sensitiveValues = [expected, provided, password, secretKey, ctx.env.ADMIN_KEY_PEPPER ?? '']
  let recoveryCode = ''
  let stage = 'load_security_settings'
  try {
    const settings = await loadSecuritySettings(ctx.env)
    stage = 'generate_recovery_code'
    recoveryCode = generateRecoveryCode()
    sensitiveValues.push(recoveryCode)
    stage = 'generate_user_id'
    const userId = `usr_${generateToken(12)}`
    stage = 'prepare_admin_credential'
    const preparedCredential = await prepareCredential(ctx.env, {
      secret: secretKey,
      label: 'bootstrap',
      createdBy: userId,
    })
    stage = 'hash_password_pbkdf2_sha256'
    const passwordHash = await hashPassword(password, settings.passwordIterations)
    stage = 'hash_recovery_code_sha256'
    const recoveryCodeHash = await sha256Hex(recoveryCode.trim().toUpperCase())
    stage = 'persist_user_role_credential_transaction'
    let user
    try {
      user = await createBootstrapAdmin(ctx.env, {
        id: userId,
        email,
        displayName,
        passwordHash,
        recoveryCodeHash,
        credentialInsert: preparedCredential.insert,
      })
    } catch (batchError) {
      // Preserve the original transaction error if the concurrency recheck also fails.
      try {
        if ((await countAdmins(ctx.env)) > 0) return errorResponse('bootstrap_completed')
      } catch (recheckError) {
        logBootstrapFailure('recheck_concurrent_bootstrap', recheckError, sensitiveValues)
      }
      throw batchError
    }
    const credential = preparedCredential.credential

    stage = 'write_audit_event'
    await auditEvent(ctx, {
      actorType: 'system',
      actorId: user.id,
      actorEmail: user.email,
      actorRole: 'SUPER_ADMIN',
      category: 'security',
      action: 'admin.bootstrap.completed',
      severity: 'critical',
      ip: ctx.ip,
      userAgent: ctx.request.headers.get('user-agent'),
      targetType: 'user',
      targetId: user.id,
      metadata: { credentialFingerprint: credential.key_fingerprint },
    })

    stage = 'build_success_response'
    // Secret Key KHÔNG bao giờ được trả lại trong phản hồi.
    return jsonResponse({
      ok: true,
      admin: { id: user.id, email: user.email, role: 'SUPER_ADMIN' },
      credential: { id: credential.id, fingerprint: credential.key_fingerprint, createdAt: credential.created_at },
      recoveryCode,
    }, { status: 201 })
  } catch (error) {
    logBootstrapFailure(stage, error, sensitiveValues)
    throw error
  }
}
