import test from 'node:test'
import assert from 'node:assert/strict'
import { ADMIN_EMAIL, ADMIN_SECRET, bootstrapSuperAdmin, createSuite, loginAdmin, USER_PASSWORD } from './helpers.ts'
import { TestClient } from './client.ts'
import type { Env } from '../worker/types.ts'

async function createPlainUser(env: Env, email: string, password = USER_PASSWORD) {
  const client = new TestClient(env)
  const response = await client.post('/api/auth/register', { email, password, displayName: email.split('@')[0] })
  return { client, response, userId: String(response.body.user.id) }
}

function promote(superClient: TestClient, userId: string, roles: string[]) {
  return superClient.put(`/api/admin/users/${userId}/roles`, { roles })
}

/** Super Admin đã bootstrap VÀ đã đăng nhập (bootstrap không tự tạo phiên). */
async function superAdminClient(env: Env): Promise<TestClient> {
  const boot = await bootstrapSuperAdmin(env)
  assert.equal(boot.response.status, 201)
  const { client, response } = await loginAdmin(env, ADMIN_SECRET)
  assert.equal(response.status, 200)
  return client
}

test('3. User không thể truy cập Admin Dashboard / Admin API', async () => {
  const { env } = createSuite()
  const boot = await bootstrapSuperAdmin(env)
  const user = await createPlainUser(env, 'member@example.com')
  assert.ok(boot.response.status === 201)

  for (const path of ['/api/admin-auth/me', '/api/admin/overview', '/api/admin/users', '/api/admin/audit-logs', '/api/admin/security']) {
    const response = await user.client.get(path)
    assert.equal(response.status, 401, `${path} phải từ chối phiên User`)
    assert.equal(response.body.error.code, 'unauthenticated')
  }

  const escalate = await promote(user.client, user.userId, ['SUPER_ADMIN'])
  assert.equal(escalate.status, 401)
})

test('4. Admin đăng nhập được vào khu vực User theo quyền hợp lệ', async () => {
  const { env } = createSuite()
  await bootstrapSuperAdmin(env)

  const adminAsUser = new TestClient(env)
  const login = await adminAsUser.post('/api/auth/login', { email: ADMIN_EMAIL, password: 'SuperAdminPassword123' })
  assert.equal(login.status, 200, 'quản trị viên vẫn là người dùng hợp lệ')

  const me = await adminAsUser.get('/api/auth/me')
  assert.equal(me.status, 200)
  assert.equal(me.body.user.role, 'SUPER_ADMIN')

  const projects = await adminAsUser.get('/api/projects')
  assert.equal(projects.status, 200, 'trang dự án cá nhân mở được cho Admin')
  assert.ok(Array.isArray(projects.body.projects))

  assert.equal((await adminAsUser.get('/api/admin/overview')).status, 401, 'phiên User không phải phiên Admin')
})

test('5. ADMIN (không phải SUPER_ADMIN) bị giới hạn đúng quyền', async () => {
  const { env } = createSuite()
  const root = await superAdminClient(env)
  const operator = await createPlainUser(env, 'operator@example.com')
  assert.equal((await promote(root, operator.userId, ['ADMIN'])).status, 200)

  const admin = new TestClient(env)
  const login = await admin.post('/api/admin-auth/login', {
    email: 'operator@example.com',
    password: USER_PASSWORD,
    secretKey: ADMIN_SECRET,
  })
  assert.equal(login.status, 200)
  assert.deepEqual(login.body.admin.roles, ['ADMIN'])

  assert.equal((await admin.get('/api/admin/users')).status, 200)
  assert.equal((await admin.get('/api/admin/audit-logs')).status, 200)
  assert.equal((await admin.get('/api/admin/dbms')).status, 200)
  assert.equal((await admin.get('/api/admin/storage')).status, 200)

  assert.equal((await admin.get('/api/admin/admins')).status, 403)
  assert.equal((await admin.get('/api/admin/security')).status, 403)
  assert.equal((await admin.post('/api/admin/secret-key/rotate', {})).status, 403)
  assert.equal((await admin.post('/api/admin/secret-key/revoke', {})).status, 403)
  assert.equal((await promote(admin, operator.userId, ['SUPER_ADMIN'])).status, 403)
})

