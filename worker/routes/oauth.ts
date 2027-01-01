import type { RouteContext } from '../types.ts'
import { auditEvent } from '../lib/audit.ts'
import { generateRecoveryCode, generateToken, hashPassword, sha256Hex, timingSafeEqual } from '../lib/crypto.ts'
import { appendCookies, errorResponse, isSecureRequest, jsonResponse, parseCookies, serializeCookie } from '../lib/http.ts'
import {
  OAUTH_STATE_COOKIE,
  OAUTH_STATE_TTL_SECONDS,
  buildAuthorizeUrl,
  exchangeOAuthCode,
  fetchOAuthProfile,
  listOAuthProviders,
  oauthCredentials,
  oauthExpiry,
  oauthProvider,
  oauthRedirectUri,
  pkceChallenge,
} from '../lib/oauth.ts'
import { recordAttempt } from '../lib/ratelimit.ts'
import { loadSecuritySettings } from '../lib/settings.ts'
import { createUserSession, csrfMatches, readUserSession, sessionCookies } from '../lib/sessions.ts'
import {
  consumeOAuthState,
  createOAuthState,
  findOAuthIdentity,
  linkOAuthIdentity,
  pruneOAuthStates,
  touchOAuthIdentityLogin,
  unlinkOAuthIdentity,
} from '../repo/oauth.ts'
import { createUser, findUserByEmail, findUserById, touchLastLogin } from '../repo/users.ts'
import { normalizeRecoveryCode } from './auth.ts'

/**
 * Đăng nhập liên kết (OAuth 2.0 Authorization Code + PKCE S256).
 *
 * Ba lớp chống giả mạo:
 *  1. `state` ngẫu nhiên, chỉ lưu bản băm trong D1, dùng một lần, hết hạn 10 phút.
 *  2. Cookie `docsql_oauth_state` (HttpOnly, SameSite=Lax) ghép lượt uỷ quyền với
 *     đúng trình duyệt đã bắt đầu nó → chặn login-CSRF.
 *  3. PKCE: `code_verifier` chỉ nằm ở server, `code_challenge` gửi cho provider.
 *
 * Khi chưa cấu hình client id/secret, mọi entry point trả `not_configured` và
 * giao diện ẩn nút — hệ thống không tạo credential giả.
 */

const STATE_COOKIE_PATH = '/api/auth/oauth'

/** Chỉ chấp nhận đường dẫn nội bộ, chống open-redirect (`//evil.com`, `https://…`). */
function safeRedirect(value: string | null, fallback = '/'): string {
  const raw = (value ?? '').trim()
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return fallback
  return raw.slice(0, 120)
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function stateCookie(value: string, secure: boolean, maxAge: number): string {
  return serializeCookie(OAUTH_STATE_COOKIE, value, {
    maxAge,
    path: STATE_COOKIE_PATH,
    httpOnly: true,
    secure,
    sameSite: 'Lax',
  })
}

function errorRedirect(target: string, reason: string): Response {
  const url = new URL(target, 'http://localhost')
  url.searchParams.set('oauth_error', reason)
  const location = `${url.pathname}${url.search}`
  return new Response(null, {
    status: 302,
    headers: { location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
  })
}

/** Trang trung gian hiển thị mã khôi phục đúng một lần cho tài khoản mới. */
function recoveryPage(recoveryCode: string, redirectTo: string, providerLabel: string): Response {
  const safeTarget = safeRedirect(redirectTo)
  const html = `<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>USaD SQL Studio — Đăng nhập thành công</title></head>
<body style="margin:0;font-family:system-ui,Segoe UI,Roboto,sans-serif;background:#0b1220;color:#e6edf7;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:20px">
<main style="max-width:520px;width:100%;background:#111c2f;border:1px solid #22304a;border-radius:16px;padding:24px">
<h1 style="font-size:18px;margin:0 0 8px">Đăng nhập bằng ${escapeHtml(providerLabel)} thành công</h1>
<p style="font-size:14px;line-height:1.6;color:#a9bad3;margin:0 0 16px">Tài khoản USaD SQL Studio đã được tạo. Hãy lưu <strong>mã khôi phục</strong> bên dưới — mã chỉ hiển thị một lần và dùng để đặt lại mật khẩu.</p>
<pre style="font-size:15px;letter-spacing:1px;background:#0b1220;border:1px dashed #2f4368;border-radius:10px;padding:14px;overflow-wrap:anywhere;white-space:pre-wrap;margin:0 0 16px">${escapeHtml(recoveryCode)}</pre>
<a href="${escapeHtml(safeTarget)}" style="display:inline-block;background:#2f7cf6;color:#fff;text-decoration:none;font-weight:600;font-size:14px;padding:10px 16px;border-radius:10px">Tiếp tục vào SQL Studio</a>
</main></body></html>`
  return new Response(html, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'DENY',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; frame-ancestors 'none'",
    },
  })
}

