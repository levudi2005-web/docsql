import test from 'node:test'
import assert from 'node:assert/strict'
import { createSuite, registerUser } from './helpers.ts'
import { TestClient } from './client.ts'
import type { Env } from '../worker/types.ts'

/** Chặn mạng cho provider OAuth: trả token + hồ sơ giả lập, ghi lại body đã gửi. */
const realFetch = globalThis.fetch

type ProviderStub = {
  token?: { status?: number; body: unknown }
  profile?: { status?: number; body: unknown }
  emails?: { status?: number; body: unknown }
}

function stubProvider(
  stub: ProviderStub,
  captured: { tokenBodies: string[]; calls: string[] } = { tokenBodies: [], calls: [] },
) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    captured.calls.push(url)
    if (url.includes('oauth2.googleapis.com/token') || url.includes('/oauth/token') || url.includes('/access_token')) {
      captured.tokenBodies.push(String(init?.body ?? ''))
      const reply = stub.token ?? { body: { access_token: 'oauth-access-token' } }
      return new Response(JSON.stringify(reply.body), {
        status: reply.status ?? 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (url.includes('/user/emails')) {
      const reply = stub.emails ?? { body: [] }
      return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 })
    }
    const reply = stub.profile ?? { body: {} }
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 })
  }) as typeof fetch
  return captured
}

function restoreFetch(): void {
  globalThis.fetch = realFetch
}

const GOOGLE_ENV: Partial<Env> = {
  GOOGLE_CLIENT_ID: 'google-client-id-test',
  GOOGLE_CLIENT_SECRET: 'google-client-secret-test',
}

const GOOGLE_PROFILE = {
  sub: 'google-sub-123',
  email: 'oauth-user@example.com',
  email_verified: true,
  name: 'Oauth User',
}

test('OA 1. Chưa cấu hình credential ⇒ mọi provider báo configured:false và không tạo credential giả', async () => {
  const { env } = createSuite()
  const client = new TestClient(env)

  const providers = await client.get('/api/auth/oauth/providers')
  assert.equal(providers.status, 200)
  assert.equal(providers.body.providers.length, 4)
  assert.deepEqual(
    providers.body.providers.map((p: { id: string }) => p.id).sort(),
    ['discord', 'facebook', 'github', 'google'],
  )
  for (const provider of providers.body.providers) {
    assert.equal(provider.configured, false, `${provider.id} phải là chưa cấu hình`)
    assert.ok(provider.label)
  }
  assert.equal(providers.body.anyConfigured, false)
  assert.equal(providers.body.note, 'oauth_not_configured')

  // Bấm đăng nhập khi chưa cấu hình ⇒ quay lại giao diện kèm mã lỗi rõ ràng.
  const started = await client.get('/api/auth/oauth/google/start')
  assert.equal(started.status, 302)
  assert.equal(started.raw.headers.get('location'), '/?oauth_error=not_configured')

  const startGithub = await client.get('/api/auth/oauth/github/start?redirect=/app')
  assert.equal(startGithub.status, 302)
  assert.equal(startGithub.raw.headers.get('location'), '/app?oauth_error=not_configured')

  // Không có state nào được tạo trong DB khi chưa cấu hình.
  const states = await env.DB.prepare('SELECT COUNT(*) AS total FROM oauth_states').first<{ total: number }>()
  assert.equal(Number(states?.total), 0)

  const unknown = await client.get('/api/auth/oauth/myspace/start')
  assert.equal(unknown.status, 404)
  assert.equal(unknown.body.error.message, 'provider_unknown')
})

