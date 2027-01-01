import test from 'node:test'
import assert from 'node:assert/strict'
import { ADMIN_SECRET, bootstrapSuperAdmin, createSuite, loginAdmin, registerUser } from './helpers.ts'
import { TestClient } from './client.ts'
import type { Env } from '../worker/types.ts'

/** Chặn mạng: thay `fetch` toàn cục bằng provider giả lập cho bộ test. */
const realFetch = globalThis.fetch

type FetchHandler = (url: string, init?: RequestInit) => { status?: number; body: unknown }

function stubFetch(handler: FetchHandler): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const result = handler(String(input), init)
    return new Response(JSON.stringify(result.body), {
      status: result.status ?? 200,
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof fetch
}

function restoreFetch(): void {
  globalThis.fetch = realFetch
}

function openAiReply(text = 'pong', promptTokens = 11, completionTokens = 7) {
  return {
    body: {
      id: 'chatcmpl-test',
      choices: [{ message: { content: text } }],
      usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens },
    },
  }
}

async function superClient(env: Env): Promise<TestClient> {
  const boot = await bootstrapSuperAdmin(env)
  assert.equal(boot.response.status, 201)
  const { client, response } = await loginAdmin(env, ADMIN_SECRET)
  assert.equal(response.status, 200)
  return client
}

type AiSetup = { providerId: string; keyId: string; modelId: string }

/** Tạo provider OpenAI-compatible + key + model + đặt model mặc định. */
async function setupProvider(admin: TestClient, name = 'OpenAI', baseUrl = 'https://api.openai.test/v1'): Promise<AiSetup> {
  const provider = await admin.post('/api/admin/ai/providers', {
    name,
    kind: 'openai',
    baseUrl,
    defaultModel: 'gpt-4o-mini',
  })
  assert.equal(provider.status, 201, JSON.stringify(provider.body))
  const providerId = String(provider.body.provider.id)

  const key = await admin.post('/api/admin/ai/keys', { providerId, name: 'primary', key: 'sk-test-1234567890abcdef' })
  assert.equal(key.status, 201, JSON.stringify(key.body))

  const model = await admin.post('/api/admin/ai/models', {
    providerId,
    modelKey: 'gpt-4o-mini',
    displayName: 'GPT-4o mini',
    inputCostMicros: 150_000,
    outputCostMicros: 600_000,
  })
  assert.equal(model.status, 201, JSON.stringify(model.body))
  const modelId = String(model.body.model.id)
  assert.equal((await admin.post(`/api/admin/ai/models/${modelId}/default`, {})).status, 200)
  return { providerId, keyId: String(key.body.key.id), modelId }
}

