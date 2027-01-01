import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { createSuite, registerUser } from './helpers.ts'
import { SqliteD1 } from './d1-sqlite.ts'
import worker from '../worker/index.ts'
import type { ExecutionContext } from '../worker/types.ts'
import { permissionsFor } from '../worker/lib/rbac.ts'
import { nowSeconds } from '../worker/lib/http.ts'
import { captureSystemMetrics, rollupDailyStatistics, utcDay } from '../worker/repo/observability.ts'

/**
 * Kiểm tra tầng cơ sở dữ liệu trên SQLite thật (node:sqlite) với TOÀN BỘ thư mục
 * `migrations/` đã áp dụng — đúng thứ tự như `wrangler d1 migrations apply`.
 *
 * Bộ test này canh: sự hiện diện của bảng/khoá chính/khoá ngoại/chỉ mục, ràng
 * buộc UNIQUE + CHECK, hành vi ON DELETE, trigger đồng bộ, log chỉ ghi thêm,
 * cách ly dữ liệu giữa hai tài khoản và lớp quan sát (api_request_logs /
 * system_metrics / daily_usage_statistics).
 */

/** Bảng bắt buộc phải có sau khi chạy hết migration. */
const EXPECTED_TABLES = [
  // tài khoản & xác thực (0001, 0003, 0004)
  'users', 'roles', 'user_roles', 'user_sessions', 'user_login_attempts',
  'admin_credentials', 'admin_sessions', 'admin_login_attempts',
  'user_profiles', 'user_preferences', 'password_reset_tokens', 'email_verification_tokens',
  'oauth_identities', 'oauth_states',
  // dự án & workspace (0001, 0005)
  'projects', 'workspaces', 'workspace_members', 'project_members',
  'project_settings', 'project_versions', 'project_activity_logs',
  // SQL Studio (0006)
  'sql_folders', 'sql_documents', 'sql_document_versions', 'sql_tags',
  'sql_document_tags', 'sql_execution_history', 'sql_execution_results', 'sql_templates',
  'sql_workspaces', 'sql_saved_queries', 'sql_query_history',
  // AI (0002, 0003, 0007)
  'ai_settings', 'ai_providers', 'ai_models', 'ai_credentials', 'ai_usage_logs', 'ai_inflight',
  'ai_conversations', 'ai_messages', 'ai_user_settings', 'ai_message_attachments', 'ai_tool_calls',
  // kho tệp xuất (0003)
  'library_files',
  // quản trị, log & thống kê (0001, 0008)
  'audit_logs', 'security_settings', 'admin_permissions', 'admin_role_permissions',
  'api_request_logs', 'system_metrics', 'daily_usage_statistics',
  // thông báo & cấu hình (0009)
  'notifications', 'notification_reads', 'announcements', 'feature_flags',
  'system_settings', 'maintenance_events',
]

/** Chỉ mục bắt buộc (index phục vụ truy vấn thật trong worker/repo). */
const EXPECTED_INDEXES = [
  'idx_users_username', 'idx_users_email',
  'idx_user_sessions_user', 'idx_user_sessions_expires',
  'idx_projects_owner', 'idx_projects_workspace',
  'idx_sql_documents_owner', 'idx_sql_documents_project', 'idx_sql_documents_folder',
  'idx_sql_folders_owner', 'idx_sql_doc_versions_document',
  'idx_sql_workspaces_owner', 'idx_sql_saved_queries_owner', 'idx_sql_query_history_workspace',
  'idx_ai_conversations_user', 'idx_ai_messages_conversation',
  'idx_ai_usage_user', 'idx_ai_usage_created',
  'idx_audit_created', 'idx_audit_level', 'idx_audit_request',
  'idx_api_request_created', 'idx_api_request_status',
  'idx_system_metrics_metric', 'idx_workspace_members_user',
]

function traceContext(): { ctx: ExecutionContext; settle: () => Promise<void> } {
  const pending: Array<Promise<unknown>> = []
  const ctx: ExecutionContext = {
    waitUntil: (promise: Promise<unknown>) => { pending.push(Promise.resolve(promise)) },
    passThroughOnException: () => {},
  }
  return {
    ctx,
    settle: async () => { await Promise.all(pending) },
  }
}

