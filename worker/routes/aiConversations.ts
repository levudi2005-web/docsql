import type { RouteContext } from '../types.ts'
import { guardUser } from '../lib/guards.ts'
import { errorResponse, jsonResponse, readJson, stringField } from '../lib/http.ts'
import {
  createConversation,
  deleteConversation,
  findConversation,
  listConversations,
  listMessages,
  pruneConversations,
  updateConversation,
  MAX_CONVERSATIONS_PER_USER,
  type ConversationRow,
  type MessageRow,
} from '../repo/conversations.ts'

/**
 * Lịch sử hội thoại AI của riêng từng người dùng.
 *
 * Mọi truy vấn đều lọc theo `user_id` của phiên đã xác thực ở backend, nên
 * người dùng chỉ thấy — và chỉ xoá được — hội thoại của chính mình. Quản trị
 * viên dùng API thống kê riêng, không đọc nội dung hội thoại qua đường này.
 */

function conversationView(row: ConversationRow, messageCount = 0): Record<string, unknown> {
  return {
    id: row.id,
    title: row.title,
    provider: row.provider_slug,
    model: row.model_key,
    messageCount,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function messageView(row: MessageRow): Record<string, unknown> {
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    status: row.status,
    errorCode: row.error_code,
    promptTokens: row.prompt_tokens,
    completionTokens: row.completion_tokens,
    latencyMs: row.latency_ms,
    createdAt: row.created_at,
  }
}

/** GET /api/ai/conversations — danh sách hội thoại của tôi. */
export async function handleListConversations(ctx: RouteContext): Promise<Response> {
  const guarded = await guardUser(ctx)
  if (!guarded.ok) return guarded.response

  const rows = await listConversations(ctx.env, guarded.session.userId, MAX_CONVERSATIONS_PER_USER)
  return jsonResponse({
    conversations: rows.map((row) => conversationView(row, Number(row.message_count ?? 0))),
  })
}

/** POST /api/ai/conversations — mở hội thoại mới (rỗng). */
export async function handleCreateConversation(ctx: RouteContext): Promise<Response> {
  const guarded = await guardUser(ctx)
  if (!guarded.ok) return guarded.response

  const body = await readJson<Record<string, unknown>>(ctx.request)
  const title = stringField(body, 'title', 80)
  const row = await createConversation(ctx.env, { userId: guarded.session.userId, title })
  if (ctx.ctx?.waitUntil) ctx.ctx.waitUntil(pruneConversations(ctx.env, guarded.session.userId))
  return jsonResponse({ conversation: conversationView(row, 0) }, { status: 201 })
}

/** GET /api/ai/conversations/:id — nội dung một hội thoại của tôi. */
export async function handleGetConversation(ctx: RouteContext): Promise<Response> {
  const guarded = await guardUser(ctx)
  if (!guarded.ok) return guarded.response

  const row = await findConversation(ctx.env, ctx.params.id)
  if (!row || row.user_id !== guarded.session.userId) return errorResponse('not_found')
  const messages = await listMessages(ctx.env, row.id)
  return jsonResponse({
    conversation: conversationView(row, messages.length),
    messages: messages.map(messageView),
  })
}

/** PATCH /api/ai/conversations/:id — đổi tên hội thoại. */
export async function handleRenameConversation(ctx: RouteContext): Promise<Response> {
  const guarded = await guardUser(ctx)
  if (!guarded.ok) return guarded.response

  const existing = await findConversation(ctx.env, ctx.params.id)
  if (!existing || existing.user_id !== guarded.session.userId) return errorResponse('not_found')

  const body = await readJson<Record<string, unknown>>(ctx.request)
  if (!body) return errorResponse('bad_request')
  const title = stringField(body, 'title', 80)
  if (!title) return errorResponse('bad_request', { message: 'title_required' })

  const updated = await updateConversation(ctx.env, existing.id, { title })
  if (!updated) return errorResponse('not_found')
  return jsonResponse({ conversation: conversationView(updated) })
}

/** DELETE /api/ai/conversations/:id — xoá hội thoại của tôi (kèm toàn bộ tin nhắn). */
export async function handleDeleteConversation(ctx: RouteContext): Promise<Response> {
  const guarded = await guardUser(ctx)
  if (!guarded.ok) return guarded.response

  const existing = await findConversation(ctx.env, ctx.params.id)
  if (!existing || existing.user_id !== guarded.session.userId) return errorResponse('not_found')
  await deleteConversation(ctx.env, existing.id)
  return jsonResponse({ ok: true })
}