/** GET /api/auth/oauth/providers — cho giao diện biết nút nào đã sẵn sàng. */
export async function handleOAuthProviders(ctx: RouteContext): Promise<Response> {
  const providers = listOAuthProviders(ctx.env)
  return jsonResponse({
    providers,
    anyConfigured: providers.some((provider) => provider.configured),
    note: providers.some((provider) => provider.configured)
      ? null
      : 'oauth_not_configured',
  })
}

/** GET /api/auth/oauth/:provider/start — đổi hướng tới trang đồng ý của provider. */
export async function handleOAuthStart(ctx: RouteContext): Promise<Response> {
  const info = oauthProvider(ctx.params.provider)
  if (!info) return errorResponse('not_found', { message: 'provider_unknown' })

  const redirectTo = safeRedirect(ctx.url.searchParams.get('redirect'))
  const credentials = oauthCredentials(ctx.env, info)
  if (!credentials) return errorRedirect(redirectTo, 'not_configured')

  const secure = isSecureRequest(ctx.url)
  const state = generateToken(24)
  const codeVerifier = info.usesPkce ? generateToken(32) : null
  const codeChallenge = codeVerifier ? await pkceChallenge(codeVerifier) : undefined

  // Chế độ liên kết: chỉ khi đã có phiên User hợp lệ (backend tự xác minh).
  let linkUserId: string | null = null
  if (ctx.url.searchParams.get('link') === '1') {
    const session = await readUserSession(ctx.env, ctx.request)
    if (!session) return errorRedirect(redirectTo, 'login_required')
    linkUserId = session.userId
  }

  await createOAuthState(ctx.env, {
    stateHash: await sha256Hex(state),
    provider: info.id,
    codeVerifier,
    redirectTo,
    linkUserId,
    expiresAt: oauthExpiry(),
  })
  if (ctx.ctx?.waitUntil) ctx.ctx.waitUntil(pruneOAuthStates(ctx.env))

  const location = buildAuthorizeUrl(info, credentials, {
    redirectUri: oauthRedirectUri(ctx.env, ctx.url, info),
    state,
    codeChallenge,
  })
  return new Response(null, {
    status: 302,
    headers: {
      location,
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'set-cookie': stateCookie(state, secure, OAUTH_STATE_TTL_SECONDS),
    },
  })
}