test('OA 2. Có client id + secret ⇒ provider sẵn sàng, start tạo state + PKCE và cookie HttpOnly', async () => {
  const { env } = createSuite(GOOGLE_ENV)
  const client = new TestClient(env)

  const providers = await client.get('/api/auth/oauth/providers')
  const google = providers.body.providers.find((p: { id: string }) => p.id === 'google')
  assert.equal(google.configured, true)
  assert.equal(providers.body.anyConfigured, true)
  assert.equal(providers.body.note, null)
  // Provider chưa có credential vẫn phải báo chưa sẵn sàng.
  const github = providers.body.providers.find((p: { id: string }) => p.id === 'github')
  assert.equal(github.configured, false)

  const started = await client.get('/api/auth/oauth/google/start?redirect=/studio')
  assert.equal(started.status, 302)
  const location = new URL(String(started.raw.headers.get('location')))
  assert.equal(location.origin + location.pathname, 'https://accounts.google.com/o/oauth2/v2/auth')
  assert.equal(location.searchParams.get('client_id'), 'google-client-id-test')
  assert.equal(location.searchParams.get('response_type'), 'code')
  assert.equal(location.searchParams.get('scope'), 'openid email profile')
  assert.equal(location.searchParams.get('code_challenge_method'), 'S256')
  assert.ok((location.searchParams.get('code_challenge') ?? '').length >= 40)
  assert.ok((location.searchParams.get('state') ?? '').length >= 20)
  assert.equal(location.searchParams.get('redirect_uri'), 'https://studio.test/api/auth/oauth/google/callback')

  const setCookie = String(started.raw.headers.get('set-cookie'))
  assert.match(setCookie, /^docsql_oauth_state=/)
  assert.match(setCookie, /HttpOnly/)
  assert.match(setCookie, /SameSite=Lax/)
  assert.match(setCookie, /Path=\/api\/auth\/oauth/)

  // State chỉ lưu bản băm, kèm verifier PKCE ở server — không lộ ra client.
  const state = location.searchParams.get('state') ?? ''
  const row = await env.DB.prepare('SELECT state_hash, provider, code_verifier, redirect_to FROM oauth_states')
    .first<{ state_hash: string; provider: string; code_verifier: string; redirect_to: string }>()
  assert.ok(row)
  assert.equal(row?.provider, 'google')
  assert.notEqual(row?.state_hash, state, 'DB không lưu state thô')
  assert.equal(String(row?.state_hash).length, 64)
  assert.equal(row?.redirect_to, '/studio')
  assert.ok(String(row?.code_verifier).length >= 32)
  assert.ok(
    !String(started.raw.headers.get('location')).includes(String(row?.code_verifier)),
    'code_verifier không bao giờ được gửi cho provider',
  )
})