test('DB 1. Mọi bảng và chỉ mục theo thiết kế đều tồn tại, mỗi bảng có khoá chính', async () => {
  const { db } = createSuite()
  const tables = await db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all<{ name: string }>()
  const names = new Set(tables.results.map((row) => row.name))

  for (const table of EXPECTED_TABLES) {
    assert.ok(names.has(table), `thiếu bảng ${table}`)
  }

  for (const table of EXPECTED_TABLES) {
    const columns = await db.prepare(`PRAGMA table_info(${table})`).all<{ name: string; pk: number }>()
    assert.ok(columns.results.some((column) => column.pk > 0), `bảng ${table} không có khoá chính`)
  }

  const indexes = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all<{ name: string }>()
  const indexNames = new Set(indexes.results.map((row) => row.name))
  for (const index of EXPECTED_INDEXES) {
    assert.ok(indexNames.has(index), `thiếu chỉ mục ${index}`)
  }
})

test('DB 2. Khoá ngoại: không có vi phạm và quan hệ trỏ đúng bảng/cột', async () => {
  const { db } = createSuite()
  const violations = await db.prepare('PRAGMA foreign_key_check').all()
  assert.equal(violations.results.length, 0, 'foreign_key_check phải rỗng')

  type FkRow = { table: string; from: string; to: string; on_delete: string }
  const documents = await db.prepare('PRAGMA foreign_key_list(sql_documents)').all<FkRow>()
  const docOwner = documents.results.find((row) => row.from === 'owner_id')
  assert.equal(docOwner?.table, 'users')
  assert.equal(docOwner?.on_delete, 'CASCADE')
  const docProject = documents.results.find((row) => row.from === 'project_id')
  assert.equal(docProject?.table, 'projects')
  assert.equal(docProject?.on_delete, 'SET NULL', 'xoá dự án không được xoá tài liệu SQL')

  const activity = await db.prepare('PRAGMA foreign_key_list(project_activity_logs)').all<FkRow>()
  assert.equal(
    activity.results.find((row) => row.from === 'project_id')?.on_delete,
    'SET NULL',
    'nhật ký dự án phải còn lại sau khi dự án bị xoá',
  )

  const conversations = await db.prepare('PRAGMA foreign_key_list(ai_conversations)').all<FkRow>()
  assert.equal(conversations.results.find((row) => row.from === 'user_id')?.on_delete, 'CASCADE')

  const messages = await db.prepare('PRAGMA foreign_key_list(ai_messages)').all<FkRow>()
  assert.equal(messages.results.find((row) => row.from === 'conversation_id')?.table, 'ai_conversations')

  const rolePermissions = await db.prepare('PRAGMA foreign_key_list(admin_role_permissions)').all<FkRow>()
  assert.equal(rolePermissions.results.find((row) => row.from === 'role_id')?.table, 'roles')
})

test('DB 3. Tài khoản mới được tạo kèm hồ sơ, tuỳ chọn, thiết lập AI và workspace cá nhân', async () => {
  const { env } = createSuite()
  const registered = await registerUser(env, 'provisioned@example.com')
  const userId = String(registered.response.body.user.id)

  const profile = await env.DB.prepare('SELECT * FROM user_profiles WHERE user_id = ?').bind(userId).first<Record<string, unknown>>()
  assert.ok(profile, 'phải có hồ sơ')
  assert.equal(profile?.user_id, userId)
  const preferences = await env.DB.prepare('SELECT * FROM user_preferences WHERE user_id = ?').bind(userId).first<Record<string, unknown>>()
  assert.ok(preferences, 'phải có tuỳ chọn người dùng')
  assert.equal(preferences?.theme, 'system')
  const aiSettings = await env.DB.prepare('SELECT * FROM ai_user_settings WHERE user_id = ?').bind(userId).first<Record<string, unknown>>()
  assert.ok(aiSettings, 'phải có thiết lập AI theo tài khoản')

  const workspace = await env.DB.prepare('SELECT * FROM workspaces WHERE owner_id = ? AND is_personal = 1')
    .bind(userId).first<Record<string, unknown>>()
  assert.ok(workspace, 'mỗi tài khoản có một không gian dữ liệu riêng')
  assert.equal(workspace?.slug, 'personal')
  const member = await env.DB.prepare('SELECT * FROM workspace_members WHERE workspace_id = ? AND user_id = ?')
    .bind(String(workspace?.id), userId).first<Record<string, unknown>>()
  assert.equal(member?.role, 'owner')

  // Không thể có hai workspace cá nhân cho cùng một tài khoản.
  await assert.rejects(
    env.DB.prepare(
      'INSERT INTO workspaces (id, owner_id, name, slug, is_personal, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1, 1)',
    ).bind('wsp_dup', userId, 'Trùng', 'personal-2').run(),
    /UNIQUE constraint failed/,
  )
})

