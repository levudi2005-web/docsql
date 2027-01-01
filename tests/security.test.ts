import test from 'node:test'
import assert from 'node:assert/strict'
import { ADMIN_SECRET, bootstrapSuperAdmin, createSuite, loginAdmin } from './helpers.ts'
import { TEST_PEPPER } from './d1-sqlite.ts'
import { TestClient } from './client.ts'
import { hmacSha256Hex } from '../worker/lib/crypto.ts'
import { redactMetadata } from '../worker/lib/audit.ts'

const SECRET_PATTERN = /^ADM(-[0-9A-HJKMNP-TV-Z]{4}){8}$/

test('11. Secret Key cũ mất hiệu lực ngay sau khi xoay vòng', async () => {
  const { env } = createSuite()
  await bootstrapSuperAdmin(env)
  const { client } = await loginAdmin(env, ADMIN_SECRET)
  const otherBrowser = await loginAdmin(env, ADMIN_SECRET)
  assert.equal(otherBrowser.response.status, 200)

  const noStepUp = await client.post('/api/admin/secret-key/rotate', { label: 'rotation-1' })
  assert.equal(noStepUp.status, 403)
  assert.equal(noStepUp.body.error.code, 'step_up_required', 'xoay vòng khoá phải xác thực lại Secret Key')

  const stepUp = await client.post('/api/admin-auth/step-up', { secretKey: ADMIN_SECRET })
  assert.equal(stepUp.status, 200)
  assert.ok(Number(stepUp.body.validUntil) > Math.floor(Date.now() / 1000))

  const rotate = await client.post('/api/admin/secret-key/rotate', { label: 'rotation-1' })
  assert.equal(rotate.status, 200)
  const newKey = String(rotate.body.secretKey)
  assert.match(newKey, SECRET_PATTERN, 'khoá mới phải đúng định dạng ADM-XXXX-...')
  assert.equal(rotate.body.revealedOnce, true, 'khoá mới chỉ hiện đúng một lần')
  assert.notEqual(newKey, ADMIN_SECRET)

  const withOldKey = await loginAdmin(env, ADMIN_SECRET)
  assert.equal(withOldKey.response.status, 401, 'khoá cũ không còn dùng được')
  assert.equal(withOldKey.response.body.error.code, 'invalid_credentials')

  const withNewKey = await loginAdmin(env, newKey)
  assert.equal(withNewKey.response.status, 200, 'khoá mới đăng nhập được')

  assert.equal((await otherBrowser.client.get('/api/admin-auth/me')).status, 401, 'phiên của trình duyệt khác bị thu hồi')
  assert.equal((await client.get('/api/admin-auth/me')).status, 200, 'phiên đang xoay vòng vẫn giữ được')
})

test('11b. Secret Key chỉ được lưu dưới dạng HMAC-SHA-256 có pepper', async () => {
  const { env } = createSuite()
  await bootstrapSuperAdmin(env)

  const row = await env.DB.prepare('SELECT key_hash, key_fingerprint FROM admin_credentials WHERE is_active = 1')
    .first<{ key_hash: string; key_fingerprint: string }>()
  assert.ok(row)

  const expected = await hmacSha256Hex(TEST_PEPPER, ADMIN_SECRET)
  assert.equal(row.key_hash, expected, 'phải là HMAC-SHA-256(pepper, secret)')
  assert.match(row.key_hash, /^[0-9a-f]{64}$/)
  assert.equal(JSON.stringify(row).includes(ADMIN_SECRET), false, 'bản băm không chứa bản rõ')

  const otherPepper = await hmacSha256Hex(`${TEST_PEPPER}-other`, ADMIN_SECRET)
  assert.notEqual(otherPepper, row.key_hash, 'đổi pepper ⇒ bản băm đổi')
})

test('11c. Secret Key không xuất hiện trong audit log hay metadata', async () => {
  const { env } = createSuite()
  await bootstrapSuperAdmin(env)
  const { client } = await loginAdmin(env, ADMIN_SECRET)
  await client.post('/api/admin-auth/step-up', { secretKey: ADMIN_SECRET })
  const rotated = await client.post('/api/admin/secret-key/rotate', { label: 'audit-check' })
  const newKey = String(rotated.body.secretKey)

  const logs = await env.DB.prepare('SELECT action, metadata FROM audit_logs').all<{ action: string; metadata: string | null }>()
  const dump = JSON.stringify(logs.results)
  assert.equal(dump.includes(ADMIN_SECRET), false, 'không được ghi khoá cũ vào log')
  assert.equal(dump.includes(newKey), false, 'không được ghi khoá mới vào log')
  assert.equal(dump.includes('ADM-'), false)

  const redacted = redactMetadata({ secretKey: ADMIN_SECRET, password: 'p', adminSecret: 'x', role: 'SUPER_ADMIN' }) ?? ''
  assert.equal(redacted.includes('ADM-'), false, 'hàm lọc phải bỏ mọi trường tên bí mật')
  assert.ok(redacted.includes('SUPER_ADMIN'))
})