test('AI 1. Công tắc toàn hệ thống chặn thật ở backend và ghi audit kèm lý do', async () => {
  const { env } = createSuite()
  const admin = await superClient(env)
  const user = await registerUser(env, 'ai-user@example.com')

  const statusOff = await user.client.get('/api/ai/status')
  assert.equal(statusOff.status, 200)
  assert.equal(statusOff.body.enabled, false)

  const blocked = await user.client.post('/api/ai/chat', { prompt: 'hello' })
  assert.equal(blocked.status, 503)
  assert.equal(blocked.body.error.code, 'ai_disabled')

  // Chưa cấu hình provider ⇒ không thể bật.
  const notReady = await admin.post('/api/admin/ai/global', { enabled: true })
  assert.equal(notReady.status, 409)
  assert.equal(notReady.body.error.message, 'ai_not_ready')

  const setup = await setupProvider(admin)
  const noKeyProvider = await admin.post('/api/admin/ai/providers', { name: 'Groq', kind: 'groq', baseUrl: 'https://api.groq.test/openai/v1' })
  const groqId = String(noKeyProvider.body.provider.id)
  const enableWithoutKey = await admin.post(`/api/admin/ai/providers/${groqId}/toggle`, {})
  assert.equal(enableWithoutKey.status, 409)
  assert.equal(enableWithoutKey.body.error.message, 'provider_key_missing')
  assert.equal((await admin.post(`/api/admin/ai/providers/${setup.providerId}/toggle`, {})).status, 200)

  const enabled = await admin.post('/api/admin/ai/global', { enabled: true })
  assert.equal(enabled.status, 200)
  assert.equal(enabled.body.global.enabled, true)

  stubFetch(() => openAiReply('Xin chào từ AI'))
  try {
    const reply = await user.client.post('/api/ai/chat', { prompt: 'hello' })
    assert.equal(reply.status, 200, JSON.stringify(reply.body))
    assert.equal(reply.body.reply, 'Xin chào từ AI')
    assert.equal(reply.body.usage.totalTokens, 18)
  } finally {
    restoreFetch()
  }

  const logged = await env.DB.prepare('SELECT COUNT(*) AS total, SUM(total_tokens) AS tokens FROM ai_usage_logs')
    .first<{ total: number; tokens: number }>()
  assert.equal(Number(logged?.total), 1)
  assert.equal(Number(logged?.tokens), 18)

  // Tắt AI: bắt buộc có lý do, và chặn ngay lượt gọi kế tiếp.
  const noReason = await admin.post('/api/admin/ai/global', { enabled: false })
  assert.equal(noReason.status, 400)
  assert.equal(noReason.body.error.message, 'reason_required')

  const disabled = await admin.post('/api/admin/ai/global', { enabled: false, reason: 'Bảo trì nhà cung cấp' })
  assert.equal(disabled.status, 200)
  const afterOff = await user.client.post('/api/ai/chat', { prompt: 'hello' })
  assert.equal(afterOff.status, 503)
  assert.equal(afterOff.body.error.code, 'ai_disabled')

  const audit = await env.DB.prepare(
    "SELECT actor_email, metadata FROM audit_logs WHERE action = 'ai.global.disabled' ORDER BY id DESC LIMIT 1",
  ).first<{ actor_email: string; metadata: string }>()
  assert.ok(audit?.actor_email)
  assert.match(String(audit?.metadata), /Bảo trì nhà cung cấp/)

  // API key được giữ nguyên, chỉ công tắc bị tắt.
  const keys = await env.DB.prepare("SELECT COUNT(*) AS total FROM ai_credentials WHERE status = 'active'")
    .first<{ total: number }>()
  assert.equal(Number(keys?.total), 1)
})

test('AI 2. Tắt provider riêng lẻ ⇒ ngắt lượt gọi dù công tắc tổng đang bật', async () => {
  const { env } = createSuite()
  const admin = await superClient(env)
  const user = await registerUser(env, 'provider-user@example.com')
  const setup = await setupProvider(admin)
  await admin.post(`/api/admin/ai/providers/${setup.providerId}/toggle`, {})
  await admin.post('/api/admin/ai/global', { enabled: true })

  const off = await admin.post(`/api/admin/ai/providers/${setup.providerId}/toggle`, {})
  assert.equal(off.status, 200)
  assert.equal(off.body.provider.enabled, false)

  const blocked = await user.client.post('/api/ai/chat', { prompt: 'hello' })
  assert.equal(blocked.status, 503)
  assert.equal(blocked.body.error.code, 'ai_not_configured')

  const audit = await env.DB.prepare("SELECT COUNT(*) AS total FROM audit_logs WHERE action = 'ai.provider.disabled'")
    .first<{ total: number }>()
  assert.ok(Number(audit?.total) >= 1)
})

test('AI 3. API key không bao giờ lộ ra frontend, DB hay log', async () => {
  const { env } = createSuite()
  const admin = await superClient(env)
  const setup = await setupProvider(admin)
  const secret = 'sk-test-1234567890abcdef'

  const stored = await env.DB.prepare('SELECT key_cipher, key_masked, key_fingerprint FROM ai_credentials WHERE id = ?')
    .bind(setup.keyId).first<{ key_cipher: string; key_masked: string; key_fingerprint: string }>()
  assert.ok(stored)
  assert.notEqual(stored?.key_cipher, secret, 'DB chỉ lưu ciphertext')
  assert.ok(!String(stored?.key_cipher).includes(secret))
  assert.equal(stored?.key_masked, 'sk-****cdef')
  assert.equal(String(stored?.key_fingerprint).length, 16)

  const list = await admin.get('/api/admin/ai/keys')
  assert.equal(list.status, 200)
  const serialized = JSON.stringify(list.body)
  assert.ok(!serialized.includes(secret), 'API không trả khoá thật')
  assert.ok(!serialized.includes('key_cipher'))
  assert.equal(list.body.keys[0].key_masked, 'sk-****cdef')

  const overview = await admin.get('/api/admin/ai')
  assert.ok(!JSON.stringify(overview.body).includes(secret))

  const logs = await env.DB.prepare('SELECT COUNT(*) AS total FROM audit_logs WHERE metadata LIKE ?')
    .bind(`%${secret}%`).first<{ total: number }>()
  assert.equal(Number(logs?.total), 0, 'audit log không chứa khoá')
})