test('DB 4. Ràng buộc UNIQUE, CHECK, khoá ngoại và JSON hợp lệ đều được thi hành', async () => {
  const { env } = createSuite()
  const registered = await registerUser(env, 'constraints@example.com')
  const userId = String(registered.response.body.user.id)

  // CHECK: trạng thái ngoài miền cho phép.
  await assert.rejects(
    env.DB.prepare(
      'INSERT INTO users (id, email, email_normalized, display_name, password_hash, status, created_at, updated_at) '
      + "VALUES ('usr_bad', 'bad@example.com', 'bad@example.com', 'Bad', 'x', 'weird', 1, 1)",
    ).run(),
    /CHECK constraint failed/,
  )

  // UNIQUE: username không được trùng.
  await env.DB.prepare('UPDATE users SET username = ? WHERE id = ?').bind('unique-name', userId).run()
  await assert.rejects(
    env.DB.prepare(
      'INSERT INTO users (id, email, email_normalized, display_name, password_hash, status, username, created_at, updated_at) '
      + "VALUES ('usr_dup', 'dup@example.com', 'dup@example.com', 'Dup', 'x', 'active', 'unique-name', 1, 1)",
    ).run(),
    /UNIQUE constraint failed/,
  )

  // Khoá ngoại: không thể tạo tài liệu SQL cho tài khoản không tồn tại.
  await assert.rejects(
    env.DB.prepare(
      'INSERT INTO sql_documents (id, owner_id, title, created_at, updated_at) VALUES (?, ?, ?, 1, 1)',
    ).bind('sqd_orphan', 'usr_khong_ton_tai', 'Mồ côi').run(),
    /FOREIGN KEY constraint failed/,
  )

  // UNIQUE bộ phận: tên thư mục gốc không trùng trong cùng tài khoản.
  await env.DB.prepare('INSERT INTO sql_folders (id, owner_id, folder_name, created_at, updated_at) VALUES (?, ?, ?, 1, 1)')
    .bind('fld_1', userId, 'Báo cáo').run()
  await assert.rejects(
    env.DB.prepare('INSERT INTO sql_folders (id, owner_id, folder_name, created_at, updated_at) VALUES (?, ?, ?, 1, 1)')
      .bind('fld_2', userId, 'Báo cáo').run(),
    /UNIQUE constraint failed/,
  )

  // CHECK định dạng ngày của bảng tổng hợp.
  await assert.rejects(
    env.DB.prepare('INSERT INTO daily_usage_statistics (day, computed_at) VALUES (?, 1)').bind('01/01/2027').run(),
    /CHECK constraint failed/,
  )

  // Mỗi dự án có sẵn thiết lập riêng (trigger) và cột JSON từ chối chuỗi rác.
  const project = await registered.client.post('/api/projects', {
    name: 'Dự án A', dbms: 'mysql', description: null, data: '{"tables":[]}', tableCount: 1,
  })
  assert.equal(project.status, 201, JSON.stringify(project.body))
  const projectId = String(project.body.project.id)
  const settings = await env.DB.prepare('SELECT * FROM project_settings WHERE project_id = ?').bind(projectId).first<Record<string, unknown>>()
  assert.ok(settings, 'dự án mới phải có dòng project_settings')
  await assert.rejects(
    env.DB.prepare("UPDATE project_settings SET settings = 'khong-phai-json' WHERE project_id = ?").bind(projectId).run(),
    /CHECK constraint failed/,
  )

  // Đúng một owner cho mỗi dự án.
  await env.DB.prepare("INSERT INTO project_members (project_id, user_id, role, joined_at) VALUES (?, ?, 'owner', 1)")
    .bind(projectId, userId).run()
  await assert.rejects(
    env.DB.prepare("INSERT INTO project_members (project_id, user_id, role, joined_at) VALUES (?, ?, 'owner', 1)")
      .bind(projectId, 'usr_khac').run(),
  )
})