test('OA 3. Luồng đầy đủ: đổi code + PKCE, tạo tài khoản mới, mở phiên và hiện mã khôi phục một lần', async () => {
  const { env } = createSuite(GOOGLE_ENV)
  const client = new TestClient(env)

  const started = await client.get('/api/auth/oauth/google/start?redirect=/studio')
  const state = new URL(String(started.raw.headers.get('location'))).searchParams.get('state') ?? ''
  const stored = await env.DB.prepare('SELECT code_verifier FROM oauth_states').first<{ code_verifier: string }>()

  const captured = stubProvider({ profile: { body: GOOGLE_PROFILE } })
  let callback
  try {
    callback = await client.get(`/api/auth/oauth/google/callback?code=auth-code-123&state=${state}`)
  } finally {
    restoreFetch()
  }

  assert.equal(callback.status, 200, JSON.stringify(callback.body))
  assert.match(String(callback.raw.headers.get('content-type')), /text\/html/)
  assert.match(String(callback.raw.headers.get('content-security-policy')), /frame-ancestors 'none'/)

  // Token request phải gửi đúng code + redirect_uri + code_verifier (PKCE).
  const tokenBody = new URLSearchParams(captured.tokenBodies[0] ?? '')
  assert.equal(tokenBody.get('grant_type'), 'authorization_code')
  assert.equal(tokenBody.get('code'), 'auth-code-123')
  assert.equal(tokenBody.get('client_id'), 'google-client-id-test')
  assert.equal(tokenBody.get('client_secret'), 'google-client-secret-test')
  assert.equal(tokenBody.get('redirect_uri'), 'https://studio.test/api/auth/oauth/google/callback')
  assert.equal(tokenBody.get('code_verifier'), String(stored?.code_verifier))
  assert.ok(captured.calls.some((url) => url.includes('openidconnect.googleapis.com/v1/userinfo')))

  // Trang kết quả hiển thị mã khôi phục đúng một lần.
  const html = String(callback.body.raw ?? '')
  const match = html.match(/<pre[^>]*>([^<]+)<\/pre>/)
  assert.ok(match?.[1], 'phải có mã khôi phục')
  const recoveryCode = match?.[1] ?? ''
  assert.ok(recoveryCode.length >= 12)
  assert.match(html, /oauth|\/studio|SQL Studio/)
  assert.match(html, /\/studio/, 'liên kết tiếp tục phải trỏ về redirect đã yêu cầu')

  // Phiên User được mở, cookie state bị xoá.
  assert.ok(client.cookies.get('docsql_user_session'), 'phải có cookie phiên')
  assert.equal(client.cookies.has('docsql_oauth_state'), false, 'cookie state phải bị xoá sau khi dùng')

  const me = await client.get('/api/auth/me')
  assert.equal(me.status, 200, JSON.stringify(me.body))
  assert.match(JSON.stringify(me.body), /oauth-user@example\.com/)

  // Tài khoản + liên kết + audit được ghi đúng.
  const user = await env.DB.prepare('SELECT id, email, display_name, status, password_hash FROM users WHERE email_normalized = ?')
    .bind('oauth-user@example.com').first<{ id: string; email: string; display_name: string; status: string; password_hash: string }>()
  assert.ok(user?.id)
  assert.equal(user?.status, 'active')
  assert.ok(String(user?.password_hash).length > 20, 'vẫn có mật khẩu (ngẫu nhiên) để khoá tài khoản')
  const identity = await env.DB.prepare('SELECT user_id, provider, provider_account_id, email, display_name FROM oauth_identities')
    .first<{ user_id: string; provider: string; provider_account_id: string; email: string; display_name: string }>()
  assert.equal(identity?.user_id, user?.id)
  assert.equal(identity?.provider, 'google')
  assert.equal(identity?.provider_account_id, 'google-sub-123')
  assert.equal(identity?.display_name, 'Oauth User')

  const audit = await env.DB.prepare("SELECT COUNT(*) AS total FROM audit_logs WHERE action = 'user.register.oauth'")
    .first<{ total: number }>()
  assert.equal(Number(audit?.total), 1)

  // State đã bị tiêu thụ (không dùng lại được).
  const consumed = await env.DB.prepare('SELECT consumed_at FROM oauth_states').first<{ consumed_at: number | null }>()
  assert.ok(consumed?.consumed_at, 'state phải được đánh dấu đã dùng')

  // Mã khôi phục hiển thị phải dùng được thật: đặt mật khẩu rồi đăng nhập bằng mật khẩu.
  const fresh = new TestClient(env)
  const reset = await fresh.post('/api/auth/forgot-password', {
    email: 'oauth-user@example.com',
    recoveryCode,
    newPassword: 'OAuthPassword123',
  })
  assert.equal(reset.status, 200, JSON.stringify(reset.body))
  const login = await fresh.post('/api/auth/login', { email: 'oauth-user@example.com', password: 'OAuthPassword123' })
  assert.equal(login.status, 200, JSON.stringify(login.body))
})