test('12. ADMIN không thể tự nâng cấp thành SUPER_ADMIN', async () => {
  const { env } = createSuite()
  const root = await superAdminClient(env)
  const operator = await createPlainUser(env, 'operator2@example.com')
  await promote(root, operator.userId, ['ADMIN'])

  const admin = new TestClient(env)
  await admin.post('/api/admin-auth/login', { email: 'operator2@example.com', password: USER_PASSWORD, secretKey: ADMIN_SECRET })

  const selfPromote = await promote(admin, operator.userId, ['SUPER_ADMIN'])
  assert.equal(selfPromote.status, 403)
  assert.equal(selfPromote.body.error.message, 'permission_denied')

  const rows = await env.DB.prepare(
    'SELECT r.name AS name FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?',
  ).bind(operator.userId).all<{ name: string }>()
  assert.deepEqual(rows.results.map((row) => row.name), ['ADMIN'], 'vai trò trong DB không đổi')

  const me = await root.get('/api/admin-auth/me')
  const selfChange = await promote(root, String(me.body.admin.id), ['SUPER_ADMIN', 'ADMIN'])
  assert.equal(selfChange.status, 403, 'SUPER_ADMIN cũng không được tự đổi vai trò của mình')
  assert.equal(selfChange.body.error.message, 'self_role_change')

  const denied = await env.DB.prepare("SELECT COUNT(*) AS total FROM audit_logs WHERE action = 'admin.roles.denied'")
    .first<{ total: number }>()
  assert.ok(Number(denied?.total) >= 1, 'mọi lần bị từ chối đều phải ghi audit')
})

test('12b. Hạ quyền ADMIN có hiệu lực ngay với phiên đang mở', async () => {
  const { env } = createSuite()
  const root = await superAdminClient(env)
  const operator = await createPlainUser(env, 'operator3@example.com')
  await promote(root, operator.userId, ['ADMIN'])

  const admin = new TestClient(env)
  const login = await admin.post('/api/admin-auth/login', {
    email: 'operator3@example.com',
    password: USER_PASSWORD,
    secretKey: ADMIN_SECRET,
  })
  assert.equal(login.status, 200)
  assert.equal((await admin.get('/api/admin/overview')).status, 200)

  assert.equal((await promote(root, operator.userId, ['USER'])).status, 200)
  assert.equal((await admin.get('/api/admin/overview')).status, 401, 'phiên Admin phải mất hiệu lực ngay')
})

test('13. Không thể giả mạo vai trò bằng dữ liệu do Frontend gửi lên', async () => {
  const { env } = createSuite()
  await bootstrapSuperAdmin(env)

  const forger = new TestClient(env)
  const register = await forger.post('/api/auth/register', {
    email: 'forger@example.com',
    password: USER_PASSWORD,
    displayName: 'Forger',
    roles: ['SUPER_ADMIN'],
    role: 'SUPER_ADMIN',
    permissions: ['security.manage'],
  })
  assert.equal(register.status, 201)
  assert.equal(register.body.user.role, 'USER', 'vai trò gửi lên bị bỏ qua hoàn toàn')

  const me = await forger.get('/api/auth/me')
  assert.equal(me.body.user.role, 'USER')
  assert.deepEqual(me.body.user.permissions, ['studio.use', 'projects.own'])

  const forgedAdminCall = await forger.get('/api/admin/overview', { 'x-admin-role': 'SUPER_ADMIN' })
  assert.equal(forgedAdminCall.status, 401)

  const forgedLogin = await forger.post('/api/admin-auth/login', {
    email: 'forger@example.com',
    password: USER_PASSWORD,
    secretKey: ADMIN_SECRET,
    roles: ['SUPER_ADMIN'],
  })
  assert.equal(forgedLogin.status, 401, 'USER không thể đăng nhập Admin dù gửi kèm roles')

  const tampered = new TestClient(env)
  tampered.cookies.set('docsql_admin_session', 'forged-session-token')
  tampered.cookies.set('docsql_admin_csrf', 'forged-csrf')
  assert.equal((await tampered.get('/api/admin/overview')).status, 401, 'cookie bịa không tạo được phiên')

  const roles = await env.DB.prepare(
    "SELECT r.name AS name FROM user_roles ur JOIN roles r ON r.id = ur.role_id JOIN users u ON u.id = ur.user_id WHERE u.email_normalized = 'forger@example.com'",
  ).all<{ name: string }>()
  assert.deepEqual(roles.results.map((row) => row.name), ['USER'])
})