test('DB 5. ON DELETE: xoá tài khoản gọn dữ liệu riêng, xoá dự án giữ lại lịch sử', async () => {
  const { env } = createSuite()
  const owner = await registerUser(env, 'cascade@example.com')
  const ownerId = String(owner.response.body.user.id)

  const project = await owner.client.post('/api/projects', {
    name: 'Dự án sắp xoá', dbms: 'mysql', description: null, data: '{"tables":[]}', tableCount: 0,
  })
  const projectId = String(project.body.project.id)

  await env.DB.prepare(
    'INSERT INTO sql_documents (id, owner_id, project_id, title, sql_content, created_at, updated_at) '
    + 'VALUES (?, ?, ?, ?, ?, 1, 1)',
  ).bind('sqd_1', ownerId, projectId, 'Truy vấn doanh thu', 'SELECT 1').run()

  const deleted = await owner.client.delete(`/api/projects/${projectId}`)
  assert.equal(deleted.status, 200, JSON.stringify(deleted.body))

  const document = await env.DB.prepare('SELECT * FROM sql_documents WHERE id = ?').bind('sqd_1').first<Record<string, unknown>>()
  assert.equal(document?.project_id, null, 'tài liệu SQL không bị xoá theo dự án')

  const activity = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM project_activity_logs WHERE action = 'project.deleted' AND project_id IS NULL",
  ).first<{ total: number }>()
  assert.ok(Number(activity?.total) >= 1, 'nhật ký xoá dự án phải còn lại')

  const created = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM project_activity_logs WHERE action = 'project.created'",
  ).first<{ total: number }>()
  assert.ok(Number(created?.total) >= 1, 'nhật ký tạo dự án phải được ghi')

  // Xoá tài khoản: dữ liệu riêng đi theo, không để lại rác.
  await env.DB.prepare('DELETE FROM users WHERE id = ?').bind(ownerId).run()
  const owned: Array<[string, string]> = [
    ['user_profiles', 'user_id'],
    ['user_preferences', 'user_id'],
    ['ai_user_settings', 'user_id'],
    ['workspaces', 'owner_id'],
    ['workspace_members', 'user_id'],
    ['sql_documents', 'owner_id'],
  ]
  for (const [table, column] of owned) {
    const remaining = await env.DB.prepare(`SELECT COUNT(*) AS total FROM ${table} WHERE ${column} = ?`)
      .bind(ownerId).first<{ total: number }>()
    assert.equal(Number(remaining?.total), 0, `${table} phải được dọn khi xoá tài khoản`)
  }
})

test('DB 6. audit_logs chỉ ghi thêm: không sửa được dòng đã ghi', async () => {
  const { env } = createSuite()
  await registerUser(env, 'append-only@example.com')
  await assert.rejects(
    env.DB.prepare("UPDATE audit_logs SET action = 'bi.sua'").run(),
    /audit_logs_append_only/,
  )
})

test('DB 7. Seed khớp ma trận RBAC trong mã và không tạo sẵn tài khoản Admin', async () => {
  const { env } = createSuite()

  const rows = await env.DB.prepare(
    'SELECT r.name AS role, p.name AS permission FROM admin_role_permissions rp '
    + 'JOIN roles r ON r.id = rp.role_id JOIN admin_permissions p ON p.id = rp.permission_id',
  ).all<{ role: string; permission: string }>()

  for (const role of ['USER', 'ADMIN', 'SUPER_ADMIN'] as const) {
    const fromDb = rows.results.filter((row) => row.role === role).map((row) => row.permission).sort()
    assert.deepEqual(fromDb, permissionsFor([role]).sort(), `ma trận quyền của ${role} phải khớp worker/lib/rbac.ts`)
  }

  const users = await env.DB.prepare('SELECT COUNT(*) AS total FROM users').first<{ total: number }>()
  assert.equal(Number(users?.total), 0, 'seed không được tạo tài khoản nào')
  const admins = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE r.name IN ('ADMIN', 'SUPER_ADMIN')",
  ).first<{ total: number }>()
  assert.equal(Number(admins?.total), 0, 'seed không được tạo sẵn quản trị viên')
  const credentials = await env.DB.prepare('SELECT COUNT(*) AS total FROM admin_credentials').first<{ total: number }>()
  assert.equal(Number(credentials?.total), 0, 'seed không được tạo Admin Secret Key')

  // DeepSeek có sẵn cấu hình nhưng TẮT và không có API key.
  const provider = await env.DB.prepare("SELECT * FROM ai_providers WHERE slug = 'deepseek'").first<Record<string, unknown>>()
  assert.equal(provider?.is_enabled, 0)
  const keys = await env.DB.prepare('SELECT COUNT(*) AS total FROM ai_credentials').first<{ total: number }>()
  assert.equal(Number(keys?.total), 0)
  const aiEnabled = await env.DB.prepare("SELECT value FROM ai_settings WHERE key = 'ai_enabled'").first<{ value: string }>()
  assert.equal(aiEnabled?.value, '0')

  const flags = await env.DB.prepare('SELECT COUNT(*) AS total FROM feature_flags WHERE is_enabled = 1').first<{ total: number }>()
  assert.equal(Number(flags?.total), 0, 'mọi cờ tính năng chưa mở phải mặc định TẮT')
})

