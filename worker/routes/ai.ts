import type { RouteContext } from '../types.ts'
import { runAiGateway } from '../lib/aiGateway.ts'
import { loadAiSettings } from '../lib/aiSettings.ts'
import { sanitizeAiInput } from '../lib/aiRedact.ts'
import { guardUser } from '../lib/guards.ts'
import { errorResponse, jsonResponse, readJson } from '../lib/http.ts'
import { pickTargetModel } from '../repo/ai.ts'
import {
  appendMessage,
  createConversation,
  findConversation,
  listMessages,
  pruneConversations,
  titleFromPrompt,
  updateConversation,
  MAX_CONVERSATIONS_PER_USER,
} from '../repo/conversations.ts'

/**
 * Cổng AI dành cho người dùng. Mọi yêu cầu đều cần phiên User hợp lệ và đều bị
 * chi phối bởi công tắc `AI SYSTEM` cùng hạn mức do Admin đặt — chặn ở backend,
 * không phụ thuộc giao diện.
 */

const SYSTEM_PROMPT = [
  'You are USaD SQL Studio assistant. Answer in the language of the question.',
  'Be concise and practical: give SQL, schema advice or short steps. Never invent tables that are not in the provided schema.',
].join(' ')

type IncomingMessage = { role?: unknown; content?: unknown }

function readMessages(body: Record<string, unknown> | null): Array<{ role: 'system' | 'user' | 'assistant'; content: string }> {
  const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = []
  if (typeof body?.prompt === 'string' && body.prompt.trim()) {
    messages.push({ role: 'user', content: body.prompt.trim().slice(0, 4_000) })
    return messages
  }
  const raw = Array.isArray(body?.messages) ? (body.messages as IncomingMessage[]) : []
  for (const item of raw.slice(-20)) {
    const content = typeof item?.content === 'string' ? item.content.trim().slice(0, 4_000) : ''
    if (!content) continue
    const role = item.role === 'assistant' ? 'assistant' : 'user'
    messages.push({ role, content })
  }
  return messages
}

/** GET /api/ai/status — giao diện biết AI đang bật hay tạm ngưng (trạng thái thật từ DB). */
export async function handleAiStatus(ctx: RouteContext): Promise<Response> {
  const guarded = await guardUser(ctx)
  if (!guarded.ok) return guarded.response

  const settings = await loadAiSettings(ctx.env)
  const target = await pickTargetModel(ctx.env)
  return jsonResponse({
    enabled: settings.enabled,
    ready: Boolean(target),
    disabledReason: settings.disabledReason,
    provider: target ? { slug: target.provider.slug, name: target.provider.name } : null,
    model: target ? target.model.model_key : null,
    limits: {
      dailyCalls: settings.dailyCallLimit,
      userDailyCalls: settings.userDailyCallLimit,
      dailyTokens: settings.dailyTokenLimit,
    },
  })
}

/** Số lượt hội thoại gần nhất được gửi kèm làm ngữ cảnh cho DeepSeek. */
const HISTORY_TURNS = 10

/**
 * POST /api/ai/chat — trợ lý AI thật, đi qua gateway (công tắc + hạn mức + log).
 *
 * Lịch sử hội thoại nằm ở D1 và luôn được đọc theo `user_id` của phiên; client
 * chỉ gửi câu hỏi hiện tại nên không thể chèn vai trò giả vào ngữ cảnh của
 * người khác. Mọi nội dung đi ra khỏi Worker đều bị lọc bí mật trước.
 */
export async function handleAiChat(ctx: RouteContext): Promise<Response> {
  const guarded = await guardUser(ctx)
  if (!guarded.ok) return guarded.response

  const body = await readJson<Record<string, unknown>>(ctx.request)
  if (!body) return errorResponse('bad_request')
  const question = readMessages(body)
  if (!question.length) return errorResponse('bad_request', { message: 'messages_required' })

  // Chỉ nhận đúng một câu hỏi hiện tại; các lượt trước lấy từ lịch sử đã lưu.
  const current = [...question].reverse().find((item) => item.role === 'user')
  if (!current) return errorResponse('bad_request', { message: 'messages_required' })
  const currentText = sanitizeAiInput(current.content, 4_000)
  if (!currentText) return errorResponse('bad_request', { message: 'messages_required' })

  const context = sanitizeAiInput(typeof body.context === 'string' ? body.context : '', 6_000)
  const userId = guarded.session.userId

  let conversation = null
  const requestedId = typeof body.conversationId === 'string' ? body.conversationId.slice(0, 64) : ''
  if (requestedId) {
    const found = await findConversation(ctx.env, requestedId)
    // Hội thoại của người khác ⇒ 404, không tiết lộ là có tồn tại.
    if (!found || found.user_id !== userId) return errorResponse('not_found')
    conversation = found
  }

  let created = false
  if (!conversation) {
    conversation = await createConversation(ctx.env, { userId, title: titleFromPrompt(currentText) })
    created = true
  }

  const history = created
    ? []
    : (await listMessages(ctx.env, conversation.id, HISTORY_TURNS * 2))
      .filter((message) => message.status === 'ok')
      .slice(-HISTORY_TURNS)
      .map((message) => ({ role: message.role, content: message.content }))

  const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
    { role: 'system', content: SYSTEM_PROMPT },
    ...(context ? [{ role: 'system' as const, content: `Database context:\n${context}` }] : []),
    ...history,
    { role: 'user' as const, content: currentText },
  ]

  await appendMessage(ctx.env, { conversationId: conversation.id, userId, role: 'user', content: currentText })

  const outcome = await runAiGateway(ctx.env, {
    feature: 'assistant',
    messages,
    userId,
    userEmail: guarded.session.email,
    ip: ctx.ip,
    maxTokens: 700,
    temperature: 0.2,
  })

  if (!outcome.ok) {
    await appendMessage(ctx.env, {
      conversationId: conversation.id,
      userId,
      role: 'assistant',
      content: outcome.message,
      status: 'error',
      errorCode: outcome.code,
    })
    // Vẫn trả `conversationId` để giao diện hiển thị lỗi ngay trong hội thoại vừa tạo.
    const failure = errorResponse(outcome.code, { message: outcome.message })
    const failureBody = (await failure.json()) as Record<string, unknown>
    const retryAfter = failure.headers.get('retry-after')
    return jsonResponse(
      { ...failureBody, conversationId: conversation.id },
      { status: failure.status, headers: retryAfter ? { 'retry-after': retryAfter } : {} },
    )
  }

  await appendMessage(ctx.env, {
    conversationId: conversation.id,
    userId,
    role: 'assistant',
    content: outcome.reply,
    promptTokens: outcome.promptTokens,
    completionTokens: outcome.completionTokens,
    latencyMs: outcome.latencyMs,
  })
  await updateConversation(ctx.env, conversation.id, {
    providerSlug: outcome.providerSlug,
    modelKey: outcome.modelKey,
  })
  if (created && ctx.ctx?.waitUntil) ctx.ctx.waitUntil(pruneConversations(ctx.env, userId, MAX_CONVERSATIONS_PER_USER))

  return jsonResponse({
    reply: outcome.reply,
    provider: outcome.providerSlug,
    model: outcome.modelKey,
    fallbackFrom: outcome.fallbackFrom,
    conversationId: conversation.id,
    usage: {
      promptTokens: outcome.promptTokens,
      completionTokens: outcome.completionTokens,
      totalTokens: outcome.totalTokens,
      latencyMs: outcome.latencyMs,
    },
  })
}

