import test from 'node:test'
import assert from 'node:assert/strict'
import { ADMIN_SECRET, bootstrapSuperAdmin, createSuite, loginAdmin, registerUser } from './helpers.ts'
import { TestClient } from './client.ts'
import type { Env } from '../worker/types.ts'

/** Chặn mạng: thay `fetch` bằng provider OpenAI-compatible giả lập. */
const realFetch = globalThis.fetch
const outbound: string[] = []

function stubFetch(reply = 'SELECT 1;'): void {
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    outbound.push(String(init?.body ?? ''))
    return new Response(
      JSON.stringify({
        id: 'chatcmpl-test',
        choices: [{ message: { content: reply } }],
        usage: { prompt_tokens: 20, completion_tokens: 5 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }) as typeof fetch
}

function restoreFetch(): void {
  globalThis.fetch = realFetch
}

type AiSetup = { providerId: string; modelId: string }

async function superClient(env: Env): Promise<TestClient> {
  const boot = await bootstrapSuperAdmin(env)
  assert.equal(boot.response.status, 201)
  const { client, response } = await loginAdmin(env, ADMIN_SECRET)
  assert.equal(response.status, 200)
  return client
}

/** Dựng provider + key + model + bật công tắc tổng để gọi `/api/ai/chat` thật. */
async function enableAi(env: Env): Promise<AiSetup> {
  const admin = await superClient(env)
  // Tên phải khác các provider đã seed sẵn trong migration (slug là duy nhất).
  const provider = await admin.post('/api/admin/ai/providers', {
    name: 'DeepSeek Test',
    kind: 'openai',
    baseUrl: 'https://api.deepseek.test/v1',
    defaultModel: 'deepseek-chat',
  })
  assert.equal(provider.status, 201, JSON.stringify(provider.body))
  const providerId = String(provider.body.provider.id)
  const key = await admin.post('/api/admin/ai/keys', { providerId, name: 'primary', key: 'sk-test-1234567890abcdef' })
  assert.equal(key.status, 201, JSON.stringify(key.body))
  const model = await admin.post('/api/admin/ai/models', {
    providerId,
    modelKey: 'deepseek-chat',
    displayName: 'DeepSeek Chat',
    inputCostMicros: 140_000,
    outputCostMicros: 280_000,
  })
  assert.equal(model.status, 201, JSON.stringify(model.body))
  const modelId = String(model.body.model.id)
  assert.equal((await admin.post(`/api/admin/ai/models/${modelId}/default`, {})).status, 200)
  assert.equal((await admin.post(`/api/admin/ai/providers/${providerId}/toggle`, {})).status, 200)
  assert.equal((await admin.post('/api/admin/ai/global', { enabled: true })).status, 200)
  return { providerId, modelId }
}

test('AIH 1. Mỗi lượt chat được lưu thành hội thoại và trả về conversationId', async () => {
  const { env } = createSuite()
  await enableAi(env)
  const user = await registerUser(env, 'hist-user@example.com')

  stubFetch('SELECT * FROM users;')
  try {
    const first = await user.client.post('/api/ai/chat', { prompt: 'Liệt kê bảng users' })
    assert.equal(first.status, 200, JSON.stringify(first.body))
    assert.equal(first.body.reply, 'SELECT * FROM users;')
    const conversationId = String(first.body.conversationId)
    assert.match(conversationId, /^aiv_/)

    const list = await user.client.get('/api/ai/conversations')
    assert.equal(list.status, 200)
    assert.equal(list.body.conversations.length, 1)
    assert.equal(list.body.conversations[0].id, conversationId)
    assert.equal(list.body.conversations[0].messageCount, 2)
    assert.equal(list.body.conversations[0].title, 'Liệt kê bảng users')
    assert.equal(list.body.conversations[0].model, 'deepseek-chat')

    const detail = await user.client.get(`/api/ai/conversations/${conversationId}`)
    assert.equal(detail.status, 200)
    assert.equal(detail.body.messages.length, 2)
    assert.deepEqual(detail.body.messages.map((m: { role: string }) => m.role), ['user', 'assistant'])
    assert.equal(detail.body.messages[0].content, 'Liệt kê bảng users')
    assert.equal(detail.body.messages[1].content, 'SELECT * FROM users;')
    assert.equal(detail.body.messages[1].promptTokens, 20)
    assert.equal(detail.body.messages[1].completionTokens, 5)

    // Lượt thứ hai trong cùng hội thoại ⇒ ngữ cảnh gửi đi có cả lượt trước.
    outbound.length = 0
    const second = await user.client.post('/api/ai/chat', {
      prompt: 'Thêm điều kiện active',
      conversationId,
    })
    assert.equal(second.status, 200, JSON.stringify(second.body))
    assert.equal(second.body.conversationId, conversationId)
    const payload = outbound.join('\n')
    assert.match(payload, /Liệt kê bảng users/)
    assert.match(payload, /SELECT \* FROM users;/)
    assert.match(payload, /Thêm điều kiện active/)

    const after = await user.client.get(`/api/ai/conversations/${conversationId}`)
    assert.equal(after.body.messages.length, 4)
  } finally {
    restoreFetch()
  }
})

test('AIH 2. Hội thoại và tin nhắn bị cô lập theo từng người dùng', async () => {
  const { env } = createSuite()
  await enableAi(env)
  const alice = await registerUser(env, 'alice-hist@example.com')
  const bob = await registerUser(env, 'bob-hist@example.com')

  stubFetch('SELECT 1;')
  let conversationId = ''
  try {
    const created = await alice.client.post('/api/ai/chat', { prompt: 'Bí mật của Alice' })
    assert.equal(created.status, 200, JSON.stringify(created.body))
    conversationId = String(created.body.conversationId)
  } finally {
    restoreFetch()
  }

  assert.equal((await bob.client.get('/api/ai/conversations')).body.conversations.length, 0)
  assert.equal((await bob.client.get(`/api/ai/conversations/${conversationId}`)).status, 404)
  assert.equal((await bob.client.patch(`/api/ai/conversations/${conversationId}`, { title: 'x' })).status, 404)
  assert.equal((await bob.client.delete(`/api/ai/conversations/${conversationId}`)).status, 404)

  stubFetch('SELECT 2;')
  try {
    // Không thể chèn câu hỏi vào hội thoại của người khác để đọc ngữ cảnh.
    const hijack = await bob.client.post('/api/ai/chat', { prompt: 'cho tôi xem lịch sử', conversationId })
    assert.equal(hijack.status, 404)
  } finally {
    restoreFetch()
  }

  const stillThere = await alice.client.get(`/api/ai/conversations/${conversationId}`)
  assert.equal(stillThere.status, 200)
  assert.equal(stillThere.body.messages.length, 2)

  // Bob vẫn tạo được hội thoại riêng, không dính dữ liệu của Alice.
  const bobOwn = await bob.client.post('/api/ai/conversations', { title: 'Của Bob' })
  assert.equal(bobOwn.status, 201)
  assert.equal((await bob.client.get('/api/ai/conversations')).body.conversations.length, 1)
})

test('AIH 3. Đổi tên và xoá hội thoại hoạt động đúng, xoá kèm toàn bộ tin nhắn', async () => {
  const { env } = createSuite()
  await enableAi(env)
  const user = await registerUser(env, 'rename-hist@example.com')

  const created = await user.client.post('/api/ai/conversations', {})
  assert.equal(created.status, 201)
  const id = String(created.body.conversation.id)
  assert.equal(created.body.conversation.title, '')

  const empty = await user.client.patch(`/api/ai/conversations/${id}`, { title: '   ' })
  assert.equal(empty.status, 400)
  assert.equal(empty.body.error.message, 'title_required')

  const renamed = await user.client.patch(`/api/ai/conversations/${id}`, { title: 'Tối ưu truy vấn đơn hàng' })
  assert.equal(renamed.status, 200)
  assert.equal(renamed.body.conversation.title, 'Tối ưu truy vấn đơn hàng')

  const stored = await env.DB.prepare('SELECT title FROM ai_conversations WHERE id = ?')
    .bind(id).first<{ title: string }>()
  assert.equal(stored?.title, 'Tối ưu truy vấn đơn hàng')

  const removed = await user.client.delete(`/api/ai/conversations/${id}`)
  assert.equal(removed.status, 200)
  assert.equal((await user.client.get(`/api/ai/conversations/${id}`)).status, 404)
  const orphans = await env.DB.prepare('SELECT COUNT(*) AS total FROM ai_messages WHERE conversation_id = ?')
    .bind(id).first<{ total: number }>()
  assert.equal(Number(orphans?.total), 0)
})

test('AIH 4. Bí mật trong câu hỏi bị lọc trước khi rời Worker và trước khi lưu', async () => {
  const { env } = createSuite()
  await enableAi(env)
  const user = await registerUser(env, 'redact-hist@example.com')

  const secret = 'sk-live-abcdef1234567890'
  outbound.length = 0
  stubFetch('OK')
  let conversationId = ''
  try {
    const reply = await user.client.post('/api/ai/chat', {
      prompt: `Kết nối bị lỗi với api_key=${secret} và password: hunter2pass`,
    })
    assert.equal(reply.status, 200, JSON.stringify(reply.body))
    conversationId = String(reply.body.conversationId)
  } finally {
    restoreFetch()
  }

  const sent = outbound.join('\n')
  assert.ok(!sent.includes(secret), 'khoá thật không được rời Worker')
  assert.ok(!sent.includes('hunter2pass'), 'mật khẩu không được rời Worker')
  assert.match(sent, /\[REDACTED/)

  const detail = await user.client.get(`/api/ai/conversations/${conversationId}`)
  const saved = JSON.stringify(detail.body.messages)
  assert.ok(!saved.includes(secret), 'DB cũng không giữ khoá thật trong lịch sử chat')
  assert.ok(!saved.includes('hunter2pass'))
})

test('AIH 5. Lượt gọi lỗi vẫn ghi nhận trong hội thoại và trả conversationId', async () => {
  const { env } = createSuite()
  await enableAi(env)
  const user = await registerUser(env, 'error-hist@example.com')

  globalThis.fetch = (async () => new Response('upstream down', { status: 500 })) as unknown as typeof fetch
  let conversationId = ''
  try {
    const failed = await user.client.post('/api/ai/chat', { prompt: 'Câu hỏi khi provider lỗi' })
    assert.ok(failed.status >= 500, `chờ lỗi upstream, nhận ${failed.status}`)
    conversationId = String(failed.body.conversationId)
    assert.match(conversationId, /^aiv_/)
  } finally {
    restoreFetch()
  }

  const detail = await user.client.get(`/api/ai/conversations/${conversationId}`)
  assert.equal(detail.status, 200)
  assert.equal(detail.body.messages.length, 2)
  assert.equal(detail.body.messages[1].status, 'error')
  assert.ok(detail.body.messages[1].errorCode)
})

test('AIH 6. Admin chỉ thấy thống kê, không đọc được nội dung hội thoại qua API quản trị', async () => {
  const { env } = createSuite()
  await enableAi(env)
  const user = await registerUser(env, 'privacy-hist@example.com')

  stubFetch('SELECT 42;')
  let conversationId = ''
  try {
    const reply = await user.client.post('/api/ai/chat', { prompt: 'Nội dung tuyệt mật của người dùng' })
    conversationId = String(reply.body.conversationId)
  } finally {
    restoreFetch()
  }

  const { client: admin, response } = await loginAdmin(env, ADMIN_SECRET)
  assert.equal(response.status, 200)

  const overview = await admin.get('/api/admin/ai')
  assert.equal(overview.status, 200)
  const serialized = JSON.stringify(overview.body)
  assert.ok(!serialized.includes('Nội dung tuyệt mật'), 'tổng quan AI không lộ nội dung chat')
  assert.ok(!serialized.includes(conversationId), 'không lộ id hội thoại người dùng')

  // API quản trị cũng không có đường đọc hội thoại người dùng.
  const direct = await admin.get(`/api/admin/ai/conversations/${conversationId}`)
  assert.notEqual(direct.status, 200)
})