test('DB 8. Mỗi yêu cầu /api/* được ghi api_request_logs kèm request_id nối tới audit', async () => {
  const { env } = createSuite()
  const { ctx, settle } = traceContext()

  const response = await worker.fetch(
    new Request('https://studio.test/api/health', { method: 'GET', headers: { origin: 'https://studio.test' } }),
    env,
    ctx,
  )
  assert.equal(response.status, 200)
  const requestId = response.headers.get('x-request-id')
  assert.ok(requestId && requestId.startsWith('req_'), 'phải trả mã truy vết cho client')
  await settle()

  const logged = await env.DB.prepare('SELECT * FROM api_request_logs WHERE request_id = ?')
    .bind(requestId).first<Record<string, unknown>>()
  assert.ok(logged, 'phải có dòng api_request_logs')
  assert.equal(logged?.status, 200)
  assert.equal(logged?.method, 'GET')
  assert.equal(logged?.path, '/api/health')
  assert.equal(logged?.route, '/api/health')
  assert.equal(logged?.actor_type, 'anonymous')

  // Yêu cầu bị chặn CSRF vẫn được ghi log với trạng thái 403.
  const blocked = await worker.fetch(
    new Request('https://studio.test/api/auth/logout', {
      method: 'POST',
      headers: { origin: 'https://ke-xau.test' },
    }),
    env,
    ctx,
  )
  assert.equal(blocked.status, 403)
  await settle()
  const blockedRow = await env.DB.prepare('SELECT * FROM api_request_logs WHERE request_id = ?')
    .bind(String(blocked.headers.get('x-request-id'))).first<Record<string, unknown>>()
  assert.equal(blockedRow?.status, 403)

  // Audit của một thao tác thật phải mang đúng request_id (không ghi body/mật khẩu).
  await registerUser(env, 'traced@example.com')
  const audit = await env.DB.prepare(
    "SELECT request_id, metadata FROM audit_logs WHERE action = 'user.register' ORDER BY id DESC LIMIT 1",
  ).first<{ request_id: string | null; metadata: string | null }>()
  assert.match(String(audit?.request_id ?? ''), /^req_/)
  assert.ok(!/matkhau|mat_khau/i.test(String(audit?.metadata ?? '')), 'metadata không được chứa mật khẩu')
})

test('DB 9. Dữ liệu hai tài khoản được cô lập theo user_id ở tầng truy vấn', async () => {
  const { env } = createSuite()
  const alice = await registerUser(env, 'alice@example.com')
  const bob = await registerUser(env, 'bob@example.com')
  const aliceId = String(alice.response.body.user.id)
  const bobId = String(bob.response.body.user.id)

  await env.DB.prepare(
    'INSERT INTO sql_documents (id, owner_id, title, sql_content, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)',
  ).bind('sqd_alice', aliceId, 'Bí mật của Alice', 'SELECT * FROM luong').run()
  await env.DB.prepare(
    'INSERT INTO ai_conversations (id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, 1, 1)',
  ).bind('aiv_alice', aliceId, 'Hội thoại riêng').run()
  await env.DB.prepare(
    "INSERT INTO ai_messages (conversation_id, user_id, role, content, created_at) VALUES (?, ?, 'user', ?, 1)",
  ).bind('aiv_alice', aliceId, 'nội dung riêng tư').run()

  // Đúng kiểu truy vấn của worker/repo: luôn lọc theo user_id của phiên.
  const bobDocuments = await env.DB.prepare('SELECT * FROM sql_documents WHERE id = ? AND owner_id = ?')
    .bind('sqd_alice', bobId).all<Record<string, unknown>>()
  assert.equal(bobDocuments.results.length, 0, 'Bob không được đọc tài liệu của Alice')
  const bobConversation = await env.DB.prepare('SELECT * FROM ai_conversations WHERE id = ? AND user_id = ?')
    .bind('aiv_alice', bobId).first<Record<string, unknown>>()
  assert.equal(bobConversation, null, 'Bob không được đọc hội thoại của Alice')

  // Chủ sở hữu vẫn đọc được bình thường.
  const aliceDocuments = await env.DB.prepare('SELECT * FROM sql_documents WHERE id = ? AND owner_id = ?')
    .bind('sqd_alice', aliceId).all<Record<string, unknown>>()
  assert.equal(aliceDocuments.results.length, 1)
  const aliceConversation = await env.DB.prepare('SELECT * FROM ai_conversations WHERE id = ? AND user_id = ?')
    .bind('aiv_alice', aliceId).first<Record<string, unknown>>()
  assert.equal(aliceConversation?.user_id, aliceId)
})

