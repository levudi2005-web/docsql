import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  ADMIN_SECRET,
  bootstrapSuperAdmin,
  createSuite,
  loginAdmin,
  registerUser,
} from './helpers.ts'
import { cookieValue, TestClient } from './client.ts'

test('2. Admin đăng nhập thành công khi đủ 3 thông tin (email, mật khẩu, Secret Key)', async () => {
  const { env } = createSuite()
  const boot = await bootstrapSuperAdmin(env)
  assert.equal(boot.response.status, 201)
  assert.equal(boot.response.body.admin.role, 'SUPER_ADMIN')
  assert.equal(boot.response.body.secretKey, undefined, 'bootstrap không bao giờ trả lại Secret Key')

  const { client, response } = await loginAdmin(env, ADMIN_SECRET)
  assert.equal(response.status, 200)
  assert.equal(response.body.admin.email, ADMIN_EMAIL)
  assert.deepEqual(response.body.admin.roles, ['SUPER_ADMIN'])
  assert.equal(response.body.secretKey, undefined, 'phản hồi đăng nhập không chứa Secret Key')

  const sessionCookie = response.cookies.find((item) => item.startsWith('docsql_admin_session=')) ?? ''
  assert.match(sessionCookie, /HttpOnly/)
  assert.match(sessionCookie, /SameSite=Strict/, 'cookie Admin phải SameSite=Strict')
  assert.match(sessionCookie, /Path=\/api/, 'cookie Admin chỉ gửi tới API')
  assert.ok(cookieValue(response, 'docsql_admin_csrf').length > 10)

  const me = await client.get('/api/admin-auth/me')
  assert.equal(me.status, 200)
  assert.equal(me.body.admin.role, 'SUPER_ADMIN')
  assert.equal(me.body.policy.idleTimeoutSeconds, 900, 'Admin Session hết hạn sau 15 phút không hoạt động')

  const overview = await client.get('/api/admin/overview')
  assert.equal(overview.status, 200)
  assert.equal(overview.body.stats.usersTotal, 1)
})

test('bootstrap và Admin login xác minh PBKDF2 210000 vòng', async () => {
  const { env } = createSuite({ PBKDF2_ITERATIONS: '210000' })
  const boot = await bootstrapSuperAdmin(env)
  assert.equal(boot.response.status, 201)

  const stored = await env.DB.prepare('SELECT password_hash FROM users WHERE email_normalized = ?')
    .bind(ADMIN_EMAIL).first<{ password_hash: string }>()
  assert.match(stored?.password_hash ?? '', /^pbkdf2_sha256\$210000\$/)

  const { response } = await loginAdmin(env, ADMIN_SECRET)
  assert.equal(response.status, 200)
})

test('2b. Admin Session dùng cookie riêng, không cấp cookie User', async () => {
  const { env } = createSuite()
  await bootstrapSuperAdmin(env)
  const { response } = await loginAdmin(env, ADMIN_SECRET)

  const cookieNames = response.cookies.map((item) => item.split('=')[0]).sort()
  assert.deepEqual(cookieNames, ['docsql_admin_csrf', 'docsql_admin_session'])
})

test('6. Sai Secret Key bị từ chối dù email và mật khẩu đúng', async () => {
  const { env } = createSuite()
  await bootstrapSuperAdmin(env)

  const { client, response } = await loginAdmin(env, 'ADM-9999-9999-9999-9999-9999-9999-9999-9999')
  assert.equal(response.status, 401)
  assert.equal(response.body.error.code, 'invalid_credentials')
  assert.equal(response.body.error.message, 'admin_credentials_incorrect')
  assert.ok(!client.cookies.has('docsql_admin_session'), 'không được cấp phiên')

  const attempts = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM admin_login_attempts WHERE reason = 'bad_secret'",
  ).first<{ total: number }>()
  assert.equal(Number(attempts?.total), 1, 'lần sai Secret Key phải được ghi nhận')
})

test('7. Sai mật khẩu Admin bị từ chối; tài khoản USER không được đăng nhập Admin', async () => {
  const { env } = createSuite()
  await bootstrapSuperAdmin(env)

  const wrong = await loginAdmin(env, ADMIN_SECRET, ADMIN_EMAIL, 'WrongAdminPassword1')
  assert.equal(wrong.response.status, 401)
  assert.equal(wrong.response.body.error.code, 'invalid_credentials')

  const notAdmin = await registerUser(env, 'plain@example.com')
  assert.equal(notAdmin.response.status, 201)
  const attempt = await loginAdmin(env, ADMIN_SECRET, 'plain@example.com', 'UserPassword123')
  assert.equal(attempt.response.status, 401, 'tài khoản USER không được đăng nhập Admin')
  assert.equal(attempt.response.body.error.message, 'admin_credentials_incorrect')

  const rows = await env.DB.prepare("SELECT reason FROM admin_login_attempts WHERE reason = 'not_admin'")
    .all<{ reason: string }>()
  assert.equal(rows.results.length, 1, 'phải ghi nhận lý do not_admin cho người vận hành')
})

