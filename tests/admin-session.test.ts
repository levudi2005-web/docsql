import test from 'node:test'
import assert from 'node:assert/strict'
import { ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_SECRET, bootstrapSuperAdmin, createSuite, loginAdmin } from './helpers.ts'
import { cookieValue, TestClient } from './client.ts'

test('8. Admin bị khoá tạm thời sau nhiều lần thử sai', async () => {
  const { env } = createSuite()
  await bootstrapSuperAdmin(env)

  const attacker = new TestClient(env, '203.0.113.9')
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await attacker.post('/api/admin-auth/login', {
      email: ADMIN_EMAIL,
      password: 'WrongAdminPassword1',
      secretKey: ADMIN_SECRET,
    })
    assert.equal(response.status, 401)
  }

  // Lần thứ 6: kể cả đúng cả ba thông tin vẫn bị chặn.
  const blocked = await attacker.post('/api/admin-auth/login', {
    email: ADMIN_EMAIL,
    password: ADMIN_PASSWORD,
    secretKey: ADMIN_SECRET,
  })
  assert.equal(blocked.status, 429)
  assert.equal(blocked.body.error.code, 'locked')
  assert.ok(Number(blocked.body.retryAfter) > 0, 'phải trả về thời gian còn bị khoá')

  const audit = await env.DB.prepare("SELECT COUNT(*) AS total FROM audit_logs WHERE action = 'admin.login.locked'")
    .first<{ total: number }>()
  assert.ok(Number(audit?.total) > 0, 'phải ghi audit khi khoá')
})

test('8b. Phát hiện dò Secret Key ⇒ khoá tạm thời nhanh hơn', async () => {
  const { env } = createSuite()
  await bootstrapSuperAdmin(env)

  const prober = new TestClient(env, '203.0.113.10')
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const response = await prober.post('/api/admin-auth/login', {
      email: ADMIN_EMAIL,
      password: ADMIN_PASSWORD,
      secretKey: `ADM-1111-1111-1111-1111-1111-1111-1111-111${attempt}`,
    })
    assert.equal(response.status, 401)
  }

  const blocked = await prober.post('/api/admin-auth/login', {
    email: ADMIN_EMAIL,
    password: ADMIN_PASSWORD,
    secretKey: ADMIN_SECRET,
  })
  assert.equal(blocked.status, 429, '3 lần sai khoá là đủ để khoá tạm thời')

  const rejected = await env.DB.prepare("SELECT COUNT(*) AS total FROM audit_logs WHERE action = 'admin.secret_key.rejected'")
    .first<{ total: number }>()
  assert.ok(Number(rejected?.total) >= 3, 'mỗi lần sai khoá là một sự kiện bảo mật')
})

test('9. Admin Session hết hạn sau 15 phút không hoạt động', async () => {
  const { env } = createSuite()
  await bootstrapSuperAdmin(env)
  const { client } = await loginAdmin(env, ADMIN_SECRET)
  assert.equal((await client.get('/api/admin-auth/me')).status, 200)

  const row = await env.DB.prepare('SELECT created_at, idle_expires_at FROM admin_sessions')
    .first<{ created_at: number; idle_expires_at: number }>()
  assert.ok(row, 'phải có bản ghi phiên')
  assert.equal(row.idle_expires_at - row.created_at, 900, 'idle timeout mặc định là 15 phút')

  await env.DB.prepare('UPDATE admin_sessions SET idle_expires_at = ?').bind(row.created_at - 1).run()
  const expired = await client.get('/api/admin-auth/me')
  assert.equal(expired.status, 401)
  assert.equal(expired.body.error.code, 'unauthenticated')
})

test('9b. Hoạt động liên tục thì gia hạn idle, nhưng không vượt trần tuyệt đối', async () => {
  const { env } = createSuite()
  await bootstrapSuperAdmin(env)
  const { client } = await loginAdmin(env, ADMIN_SECRET)

  const before = await env.DB.prepare('SELECT created_at, expires_at, idle_expires_at FROM admin_sessions')
    .first<{ created_at: number; expires_at: number; idle_expires_at: number }>()
  await client.get('/api/admin-auth/me')
  const after = await env.DB.prepare('SELECT idle_expires_at, expires_at FROM admin_sessions')
    .first<{ idle_expires_at: number; expires_at: number }>()
  assert.ok(before)
  assert.ok(after)

  assert.ok(after.idle_expires_at >= before.idle_expires_at, 'idle phải được gia hạn khi có hoạt động')
  assert.ok(after.idle_expires_at <= before.expires_at, 'idle không vượt quá trần tuyệt đối')
  assert.ok(before.expires_at - before.created_at <= 28_800, 'trần tuyệt đối 8 giờ')
})

test('10. Đăng xuất thu hồi Session (cookie cũ phát lại vẫn bị chặn)', async () => {
  const { env } = createSuite()
  await bootstrapSuperAdmin(env)
  const { client, response } = await loginAdmin(env, ADMIN_SECRET)
  const stolen = cookieValue(response, 'docsql_admin_session')

  const logout = await client.post('/api/admin-auth/logout')
  assert.equal(logout.status, 200)
  assert.equal((await client.get('/api/admin-auth/me')).status, 401)

  const replay = new TestClient(env, '203.0.113.77')
  replay.cookies.set('docsql_admin_session', stolen)
  const replayed = await replay.get('/api/admin-auth/me')
  assert.equal(replayed.status, 401, 'phiên đã thu hồi trong D1 nên cookie cũ vô hiệu')

  const row = await env.DB.prepare('SELECT revoked_at, revoked_reason FROM admin_sessions')
    .first<{ revoked_at: number | null; revoked_reason: string | null }>()
  assert.ok(row?.revoked_at)
  assert.equal(row?.revoked_reason, 'logout')
})

test('10b. Yêu cầu ghi thiếu CSRF token bị từ chối', async () => {
  const { env } = createSuite()
  await bootstrapSuperAdmin(env)
  const { client } = await loginAdmin(env, ADMIN_SECRET)
  client.cookies.delete('docsql_admin_csrf')

  const withoutToken = await client.post('/api/admin/sessions/revoke-all', { keepCurrent: true })
  assert.equal(withoutToken.status, 403)
  assert.equal(withoutToken.body.error.code, 'csrf_failed')

  const wrongToken = await client.post('/api/admin-auth/logout', {}, { 'x-csrf-token': 'not-the-right-token' })
  assert.equal(wrongToken.status, 403)
})

test('10c. Yêu cầu ghi từ origin khác bị chặn', async () => {
  const { env } = createSuite()
  await bootstrapSuperAdmin(env)
  const { client } = await loginAdmin(env, ADMIN_SECRET)

  const response = await client.post('/api/admin/sessions/revoke-all', {}, { origin: 'https://evil.example' })
  assert.equal(response.status, 403)
  assert.equal(response.body.error.code, 'csrf_failed')
})