test('11d. Bước xác thực lại Secret Key hết hạn sau khoảng thời gian cho phép', async () => {
  const { env } = createSuite()
  await bootstrapSuperAdmin(env)
  const { client } = await loginAdmin(env, ADMIN_SECRET)

  assert.equal((await client.post('/api/admin-auth/step-up', { secretKey: ADMIN_SECRET })).status, 200)

  const expiredAt = Math.floor(Date.now() / 1000) - 3600
  await env.DB.prepare('UPDATE admin_sessions SET secret_verified_at = ?').bind(expiredAt).run()

  const rotate = await client.post('/api/admin/secret-key/rotate', { label: 'late' })
  assert.equal(rotate.status, 403)
  assert.equal(rotate.body.error.code, 'step_up_required')
})

test('11e. Sai Secret Key khi xác thực lại bị từ chối và ghi nhận dò khoá', async () => {
  const { env } = createSuite()
  await bootstrapSuperAdmin(env)
  const { client } = await loginAdmin(env, ADMIN_SECRET)

  const bad = await client.post('/api/admin-auth/step-up', { secretKey: 'ADM-7777-7777-7777-7777-7777-7777-7777-7777' })
  assert.equal(bad.status, 401)
  assert.equal(bad.body.error.code, 'invalid_credentials')

  const rows = await env.DB.prepare("SELECT COUNT(*) AS total FROM audit_logs WHERE action = 'admin.step_up.rejected'")
    .first<{ total: number }>()
  assert.equal(Number(rows?.total), 1)

  const rotate = await client.post('/api/admin/secret-key/rotate', { label: 'should-fail' })
  assert.equal(rotate.status, 403, 'chưa xác thực lại thì không xoay vòng được')
})

test('11f. Thu hồi Secret Key khoá toàn bộ đăng nhập Admin', async () => {
  const { env } = createSuite()
  await bootstrapSuperAdmin(env)
  const { client } = await loginAdmin(env, ADMIN_SECRET)
  await client.post('/api/admin-auth/step-up', { secretKey: ADMIN_SECRET })

  const revoke = await client.post('/api/admin/secret-key/revoke', {})
  assert.equal(revoke.status, 200)
  assert.equal(revoke.body.adminLoginBlocked, true)

  assert.equal((await client.get('/api/admin-auth/me')).status, 401, 'mọi phiên Admin bị thu hồi')
  const login = await loginAdmin(env, ADMIN_SECRET)
  assert.equal(login.response.status, 401, 'không thể đăng nhập khi chưa có khoá mới')

  const active = await env.DB.prepare('SELECT COUNT(*) AS total FROM admin_credentials WHERE is_active = 1')
    .first<{ total: number }>()
  assert.equal(Number(active?.total), 0)
})

test('11g. Không có bảng nào lưu Secret Key dạng bản rõ', async () => {
  const { env } = createSuite()
  await bootstrapSuperAdmin(env)
  const tables = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all<{ name: string }>()

  for (const table of tables.results) {
    const columns = await env.DB.prepare(`PRAGMA table_info(${table.name})`).all<{ name: string }>()
    for (const column of columns.results) {
      const hits = await env.DB.prepare(`SELECT COUNT(*) AS total FROM ${table.name} WHERE CAST(${column.name} AS TEXT) LIKE ?`)
        .bind(`%${ADMIN_SECRET}%`).first<{ total: number }>()
      assert.equal(Number(hits?.total), 0, `${table.name}.${column.name} không được chứa Secret Key`)
    }
  }
})

test('11h. Session token không bao giờ được lưu dạng bản rõ', async () => {
  const { env } = createSuite()
  await bootstrapSuperAdmin(env)
  const { response } = await loginAdmin(env, ADMIN_SECRET)
  const cookie = response.cookies.find((item) => item.startsWith('docsql_admin_session=')) ?? ''
  const token = cookie.slice('docsql_admin_session='.length).split(';')[0]
  assert.ok(token.length > 20)

  const rows = await env.DB.prepare('SELECT token_hash FROM admin_sessions').all<{ token_hash: string }>()
  for (const row of rows.results) {
    assert.notEqual(row.token_hash, token)
    assert.match(row.token_hash, /^[0-9a-f]{64}$/, 'chỉ lưu SHA-256 của token')
  }
})

test('11i. Trạng thái phiên nằm ở D1: client mới dùng lại cookie cũ vẫn hợp lệ', async () => {
  const { env } = createSuite()
  await bootstrapSuperAdmin(env)
  const { client } = await loginAdmin(env, ADMIN_SECRET)

  const restarted = new TestClient(env)
  for (const [name, value] of client.cookies) restarted.cookies.set(name, value)
  assert.equal((await restarted.get('/api/admin-auth/me')).status, 200)
})