test('AI 4. Thu hồi key xoá ciphertext và chặn lượt gọi kế tiếp', async () => {
  const { env } = createSuite()
  const admin = await superClient(env)
  const user = await registerUser(env, 'revoke-user@example.com')
  const setup = await setupProvider(admin)
  await admin.post(`/api/admin/ai/providers/${setup.providerId}/toggle`, {})
  await admin.post('/api/admin/ai/global', { enabled: true })

  const revoked = await admin.post(`/api/admin/ai/keys/${setup.keyId}/revoke`, { reason: 'key bị lộ' })
  assert.equal(revoked.status, 200)
  const row = await env.DB.prepare('SELECT status, key_cipher FROM ai_credentials WHERE id = ?')
    .bind(setup.keyId).first<{ status: string; key_cipher: string }>()
  assert.equal(row?.status, 'revoked')
  assert.equal(row?.key_cipher, '')

  const blocked = await user.client.post('/api/ai/chat', { prompt: 'hello' })
  assert.equal(blocked.status, 503)
  assert.equal(blocked.body.error.code, 'ai_not_configured')
})

test('AI 5. Thiếu AI_KEY_ENCRYPTION_KEY ⇒ từ chối lưu key, không lưu bản rõ', async () => {
  const { env } = createSuite({ AI_KEY_ENCRYPTION_KEY: undefined })
  const admin = await superClient(env)
  const provider = await admin.post('/api/admin/ai/providers', { name: 'OpenAI', kind: 'openai', baseUrl: 'https://api.openai.test/v1' })
  const providerId = String(provider.body.provider.id)
  const created = await admin.post('/api/admin/ai/keys', { providerId, name: 'x', key: 'sk-test-1234567890abcdef' })
  assert.equal(created.status, 503)
  assert.equal(created.body.error.message, 'ai_key_encryption_missing')
  const count = await env.DB.prepare('SELECT COUNT(*) AS total FROM ai_credentials').first<{ total: number }>()
  assert.equal(Number(count?.total), 0)
})

test('AI 6. Hạn mức theo người dùng chặn lượt gọi vượt giới hạn', async () => {
  const { env } = createSuite()
  const admin = await superClient(env)
  const user = await registerUser(env, 'quota-user@example.com')
  const setup = await setupProvider(admin)
  await admin.post(`/api/admin/ai/providers/${setup.providerId}/toggle`, {})
  await admin.post('/api/admin/ai/global', { enabled: true })

  const policy = await admin.patch('/api/admin/ai/policy', { user_daily_call_limit: 1 })
  assert.equal(policy.status, 200)
  assert.equal(policy.body.settings.userDailyCallLimit, 1)

  stubFetch(() => openAiReply('ok'))
  try {
    assert.equal((await user.client.post('/api/ai/chat', { prompt: 'one' })).status, 200)
    const second = await user.client.post('/api/ai/chat', { prompt: 'two' })
    assert.equal(second.status, 429)
    assert.equal(second.body.error.code, 'ai_limit_exceeded')
    assert.equal(second.body.error.message, 'user_daily_call_limit')
  } finally {
    restoreFetch()
  }

  // Người dùng khác vẫn còn hạn mức của mình.
  const other = await registerUser(env, 'quota-other@example.com')
  stubFetch(() => openAiReply('ok'))
  try {
    assert.equal((await other.client.post('/api/ai/chat', { prompt: 'one' })).status, 200)
  } finally {
    restoreFetch()
  }
})