test('2c. Bootstrap chỉ chạy được một lần và cần đúng BOOTSTRAP_TOKEN', async () => {
  const { env } = createSuite()
  const wrongToken = await bootstrapSuperAdmin(env, { token: 'wrong-bootstrap-token-0000000' })
  assert.equal(wrongToken.response.status, 403)

  const first = await bootstrapSuperAdmin(env)
  assert.equal(first.response.status, 201)

  const second = await bootstrapSuperAdmin(env, { email: 'other@docsql.test', secretKey: ADMIN_SECRET })
  assert.equal(second.response.status, 409, 'không thể tạo thêm Super Admin qua bootstrap')
  assert.equal(second.response.body.error.code, 'bootstrap_completed')

  const disabled = createSuite({ BOOTSTRAP_TOKEN: undefined })
  const noToken = await bootstrapSuperAdmin(disabled.env)
  assert.equal(noToken.response.status, 403)
  assert.equal(noToken.response.body.error.code, 'bootstrap_disabled', 'thiếu Worker secret thì bootstrap tắt hẳn')
})

test('2f. Hai bootstrap đồng thời chỉ tạo đúng một Super Admin và credential', async () => {
  const { env } = createSuite()
  const responses = await Promise.all([
    bootstrapSuperAdmin(env, { email: ADMIN_EMAIL }),
    bootstrapSuperAdmin(env, { email: 'second-root@docsql.test' }),
  ])

  assert.deepEqual(responses.map(({ response }) => response.status).sort(), [201, 409])
  const users = await env.DB.prepare('SELECT COUNT(*) AS total FROM users').first<{ total: number }>()
  const admins = await env.DB.prepare(
    "SELECT COUNT(DISTINCT ur.user_id) AS total FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE r.name IN ('ADMIN', 'SUPER_ADMIN')",
  ).first<{ total: number }>()
  const credentials = await env.DB.prepare('SELECT COUNT(*) AS total FROM admin_credentials WHERE is_active = 1')
    .first<{ total: number }>()

  assert.equal(Number(users?.total), 1)
  assert.equal(Number(admins?.total), 1)
  assert.equal(Number(credentials?.total), 1)
})

test('2g. Lỗi khi ghi credential rollback cả user và role bootstrap', async () => {
  const { env } = createSuite()
  await env.DB.exec(
    "CREATE TRIGGER fail_bootstrap_credential BEFORE INSERT ON admin_credentials "
    + "WHEN NEW.label = 'bootstrap' BEGIN SELECT RAISE(FAIL, 'injected bootstrap failure'); END",
  )

  const { response } = await bootstrapSuperAdmin(env)
  assert.equal(response.status, 500)
  assert.equal(response.body.error.code, 'internal_error')
  assert.equal(JSON.stringify(response.body).includes('stack'), false)

  const users = await env.DB.prepare('SELECT COUNT(*) AS total FROM users').first<{ total: number }>()
  const adminRoles = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM user_roles WHERE role_id = 'role_super_admin'",
  ).first<{ total: number }>()
  const credentials = await env.DB.prepare('SELECT COUNT(*) AS total FROM admin_credentials')
    .first<{ total: number }>()

  assert.equal(Number(users?.total), 0)
  assert.equal(Number(adminRoles?.total), 0)
  assert.equal(Number(credentials?.total), 0)
})

test('2d. Không có Secret Key hợp lệ thì không thể đăng nhập Admin', async () => {
  const { env } = createSuite()
  await bootstrapSuperAdmin(env)
  await env.DB.prepare('UPDATE admin_credentials SET is_active = 0, revoked_at = ?').bind(Math.floor(Date.now() / 1000)).run()

  const { response } = await loginAdmin(env, ADMIN_SECRET)
  assert.equal(response.status, 401)
  assert.equal(response.body.error.code, 'invalid_credentials')
})

test('2e. Thiếu pepper cấu hình thì API Admin đóng (fail closed)', async () => {
  const { env } = createSuite()
  await bootstrapSuperAdmin(env)

  // Dùng lại đúng D1 đã bootstrap nhưng không có ADMIN_KEY_PEPPER.
  const withoutPepper = new TestClient({ ...env, ADMIN_KEY_PEPPER: undefined }, '198.51.100.7')
  const response = await withoutPepper.post('/api/admin-auth/login', {
    email: ADMIN_EMAIL,
    password: ADMIN_PASSWORD,
    secretKey: ADMIN_SECRET,
  })
  assert.equal(response.status, 503)
  assert.equal(response.body.error.code, 'secret_not_configured')
})
