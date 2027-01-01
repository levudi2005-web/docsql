import test from 'node:test'
import assert from 'node:assert/strict'
import { ADMIN_SECRET, bootstrapSuperAdmin, createSuite, loginAdmin, registerUser } from './helpers.ts'
import { TestClient } from './client.ts'
import type { Env } from '../worker/types.ts'

async function superClient(env: Env): Promise<TestClient> {
  const boot = await bootstrapSuperAdmin(env)
  assert.equal(boot.response.status, 201)
  const { client, response } = await loginAdmin(env, ADMIN_SECRET)
  assert.equal(response.status, 200)
  return client
}

async function createProject(client: TestClient, name = 'Kho hàng'): Promise<string> {
  const response = await client.post('/api/projects', {
    name,
    dbms: 'mysql',
    description: 'dự án thử nghiệm',
    data: JSON.stringify({ tables: [] }),
    tableCount: 3,
  })
  assert.equal(response.status, 201, JSON.stringify(response.body))
  return String(response.body.project.id)
}

test('ADMIN 1. Khoá dự án có hiệu lực với chủ sở hữu và xoá cần xác nhận đúng tên', async () => {
  const { env } = createSuite()
  const admin = await superClient(env)
  const user = await registerUser(env, 'project-owner@example.com')
  const projectId = await createProject(user.client)

  const lockNoReason = await admin.patch(`/api/admin/projects/${projectId}`, { locked: true })
  assert.equal(lockNoReason.status, 400)
  assert.equal(lockNoReason.body.error.message, 'reason_required')

  const locked = await admin.patch(`/api/admin/projects/${projectId}`, { locked: true, reason: 'Chờ rà soát dữ liệu' })
  assert.equal(locked.status, 200)
  assert.equal(locked.body.project.locked, true)

  const readStill = await user.client.get(`/api/projects/${projectId}`)
  assert.equal(readStill.status, 200, 'chủ sở hữu vẫn đọc được')
  assert.equal(readStill.body.project.locked, true)

  const patch = await user.client.patch(`/api/projects/${projectId}`, { name: 'Đổi tên' })
  assert.equal(patch.status, 403)
  assert.match(String(patch.body.error.message), /project_locked/)
  const remove = await user.client.delete(`/api/projects/${projectId}`)
  assert.equal(remove.status, 403)

  // Xoá từ phía Admin: phải xác nhận đúng tên và dự án phải được mở khoá trước.
  const noConfirm = await admin.delete(`/api/admin/projects/${projectId}`)
  assert.equal(noConfirm.status, 400)
  assert.equal(noConfirm.body.error.message, 'confirm_project_name')
  const stillLocked = await admin.delete(`/api/admin/projects/${projectId}?confirm=${encodeURIComponent('Kho hàng')}`)
  assert.equal(stillLocked.status, 409)
  assert.equal(stillLocked.body.error.message, 'unlock_project_first')

  assert.equal((await admin.patch(`/api/admin/projects/${projectId}`, { locked: false })).status, 200)
  assert.equal((await user.client.patch(`/api/projects/${projectId}`, { name: 'Renamed' })).status, 200, 'mở khoá thì sửa được')

  const listed = await admin.get('/api/admin/projects?query=Renamed&state=open')
  assert.equal(listed.status, 200)
  assert.equal(listed.body.total, 1)

  const deleted = await admin.delete(`/api/admin/projects/${projectId}?confirm=Renamed`)
  assert.equal(deleted.status, 200)

  const audit = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM audit_logs WHERE action IN ('admin.project.locked', 'admin.project.deleted')",
  ).first<{ total: number }>()
  assert.ok(Number(audit?.total) >= 2)
})