test('AI 7. Log sử dụng, chi phí ước tính, CSV và thống kê lấy từ dữ liệu thật', async () => {
  const { env } = createSuite()
  const admin = await superClient(env)
  const user = await registerUser(env, 'logs-user@example.com')
  const setup = await setupProvider(admin)
  await admin.post(`/api/admin/ai/providers/${setup.providerId}/toggle`, {})
  await admin.post('/api/admin/ai/global', { enabled: true })

  stubFetch(() => openAiReply('ok', 100, 50))
  try {
    assert.equal((await user.client.post('/api/ai/chat', { prompt: 'good' })).status, 200)
  } finally {
    restoreFetch()
  }
  stubFetch(() => ({ status: 500, body: { error: { message: 'boom' } } }))
  try {
    const failed = await user.client.post('/api/ai/chat', { prompt: 'bad' })
    assert.equal(failed.status, 502)
    assert.equal(failed.body.error.code, 'upstream_error')
  } finally {
    restoreFetch()
  }

  const all = await admin.get('/api/admin/ai/logs?range=24h')
  assert.equal(all.status, 200)
  assert.equal(all.body.total, 2)
  assert.equal(all.body.logs[0].status, 'error')
  assert.ok(all.body.logs[0].errorCode)

  const errorsOnly = await admin.get('/api/admin/ai/logs?range=24h&status=error')
  assert.equal(errorsOnly.body.total, 1)

  const detail = await admin.get(`/api/admin/ai/logs/${all.body.logs[1].id}`)
  assert.equal(detail.status, 200)
  assert.equal(detail.body.log.promptTokens, 100)

  const csv = await admin.get('/api/admin/ai/logs.csv?range=24h')
  assert.equal(csv.status, 200)
  assert.match(String(csv.raw.headers.get('content-type')), /text\/csv/)
  assert.match(String(csv.body.raw), /userEmail/)
  assert.equal(String(csv.body.raw).trim().split('\r\n').length, 3)

  const usage = await admin.get('/api/admin/ai/usage?range=24h')
  assert.equal(usage.status, 200)
  assert.equal(usage.body.totals.calls, 2)
  assert.equal(usage.body.totals.success, 1)
  assert.equal(usage.body.totals.errors, 1)
  assert.equal(usage.body.totals.prompt_tokens, 100)
  assert.equal(usage.body.totals.completion_tokens, 50)
  assert.equal(usage.body.totals.priced_calls, 1)
  // 100 * 150_000/1e6 + 50 * 600_000/1e6 = 15 + 30 = 45 micro-USD
  assert.equal(usage.body.totals.estimated_cost_micros, 45)
  assert.equal(usage.body.byProvider[0].label, 'openai')
  assert.equal(usage.body.byUser[0].label, 'logs-user@example.com')
  assert.ok(usage.body.series.length >= 1)
  // Chưa có hoá đơn nhà cung cấp ⇒ chỉ báo ước tính, không nhận là chi phí thật.
  assert.equal(usage.body.cost.billable, false)

  const systemLogs = await admin.get('/api/admin/logs?category=ai&status=failed')
  assert.ok(systemLogs.body.logs.some((row: Record<string, unknown>) => row.action === 'ai.request.failed'))
})

test('AI 8. Provider lỗi ⇒ chỉ chuyển dự phòng khi Admin bật và ghi rõ nguồn dự phòng', async () => {
  const { env } = createSuite()
  const admin = await superClient(env)
  const user = await registerUser(env, 'fallback-user@example.com')
  const primary = await setupProvider(admin, 'OpenAI', 'https://api.openai.test/v1')
  const backup = await setupProvider(admin, 'Backup', 'https://api.backup.test/v1')
  assert.equal((await admin.post(`/api/admin/ai/providers/${primary.providerId}/toggle`, {})).status, 200)
  assert.equal((await admin.post(`/api/admin/ai/providers/${backup.providerId}/toggle`, {})).status, 200)
  // Provider dự phòng có priority thấp hơn (số lớn hơn) và model chính là model mặc định.
  assert.equal((await admin.patch(`/api/admin/ai/providers/${backup.providerId}`, { priority: 200 })).status, 200)
  assert.equal((await admin.post(`/api/admin/ai/models/${primary.modelId}/default`, {})).status, 200)
  await admin.post('/api/admin/ai/global', { enabled: true })

  // Chưa bật fallback: lỗi provider là lỗi cuối cùng.
  stubFetch((url) => (url.includes('backup') ? openAiReply('từ dự phòng') : { status: 500, body: { error: { message: 'down' } } }))
  try {
    const failed = await user.client.post('/api/ai/chat', { prompt: 'hello' })
    assert.equal(failed.status, 502)
  } finally {
    restoreFetch()
  }

  const policy = await admin.patch('/api/admin/ai/policy', {
    fallbackEnabled: true,
    fallbackProviderId: backup.providerId,
  })
  assert.equal(policy.status, 200)
  assert.equal(policy.body.settings.fallbackEnabled, true)

  stubFetch((url) => (url.includes('backup') ? openAiReply('từ dự phòng') : { status: 500, body: { error: { message: 'down' } } }))
  try {
    const ok = await user.client.post('/api/ai/chat', { prompt: 'hello' })
    assert.equal(ok.status, 200, JSON.stringify(ok.body))
    assert.equal(ok.body.reply, 'từ dự phòng')
    assert.equal(ok.body.provider, 'backup')
    assert.equal(ok.body.fallbackFrom, 'openai')
  } finally {
    restoreFetch()
  }

  const row = await env.DB.prepare(
    "SELECT fallback_from, provider_slug FROM ai_usage_logs WHERE status = 'success' ORDER BY id DESC LIMIT 1",
  ).first<{ fallback_from: string; provider_slug: string }>()
  assert.equal(row?.provider_slug, 'backup')
  assert.equal(row?.fallback_from, 'openai')
})