/** GET /api/auth/oauth/:provider/callback — đổi code, liên kết/tạo tài khoản, mở phiên. */
export async function handleOAuthCallback(ctx: RouteContext): Promise<Response> {
  const info = oauthProvider(ctx.params.provider)
  if (!info) return errorResponse('not_found', { message: 'provider_unknown' })

  const secure = isSecureRequest(ctx.url)
  const clearState = () => stateCookie('', secure, 0)
  const withCleared = (response: Response) => appendCookies(response, [clearState()])

  const credentials = oauthCredentials(ctx.env, info)
  if (!credentials) return withCleared(errorRedirect('/', 'not_configured'))

  const params = ctx.url.searchParams
  const code = params.get('code') ?? ''
  const state = params.get('state') ?? ''
  if (params.get('error') || !code || !state) {
    await auditEvent(ctx, {
      actorType: 'anonymous',
      category: 'auth',
      action: 'oauth.callback.denied',
      severity: 'warning',
      ip: ctx.ip,
      userAgent: ctx.request.headers.get('user-agent'),
      metadata: { provider: info.id, reason: params.get('error') ?? 'missing_params' },
    })
    return withCleared(errorRedirect('/', 'provider_denied'))
  }

  // Lớp 2: cookie state phải khớp tham số state (chống login-CSRF).
  const cookieState = parseCookies(ctx.request.headers.get('cookie'))[OAUTH_STATE_COOKIE] ?? ''
  if (!cookieState || !timingSafeEqual(cookieState, state)) {
    return withCleared(errorRedirect('/', 'state_mismatch'))
  }

  // Lớp 1: state dùng một lần, lưu băm trong D1, có hạn.
  const stateRow = await consumeOAuthState(ctx.env, await sha256Hex(state), info.id)
  if (!stateRow) return withCleared(errorRedirect('/', 'state_expired'))
  const redirectTo = safeRedirect(stateRow.redirect_to)

  const accessToken = await exchangeOAuthCode(info, credentials, {
    code,
    redirectUri: oauthRedirectUri(ctx.env, ctx.url, info),
    codeVerifier: stateRow.code_verifier ?? undefined,
  })
  if (!accessToken) return withCleared(errorRedirect(redirectTo, 'token_exchange_failed'))

  const profile = await fetchOAuthProfile(info, accessToken)
  if (!profile) return withCleared(errorRedirect(redirectTo, 'profile_unavailable'))
  if (!profile.email || !profile.emailVerified) {
    return withCleared(errorRedirect(redirectTo, 'email_unverified'))
  }

  const agent = ctx.request.headers.get('user-agent')
  const identity = await findOAuthIdentity(ctx.env, info.id, profile.accountId)

  // Chế độ liên kết: gắn provider vào tài khoản đang đăng nhập, không đổi phiên.
  if (stateRow.link_user_id) {
    const session = await readUserSession(ctx.env, ctx.request)
    if (!session || session.userId !== stateRow.link_user_id) {
      return withCleared(errorRedirect(redirectTo, 'session_mismatch'))
    }
    if (identity && identity.user_id !== session.userId) {
      return withCleared(errorRedirect(redirectTo, 'identity_taken'))
    }
    await linkOAuthIdentity(ctx.env, {
      id: identity?.id ?? `oid_${generateToken(12)}`,
      userId: session.userId,
      provider: info.id,
      accountId: profile.accountId,
      email: profile.email,
      displayName: profile.displayName,
    })
    await auditEvent(ctx, {
      actorType: 'user',
      actorId: session.userId,
      actorEmail: session.email,
      category: 'auth',
      action: 'oauth.linked',
      ip: ctx.ip,
      userAgent: agent,
      targetType: 'user',
      targetId: session.userId,
      metadata: { provider: info.id },
    })
    const url = new URL(redirectTo, 'http://localhost')
    url.searchParams.set('oauth', 'linked')
    url.searchParams.set('provider', info.id)
    const response = new Response(null, {
      status: 302,
      headers: {
        location: `${url.pathname}${url.search}`,
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      },
    })
    return withCleared(response)
  }

  // Đăng nhập: tìm tài khoản theo liên kết trước, sau đó theo email đã xác thực.
  let user = identity ? await findUserById(ctx.env, identity.user_id) : null
  let created = false
  let recoveryCode: string | null = null

  if (!user) {
    const existing = await findUserByEmail(ctx.env, profile.email)
    if (existing) {
      user = existing
      await auditEvent(ctx, {
        actorType: 'anonymous',
        actorEmail: existing.email,
        category: 'auth',
        action: 'oauth.linked_by_email',
        severity: 'notice',
        ip: ctx.ip,
        userAgent: agent,
        targetType: 'user',
        targetId: existing.id,
        metadata: { provider: info.id },
      })
    } else {
      recoveryCode = generateRecoveryCode()
      const settings = await loadSecuritySettings(ctx.env)
      user = await createUser(ctx.env, {
        email: profile.email,
        displayName: profile.displayName.slice(0, 80) || 'Thành viên',
        // Mật khẩu ngẫu nhiên không ai biết: chỉ đăng nhập qua provider hoặc mã khôi phục.
        passwordHash: await hashPassword(generateToken(32), settings.passwordIterations),
        recoveryCodeHash: await sha256Hex(normalizeRecoveryCode(recoveryCode)),
        roles: ['USER'],
      })
      created = true
    }
    await linkOAuthIdentity(ctx.env, {
      id: `oid_${generateToken(12)}`,
      userId: user.id,
      provider: info.id,
      accountId: profile.accountId,
      email: profile.email,
      displayName: profile.displayName,
    })
  }

  if (user.status !== 'active') {
    await recordAttempt(ctx.env, 'user', { email: user.email_normalized, ip: ctx.ip, success: false, reason: 'suspended' })
    return withCleared(errorRedirect(redirectTo, 'account_suspended'))
  }

  if (identity) await touchOAuthIdentityLogin(ctx.env, identity.id)
  const settings = await loadSecuritySettings(ctx.env)
  const session = await createUserSession(ctx.env, user.id, ctx.request, ctx.ip, settings)
  await touchLastLogin(ctx.env, user.id)
  await recordAttempt(ctx.env, 'user', { email: user.email_normalized, ip: ctx.ip, success: true, reason: `oauth_${info.id}` })
  await auditEvent(ctx, {
    actorType: 'user',
    actorId: user.id,
    actorEmail: user.email,
    category: 'auth',
    action: created ? 'user.register.oauth' : 'user.login.oauth',
    ip: ctx.ip,
    userAgent: agent,
    targetType: 'user',
    targetId: user.id,
    metadata: { provider: info.id },
  })

  const cookies = [...sessionCookies('user', session.token, session.csrfToken, session.maxAge, secure), clearState()]

  if (created && recoveryCode) {
    return appendCookies(recoveryPage(recoveryCode, redirectTo, info.label), cookies)
  }

  const url = new URL(redirectTo, 'http://localhost')
  url.searchParams.set('oauth', 'ok')
  url.searchParams.set('provider', info.id)
  const response = new Response(null, {
    status: 302,
    headers: {
      location: `${url.pathname}${url.search}`,
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
    },
  })
  return appendCookies(response, cookies)
}