test('DB 10. Tổng hợp theo ngày, số liệu hệ thống và cron đều tính từ dữ liệu thật', async () => {
  const { env } = createSuite()
  const registered = await registerUser(env, 'stats@example.com')
  const userId = String(registered.response.body.user.id)
  const project = await registered.client.post('/api/projects', {
    name: 'Dự án thống kê', dbms: 'mysql', description: null, data: '{"tables":[]}', tableCount: 2,
  })
  assert.equal(project.status, 201, JSON.stringify(project.body))

  const now = nowSeconds()
  await env.DB.prepare(
    'INSERT INTO ai_usage_logs (created_at, user_id, user_email, provider_slug, model_key, feature, status, '
    + 'prompt_tokens, completion_tokens, total_tokens, latency_ms, estimated_cost_micros) '
    + "VALUES (?, ?, ?, 'deepseek', 'deepseek-chat', 'assistant', 'success', 100, 200, 300, 850, 1500)",
  ).bind(now, userId, 'stats@example.com').run()

  const day = utcDay(now)
  const stats = await rollupDailyStatistics(env, day)
  assert.ok(stats, 'phải tính được số liệu cho ngày hợp lệ')
  assert.equal(stats?.users_total, 1)
  assert.equal(stats?.users_new, 1)
  assert.equal(stats?.users_active, 1)
  assert.equal(stats?.projects_total, 1)
  assert.equal(stats?.ai_calls, 1)
  assert.equal(stats?.ai_tokens, 300)
  assert.equal(stats?.ai_cost_micros, 1500)

  // Chạy lại chỉ cập nhật dòng cũ, không nhân bản.
  await rollupDailyStatistics(env, day)
  const rows = await env.DB.prepare('SELECT COUNT(*) AS total FROM daily_usage_statistics').first<{ total: number }>()
  assert.equal(Number(rows?.total), 1)
  assert.equal(await rollupDailyStatistics(env, 'ngay-khong-hop-le'), null)

  const captured = await captureSystemMetrics(env)
  assert.equal(captured, 7, 'phải ghi đủ 7 chỉ số vận hành')
  const metric = await env.DB.prepare(
    "SELECT value FROM system_metrics WHERE metric = 'users.total' ORDER BY id DESC LIMIT 1",
  ).first<{ value: number }>()
  assert.equal(Number(metric?.value), 1)

  // Cron thật (hàm scheduled) phải tính được số liệu của ngày hiện tại.
  const { ctx, settle } = traceContext()
  await worker.scheduled({ scheduledTime: Date.now() }, env, ctx)
  await settle()
  const today = await env.DB.prepare('SELECT * FROM daily_usage_statistics WHERE day = ?')
    .bind(utcDay(nowSeconds())).first<Record<string, unknown>>()
  assert.ok(today, 'cron phải ghi daily_usage_statistics cho ngày hiện tại')
})