test('AI 9. Quyền quản trị AI: ADMIN vận hành được nhưng không chạm được API key và chính sách', async () => {
  const { env } = createSuite()
  const root = await superClient(env)
  const operator = await registerUser(env, 'operator-ai@example.com')
  assert.equal((await root.put(`/api/admin/users/${operator.response.body.user.id}/roles`, { roles: ['ADMIN'] })).status, 200)

  const admin = new TestClient(env)
  const login = await admin.post('/api/admin-auth/login', {
    email: 'operator-ai@example.com',
    password: 'UserPassword123',
    secretKey: ADMIN_SECRET,
  })
  assert.equal(login.status, 200)

  assert.equal((await admin.get('/api/admin/ai')).status, 200)
  assert.equal((await admin.get('/api/admin/ai/usage?range=7d')).status, 200)
  const provider = await admin.post('/api/admin/ai/providers', { name: 'OpenAI', kind: 'openai', baseUrl: 'https://api.openai.test/v1' })
  assert.equal(provider.status, 201)
  const providerId = String(provider.body.provider.id)

  assert.equal((await admin.post('/api/admin/ai/keys', { providerId, name: 'x', key: 'sk-test-1234567890abcdef' })).status, 403)
  assert.equal((await admin.patch('/api/admin/ai/policy', { daily_call_limit: 10 })).status, 403)
  assert.equal((await admin.get('/api/admin/ai/policy')).status, 200, 'vẫn xem được chính sách')

  // ADMIN bật/tắt được công tắc tổng (ai.manage) nhưng phải kèm lý do khi tắt.
  assert.equal((await admin.post('/api/admin/ai/global', { enabled: false })).status, 400)
  assert.equal((await admin.post('/api/admin/ai/global', { enabled: false, reason: 'tạm dừng' })).status, 200)

  // Người dùng thường không chạm được bất kỳ API AI nào của quản trị.
  const plain = await registerUser(env, 'plain-ai@example.com')
  assert.equal((await plain.client.get('/api/admin/ai')).status, 401)
  assert.equal((await plain.client.get('/api/admin/ai/keys')).status, 401)
  assert.equal((await plain.client.get('/api/admin/ai/logs')).status, 401)
})

test('AI 10. Chính sách AI từ chối giá trị ngoài miền cho phép', async () => {
  const { env } = createSuite()
  const admin = await superClient(env)
  const updated = await admin.patch('/api/admin/ai/policy', {
    timeout_ms: 999_999,
    max_concurrency: 0,
    log_retention_days: 9999,
    max_retries: 2,
  })
  assert.equal(updated.status, 200)
  assert.equal(updated.body.settings.timeoutMs, 20_000, 'giá trị ngoài miền bị bỏ qua')
  assert.equal(updated.body.settings.maxConcurrency, 4)
  assert.equal(updated.body.settings.logRetentionDays, 30)
  assert.equal(updated.body.settings.maxRetries, 2, 'giá trị hợp lệ được lưu')

  const audit = await env.DB.prepare("SELECT COUNT(*) AS total FROM audit_logs WHERE action = 'ai.policy.updated'")
    .first<{ total: number }>()
  assert.ok(Number(audit?.total) >= 1)
})