/** GET /api/auth/oauth/identities — các provider đã liên kết với tài khoản hiện tại. */
export async function handleOAuthIdentities(ctx: RouteContext): Promise<Response> {
  const session = await readUserSession(ctx.env, ctx.request)
  if (!session) return errorResponse('unauthenticated')
  const rows = await ctx.env.DB.prepare(
    'SELECT provider, email, display_name, linked_at, last_login_at FROM oauth_identities WHERE user_id = ?',
  ).bind(session.userId).all<{
    provider: string
    email: string | null
    display_name: string | null
    linked_at: number
    last_login_at: number | null
  }>()
  return jsonResponse({
    identities: rows.results.map((row) => ({
      provider: row.provider,
      email: row.email,
      displayName: row.display_name,
      linkedAt: row.linked_at,
      lastLoginAt: row.last_login_at,
    })),
    providers: listOAuthProviders(ctx.env),
  })
}

/** DELETE /api/auth/oauth/identities/:provider — bỏ liên kết provider khỏi tài khoản. */
export async function handleOAuthUnlink(ctx: RouteContext): Promise<Response> {
  const session = await readUserSession(ctx.env, ctx.request)
  if (!session) return errorResponse('unauthenticated')
  if (!(await csrfMatches(ctx.request, session.csrfHash))) return errorResponse('csrf_failed')

  const removed = await unlinkOAuthIdentity(ctx.env, session.userId, ctx.params.provider)
  if (!removed) return errorResponse('not_found')
  await auditEvent(ctx, {
    actorType: 'user',
    actorId: session.userId,
    actorEmail: session.email,
    category: 'auth',
    action: 'oauth.unlinked',
    ip: ctx.ip,
    targetType: 'user',
    targetId: session.userId,
    metadata: { provider: ctx.params.provider },
  })
  return jsonResponse({ ok: true })
}