test('OA 4. Callback chặn state giả, state dùng lại, cookie sai và thiếu tham số', async () => {
  const { env } = createSuite(GOOGLE_ENV)
  const client = new TestClient(env)

  const started = await client.get('/api/auth/oauth/google/start')
  const state = new URL(String(started.raw.headers.get('location'))).searchParams.get('state') ?? ''

  // 1) Không có cookie state (kẻ khác dựng link) ⇒ state_mismatch, không gọi provider.
  const attacker = new TestClient(env)
  const noCookie = await attacker.get(`/api/auth/oauth/google/callback?code=abc&state=${state}`)
  assert.equal(noCookie.status, 302)
  assert.equal(noCookie.raw.headers.get('location'), '/?oauth_error=state_mismatch')

  // 2) Cookie state khác giá trị ⇒ state_mismatch.
  const wrongCookie = new TestClient(env)
  wrongCookie.cookies.set('docsql_oauth_state', 'some-other-state')
  const mismatch = await wrongCookie.get(`/api/auth/oauth/google/callback?code=abc&state=${state}`)
  assert.equal(mismatch.raw.headers.get('location'), '/?oauth_error=state_mismatch')

  // 3) Provider huỷ uỷ quyền ⇒ provider_denied.
  const denied = await client.get('/api/auth/oauth/google/callback?error=access_denied&state=' + state)
  assert.equal(denied.status, 302)
  assert.equal(denied.raw.headers.get('location'), '/?oauth_error=provider_denied')

  // 4) Thiếu code ⇒ provider_denied.
  const missing = await client.get(`/api/auth/oauth/google/callback?state=${state}`)
  assert.equal(missing.raw.headers.get('location'), '/?oauth_error=provider_denied')

  // State vẫn còn hiệu lực vì các lượt trên đều bị chặn trước khi tiêu thụ.
  const stillValid = await env.DB.prepare('SELECT consumed_at FROM oauth_states WHERE provider = ?')
    .bind('google').first<{ consumed_at: number | null }>()
  assert.equal(stillValid?.consumed_at, null)

  // 5) Dùng thật một lần rồi phát lại ⇒ state_expired.
  client.cookies.set('docsql_oauth_state', state)
  stubProvider({ profile: { body: GOOGLE_PROFILE } })
  let first
  try {
    first = await client.get(`/api/auth/oauth/google/callback?code=abc&state=${state}`)
  } finally {
    restoreFetch()
  }
  assert.equal(first.status, 200, JSON.stringify(first.body))

  const replay = new TestClient(env)
  replay.cookies.set('docsql_oauth_state', state)
  stubProvider({ profile: { body: GOOGLE_PROFILE } })
  let replayResponse
  try {
    replayResponse = await replay.get(`/api/auth/oauth/google/callback?code=abc&state=${state}`)
  } finally {
    restoreFetch()
  }
  assert.equal(replayResponse.status, 302)
  assert.equal(replayResponse.raw.headers.get('location'), '/?oauth_error=state_expired')

  // 6) Provider chưa cấu hình ⇒ not_configured ngay ở callback.
  const unconfigured = await new TestClient(env).get('/api/auth/oauth/github/callback?code=abc&state=xyz')
  assert.equal(unconfigured.raw.headers.get('location'), '/?oauth_error=not_configured')
})

test('OA 5. Lỗi từ provider được báo rõ, không tạo tài khoản khi email chưa xác thực', async () => {
  const { env } = createSuite(GOOGLE_ENV)

  const startOnce = async () => {
    const client = new TestClient(env)
    const started = await client.get('/api/auth/oauth/google/start')
    const state = new URL(String(started.raw.headers.get('location'))).searchParams.get('state') ?? ''
    return { client, state }
  }

  // Token exchange lỗi ⇒ token_exchange_failed.
  const a = await startOnce()
  stubProvider({ token: { status: 400, body: { error: 'invalid_grant' } }, profile: { body: GOOGLE_PROFILE } })
  let failed
  try {
    failed = await a.client.get(`/api/auth/oauth/google/callback?code=abc&state=${a.state}`)
  } finally {
    restoreFetch()
  }
  assert.equal(failed.raw.headers.get('location'), '/?oauth_error=token_exchange_failed')

  // Hồ sơ không đọc được ⇒ profile_unavailable.
  const b = await startOnce()
  stubProvider({ profile: { status: 500, body: {} } })
  let noProfile
  try {
    noProfile = await b.client.get(`/api/auth/oauth/google/callback?code=abc&state=${b.state}`)
  } finally {
    restoreFetch()
  }
  assert.equal(noProfile.raw.headers.get('location'), '/?oauth_error=profile_unavailable')

  // Email chưa xác thực ⇒ từ chối, không tạo tài khoản.
  const c = await startOnce()
  stubProvider({ profile: { body: { ...GOOGLE_PROFILE, email_verified: false } } })
  let unverified
  try {
    unverified = await c.client.get(`/api/auth/oauth/google/callback?code=abc&state=${c.state}`)
  } finally {
    restoreFetch()
  }
  assert.equal(unverified.raw.headers.get('location'), '/?oauth_error=email_unverified')

  const users = await env.DB.prepare('SELECT COUNT(*) AS total FROM users WHERE email_normalized = ?')
    .bind('oauth-user@example.com').first<{ total: number }>()
  assert.equal(Number(users?.total), 0, 'không có tài khoản nào được tạo khi uỷ quyền thất bại')
  const identities = await env.DB.prepare('SELECT COUNT(*) AS total FROM oauth_identities').first<{ total: number }>()
  assert.equal(Number(identities?.total), 0)
})

