import test from 'node:test'
import assert from 'node:assert/strict'
import { createSuite, expireSessions, registerUser, USER_PASSWORD } from './helpers.ts'
import { cookieValue, TestClient } from './client.ts'

test('1. User đăng ký rồi đăng nhập thành công, nhận phiên riêng', async () => {
  const { env } = createSuite()
  const { client, response, recoveryCode } = await registerUser(env, 'alice@example.com')

  assert.equal(response.status, 201, 'đăng ký phải trả 201')
  assert.match(recoveryCode, /^DSQL-/, 'phải trả mã khôi phục dùng một lần')
  assert.equal(response.body.user.role, 'USER')

  const cookie = cookieValue(response, 'docsql_user_session')
  assert.ok(cookie.length > 20, 'phải cấp cookie phiên User')
  const rawCookie = response.cookies.find((item) => item.startsWith('docsql_user_session=')) ?? ''
  assert.match(rawCookie, /HttpOnly/, 'cookie phiên phải HttpOnly')
  assert.match(rawCookie, /SameSite=Lax/)

  const logout = await client.post('/api/auth/logout')
  assert.equal(logout.status, 200)
  assert.equal((await client.get('/api/auth/me')).status, 401, 'sau khi đăng xuất phiên bị thu hồi')

  const login = await client.post('/api/auth/login', { email: 'alice@example.com', password: USER_PASSWORD })
  assert.equal(login.status, 200)
  assert.equal(login.body.error, undefined)

  const me = await client.get('/api/auth/me')
  assert.equal(me.status, 200)
  assert.equal(me.body.user.email, 'alice@example.com')
  assert.equal(me.body.user.role, 'USER')
  assert.deepEqual(me.body.user.permissions, ['studio.use', 'projects.own'])
})

test('đăng ký, đăng nhập và đặt lại mật khẩu xử lý hash PBKDF2 210000 vòng', async () => {
  const { env } = createSuite({ PBKDF2_ITERATIONS: '210000' })
  const { response, recoveryCode } = await registerUser(env, 'pbkdf2-210k@example.com')
  assert.equal(response.status, 201)

  const stored = await env.DB.prepare('SELECT password_hash FROM users WHERE email_normalized = ?')
    .bind('pbkdf2-210k@example.com').first<{ password_hash: string }>()
  assert.match(stored?.password_hash ?? '', /^pbkdf2_sha256\$210000\$/)

  const login = await new TestClient(env).post('/api/auth/login', {
    email: 'pbkdf2-210k@example.com',
    password: USER_PASSWORD,
  })
  assert.equal(login.status, 200)

  const reset = await new TestClient(env).post('/api/auth/forgot-password', {
    email: 'pbkdf2-210k@example.com',
    recoveryCode,
    newPassword: 'ChangedPassword123',
  })
  assert.equal(reset.status, 200)

  const relogin = await new TestClient(env).post('/api/auth/login', {
    email: 'pbkdf2-210k@example.com',
    password: 'ChangedPassword123',
  })
  assert.equal(relogin.status, 200)
})

test('1b. Sai mật khẩu User bị từ chối bằng lỗi chung', async () => {
  const { env } = createSuite()
  await registerUser(env, 'bob@example.com')

  const client = new TestClient(env)
  const bad = await client.post('/api/auth/login', { email: 'bob@example.com', password: 'WrongPassword123' })
  assert.equal(bad.status, 401)
  assert.equal(bad.body.error.code, 'invalid_credentials')
  assert.equal(bad.body.error.message, 'email_or_password_incorrect')

  const unknown = await client.post('/api/auth/login', { email: 'nobody@example.com', password: 'WrongPassword123' })
  assert.equal(unknown.status, 401)
  assert.equal(
    unknown.body.error.message,
    bad.body.error.message,
    'email không tồn tại và sai mật khẩu phải trả cùng thông điệp',
  )
})

test('1c. Đăng ký trùng email bị từ chối', async () => {
  const { env } = createSuite()
  await registerUser(env, 'dup@example.com')
  const { response } = await registerUser(env, 'DUP@example.com')
  assert.equal(response.status, 409)
  assert.equal(response.body.error.code, 'email_taken')
})

test('1d. Khôi phục mật khẩu bằng mã khôi phục, xoay vòng mã và thu hồi phiên cũ', async () => {
  const { env } = createSuite()
  const { client, recoveryCode } = await registerUser(env, 'carol@example.com')
  assert.equal((await client.get('/api/auth/me')).status, 200)

  const anonymous = new TestClient(env)
  const bad = await anonymous.post('/api/auth/forgot-password', {
    email: 'carol@example.com',
    recoveryCode: 'DSQL-WRONG-WRONG-WRONG-WRONG-WRONG-WRONG-WRONG-WRONG',
    newPassword: 'BrandNewPassword123',
  })
  assert.equal(bad.status, 401)

  const reset = await anonymous.post('/api/auth/forgot-password', {
    email: 'carol@example.com',
    recoveryCode,
    newPassword: 'BrandNewPassword123',
  })
  assert.equal(reset.status, 200)
  assert.notEqual(reset.body.recoveryCode, recoveryCode, 'mã khôi phục phải được xoay vòng')

  assert.equal((await client.get('/api/auth/me')).status, 401, 'mọi phiên cũ bị thu hồi')

  const reuse = await anonymous.post('/api/auth/forgot-password', {
    email: 'carol@example.com',
    recoveryCode,
    newPassword: 'AnotherPassword123',
  })
  assert.equal(reuse.status, 401, 'mã khôi phục cũ không còn hiệu lực')

  const login = await anonymous.post('/api/auth/login', { email: 'carol@example.com', password: 'BrandNewPassword123' })
  assert.equal(login.status, 200)
})

test('1e. Phiên User hết hạn thì phải đăng nhập lại', async () => {
  const { env } = createSuite()
  const { client } = await registerUser(env, 'dave@example.com')
  assert.equal((await client.get('/api/auth/me')).status, 200)

  await expireSessions(env, 'user_sessions')
  assert.equal((await client.get('/api/auth/me')).status, 401)
})

test('1f. User chỉ thấy dự án của chính mình', async () => {
  const { env } = createSuite()
  const alice = await registerUser(env, 'owner@example.com')
  const bob = await registerUser(env, 'other@example.com')

  const created = await alice.client.post('/api/projects', { name: 'Shop DB', dbms: 'mysql', data: '{"tables":[]}' })
  assert.equal(created.status, 201)
  const projectId = created.body.project.id

  const own = await alice.client.get(`/api/projects/${projectId}`)
  assert.equal(own.status, 200)

  const foreign = await bob.client.get(`/api/projects/${projectId}`)
  assert.equal(foreign.status, 404, 'dự án của người khác phải bị che như không tồn tại')

  const list = await bob.client.get('/api/projects')
  assert.equal(list.status, 200)
  assert.equal(list.body.projects.length, 0)
})