test('ADMIN 2. Hồ sơ người dùng, thu hồi phiên và khoá tài khoản', async () => {
  const { env } = createSuite()
  const admin = await superClient(env)
  const user = await registerUser(env, 'member-detail@example.com')
  const userId = String(user.response.body.user.id)
  await createProject(user.client, 'Dự án của member')

  const detail = await admin.get(`/api/admin/users/${userId}`)
  assert.equal(detail.status, 200, JSON.stringify(detail.body))
  assert.equal(detail.body.user.email, 'member-detail@example.com')
  assert.equal(detail.body.projects.length, 1)
  assert.equal(detail.body.sessions.userSessions, 1)
  assert.equal(detail.body.canManage, true)
  assert.ok(detail.body.activity.length >= 1)
  assert.deepEqual(detail.body.aiUsage, { calls: 0, tokens: 0, windowDays: 30 })

  const revoked = await admin.post(`/api/admin/users/${userId}/sessions/revoke`, {})
  assert.equal(revoked.status, 200)
  assert.equal(revoked.body.userRevoked, 1)
  assert.equal((await user.client.get('/api/auth/me')).status, 401, 'phiên người dùng bị thu hồi ngay')

  // Đăng nhập lại rồi bị khoá tài khoản.
  const again = new TestClient(env)
  assert.equal((await again.post('/api/auth/login', { email: 'member-detail@example.com', password: 'UserPassword123' })).status, 200)
  assert.equal((await admin.patch(`/api/admin/users/${userId}`, { status: 'suspended' })).status, 200)
  assert.equal((await again.get('/api/auth/me')).status, 401)
})

test('ADMIN 3. Logs hệ thống: 5 mức, bộ lọc và xuất CSV', async () => {
  const { env } = createSuite()
  const admin = await superClient(env)
  await registerUser(env, 'log-member@example.com')

  const all = await admin.get('/api/admin/logs?limit=200')
  assert.equal(all.status, 200)
  assert.deepEqual(all.body.levels, ['INFO', 'WARNING', 'ERROR', 'CRITICAL', 'SECURITY'])
  const levels = new Set(all.body.logs.map((row: Record<string, unknown>) => row.level))
  assert.ok(levels.has('SECURITY'), 'sự kiện bảo mật phải mang mức SECURITY')

  const security = await admin.get('/api/admin/logs?level=SECURITY&limit=200')
  assert.ok(security.body.logs.length >= 1)
  assert.ok(security.body.logs.every((row: Record<string, unknown>) => row.level === 'SECURITY'))

  const byActor = await admin.get('/api/admin/logs?actor=root@docsql.test&limit=50')
  assert.ok(byActor.body.logs.every((row: Record<string, unknown>) => String(row.actor_email ?? '').includes('root@docsql.test')))

  const failed = await admin.get('/api/admin/logs?status=failed&limit=50')
  assert.ok(failed.body.logs.every((row: Record<string, unknown>) => row.status === 'failed'))

  // Log cũ (ghi trước migration) vẫn có mức: giá trị mặc định là INFO.
  const info = await env.DB.prepare("SELECT COUNT(*) AS total FROM audit_logs WHERE level = 'INFO'").first<{ total: number }>()
  assert.ok(Number(info?.total) >= 1)

  const csv = await admin.get('/api/admin/logs.csv?level=SECURITY')
  assert.equal(csv.status, 200)
  assert.match(String(csv.raw.headers.get('content-type')), /text\/csv/)
  assert.match(String(csv.body.raw), /"level"/)
  assert.match(String(csv.body.raw), /"SECURITY"/)
})

test('ADMIN 4. Trạng thái hệ thống lấy từ dữ liệu thật của Worker và D1', async () => {
  const { env } = createSuite()
  const admin = await superClient(env)
  await registerUser(env, 'system-member@example.com')

  const system = await admin.get('/api/admin/system')
  assert.equal(system.status, 200, JSON.stringify(system.body))
  assert.equal(system.body.database.ok, true)
  assert.ok(system.body.database.tables >= 15)
  assert.equal(system.body.database.counts.users, 2)
  assert.equal(system.body.database.counts.adminSessions, 1)
  assert.equal(system.body.security.secretKeyConfigured, true)
  assert.equal(system.body.security.adminLoginEnabled, true)
  assert.equal(system.body.ai.enabled, false)
  assert.equal(system.body.app.environment, 'test')
  assert.ok(Array.isArray(system.body.ai.providers))
  assert.ok(Array.isArray(system.body.recentErrors))
  assert.ok(system.body.adminActions.length >= 1)
  assert.equal(system.body.storage.aiEncryptionConfigured, true)

  // Người dùng thường không đọc được trạng thái hệ thống.
  const plain = await registerUser(env, 'system-plain@example.com')
  assert.equal((await plain.client.get('/api/admin/system')).status, 401)
})