test('OA 6. Liên kết provider vào tài khoản đang đăng nhập, xem và bỏ liên kết cần CSRF', async () => {
  const { env } = createSuite(GOOGLE_ENV)
  const user = await registerUser(env, 'link-user@example.com')

  // Chưa đăng nhập mà xin liên kết ⇒ login_required.
  const anonymous = new TestClient(env)
  const needLogin = await anonymous.get('/api/auth/oauth/google/start?link=1')
  assert.equal(needLogin.status, 302)
  assert.equal(needLogin.raw.headers.get('location'), '/?oauth_error=login_required')

  // Chưa liên kết gì: danh sách rỗng nhưng vẫn thấy provider khả dụng.
  const before = await user.client.get('/api/auth/oauth/identities')
  assert.equal(before.status, 200)
  assert.equal(before.body.identities.length, 0)
  assert.equal(before.body.providers.find((p: { id: string }) => p.id === 'google').configured, true)

  const unauth = await new TestClient(env).get('/api/auth/oauth/identities')
  assert.equal(unauth.status, 401)

  // Bắt đầu liên kết khi đang có phiên.
  const started = await user.client.get('/api/auth/oauth/google/start?link=1&redirect=/settings')
  const state = new URL(String(started.raw.headers.get('location'))).searchParams.get('state') ?? ''
  const linked = await env.DB.prepare('SELECT link_user_id FROM oauth_states').first<{ link_user_id: string | null }>()
  assert.ok(linked?.link_user_id, 'state phải ghi nhớ tài khoản đang liên kết')

  stubProvider({ profile: { body: { ...GOOGLE_PROFILE, sub: 'google-sub-link', email: 'link-user@example.com' } } })
  let callback
  try {
    callback = await user.client.get(`/api/auth/oauth/google/callback?code=abc&state=${state}`)
  } finally {
    restoreFetch()
  }
  assert.equal(callback.status, 302)
  assert.equal(callback.raw.headers.get('location'), '/settings?oauth=linked&provider=google')

  const after = await user.client.get('/api/auth/oauth/identities')
  assert.equal(after.body.identities.length, 1)
  assert.equal(after.body.identities[0].provider, 'google')
  assert.equal(after.body.identities[0].email, 'link-user@example.com')
  assert.equal(after.body.identities[0].displayName, 'Oauth User')

  // Liên kết không tạo thêm tài khoản mới.
  const users = await env.DB.prepare('SELECT COUNT(*) AS total FROM users WHERE email_normalized = ?')
    .bind('link-user@example.com').first<{ total: number }>()
  assert.equal(Number(users?.total), 1)

  // Bỏ liên kết khi thiếu/sai CSRF bị chặn.
  const badCsrf = await user.client.request('DELETE', '/api/auth/oauth/identities/google', undefined, {
    'x-csrf-token': 'not-the-token',
  })
  assert.equal(badCsrf.status, 403)
  assert.equal(badCsrf.body.error.code, 'csrf_failed')
  assert.equal((await user.client.get('/api/auth/oauth/identities')).body.identities.length, 1)

  const unlinked = await user.client.delete('/api/auth/oauth/identities/google')
  assert.equal(unlinked.status, 200)
  assert.equal((await user.client.get('/api/auth/oauth/identities')).body.identities.length, 0)

  const again = await user.client.delete('/api/auth/oauth/identities/google')
  assert.equal(again.status, 404)

  const audit = await env.DB.prepare("SELECT COUNT(*) AS total FROM audit_logs WHERE action = 'oauth.unlinked'")
    .first<{ total: number }>()
  assert.equal(Number(audit?.total), 1)
})