test('DB 11. Migration 0012 giữ nguyên tệp Kho SQL cũ và liên kết tệp đính kèm', async () => {
  const db = new SqliteD1(':memory:', false)
  const here = dirname(fileURLToPath(import.meta.url))
  const directory = join(here, '..', 'migrations')
  const files = readdirSync(directory).filter((name) => name.endsWith('.sql')).sort()
  const migration = '0012_library_files_d1_content.sql'
  const migrationIndex = files.indexOf(migration)
  assert.notEqual(migrationIndex, -1, 'phải có migration 0012')

  // Dựng lại đúng trạng thái trước 0012 (0001…0011) rồi đưa vào dữ liệu thời R2.
  for (const file of files.slice(0, migrationIndex)) await db.exec(readFileSync(join(directory, file), 'utf8'))
  await db.exec(
    'INSERT INTO users (id, email, email_normalized, display_name, password_hash, status, created_at, updated_at) '
    + "VALUES ('usr_old', 'old@example.com', 'old@example.com', 'Old', 'x', 'active', 1, 1);"
    + "INSERT INTO ai_conversations (id, user_id, title, created_at, updated_at) VALUES ('aiv_old', 'usr_old', 'Cũ', 1, 1);"
    + 'INSERT INTO library_files (id, owner_id, name, format, mime, size_bytes, storage_key, source, preview, created_at, updated_at) '
    + "VALUES ('fil_old', 'usr_old', 'bao-cao.png', 'png', 'image/png', 2048, 'files/usr_old/fil_old.png', 'export', 'xem trước', 10, 10);"
    + "INSERT INTO ai_messages (conversation_id, user_id, role, content, created_at) VALUES ('aiv_old', 'usr_old', 'user', 'xem tệp', 1);",
  )
  const message = await db.prepare("SELECT id FROM ai_messages WHERE conversation_id = 'aiv_old' LIMIT 1").first<number>('id')
  assert.ok(message, 'phải có tin nhắn mẫu')
  await db.prepare(
    'INSERT INTO ai_message_attachments (id, message_id, file_id, kind, name, mime, size_bytes, created_at) '
    + "VALUES ('att_old', ?, 'fil_old', 'image', 'bao-cao.png', 'image/png', 2048, 10)",
  ).bind(message).run()

  // Áp dụng 0012 đúng như `wrangler d1 migrations apply` (bảng được dựng lại).
  await db.exec(readFileSync(join(directory, migration), 'utf8'))

  const columns = await db.prepare('PRAGMA table_info(library_files)').all<{ name: string }>()
  const columnNames = columns.results.map((column) => column.name)
  assert.ok(columnNames.includes('content'), 'phải có cột content')
  assert.ok(!columnNames.includes('storage_key'), 'cột storage_key phải bị bỏ')

  // Dòng cũ còn nguyên metadata, nội dung là NULL (nội dung vốn nằm ở R2).
  const legacy = await db.prepare("SELECT * FROM library_files WHERE id = 'fil_old'").first<Record<string, unknown>>()
  assert.equal(legacy?.name, 'bao-cao.png')
  assert.equal(legacy?.format, 'png')
  assert.equal(Number(legacy?.size_bytes), 2048)
  assert.equal(legacy?.content, null)
  assert.equal(legacy?.preview, 'xem trước')

  // Liên kết tệp đính kèm không bị ON DELETE SET NULL quét mất khi dựng lại bảng.
  const attachment = await db.prepare("SELECT * FROM ai_message_attachments WHERE id = 'att_old'")
    .first<Record<string, unknown>>()
  assert.equal(attachment?.file_id, 'fil_old', 'tệp đính kèm phải giữ liên kết tới tệp cũ')
  const violations = await db.prepare('PRAGMA foreign_key_check').all()
  assert.equal(violations.results.length, 0, 'foreign_key_check phải rỗng sau khi dựng lại bảng')
  const fks = await db.prepare('PRAGMA foreign_key_list(ai_message_attachments)').all<{ from: string; table: string; on_delete: string }>()
  const fileFk = fks.results.find((row) => row.from === 'file_id')
  assert.equal(fileFk?.table, 'library_files')
  assert.equal(fileFk?.on_delete, 'SET NULL')

  // CHECK mới: nhận định dạng văn bản kèm nội dung, vẫn từ chối định dạng lạ.
  await db.prepare(
    'INSERT INTO library_files (id, owner_id, name, format, mime, size_bytes, content, created_at, updated_at) '
    + "VALUES ('fil_new', 'usr_old', 'note.md', 'md', 'text/markdown', 12, '# Ghi chú', 20, 20)",
  ).run()
  const stored = await db.prepare("SELECT content FROM library_files WHERE id = 'fil_new'").first<string>('content')
  assert.equal(stored, '# Ghi chú')
  await assert.rejects(
    db.prepare(
      'INSERT INTO library_files (id, owner_id, name, format, mime, size_bytes, content, created_at, updated_at) '
      + "VALUES ('fil_bad', 'usr_old', 'virus.exe', 'exe', 'application/octet-stream', 1, 'x', 20, 20)",
    ).run(),
    /CHECK constraint failed/,
  )

  db.close()
})
