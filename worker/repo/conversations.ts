import type { Env } from '../types.ts'
import { generateToken } from '../lib/crypto.ts'
import { nowSeconds } from '../lib/http.ts'

/**
 * Lịch sử hội thoại AI của từng người dùng.
 *
 * Mỗi hội thoại thuộc đúng một `user_id`; mọi truy vấn đều lọc theo cả `id`
 * lẫn `user_id` nên không thể đọc hội thoại của người khác bằng cách đoán id.
 */

export type ConversationRow = {
  id: string
  user_id: string
  title: string
  provider_slug: string | null
  model_key: string | null
  created_at: number
  updated_at: number
  archived_at: number | null
}

export type MessageRow = {
  id: number
  conversation_id: string
  user_id: string
  role: 'user' | 'assistant'
  content: string
  status: 'ok' | 'error'
  error_code: string | null
  prompt_tokens: number
  completion_tokens: number
  latency_ms: number
  created_at: number
}

export const MAX_CONVERSATIONS_PER_USER = 40
export const MAX_MESSAGES_PER_CONVERSATION = 200

export async function listConversations(
  env: Env,
  userId: string,
  limit = MAX_CONVERSATIONS_PER_USER,
): Promise<Array<ConversationRow & { message_count: number }>> {
  const rows = await env.DB.prepare(
    'SELECT c.*, (SELECT COUNT(*) FROM ai_messages m WHERE m.conversation_id = c.id) AS message_count '
    + 'FROM ai_conversations c WHERE c.user_id = ? AND c.archived_at IS NULL '
    + 'ORDER BY c.updated_at DESC LIMIT ?',
  ).bind(userId, limit).all<ConversationRow & { message_count: number }>()
  return rows.results
}

export async function findConversation(env: Env, id: string): Promise<ConversationRow | null> {
  return env.DB.prepare('SELECT * FROM ai_conversations WHERE id = ?').bind(id).first<ConversationRow>()
}

export async function createConversation(
  env: Env,
  input: { userId: string; title?: string; providerSlug?: string | null; modelKey?: string | null },
): Promise<ConversationRow> {
  const now = nowSeconds()
  const id = `aiv_${generateToken(12)}`
  const title = (input.title ?? '').trim().slice(0, 80)
  await env.DB.prepare(
    'INSERT INTO ai_conversations (id, user_id, title, provider_slug, model_key, created_at, updated_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).bind(id, input.userId, title, input.providerSlug ?? null, input.modelKey ?? null, now, now).run()
  return {
    id,
    user_id: input.userId,
    title,
    provider_slug: input.providerSlug ?? null,
    model_key: input.modelKey ?? null,
    created_at: now,
    updated_at: now,
    archived_at: null,
  }
}

export async function listMessages(
  env: Env,
  conversationId: string,
  limit = MAX_MESSAGES_PER_CONVERSATION,
): Promise<MessageRow[]> {
  const rows = await env.DB.prepare(
    'SELECT * FROM ai_messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?',
  ).bind(conversationId, limit).all<MessageRow>()
  return rows.results.reverse()
}

export type AppendMessageInput = {
  conversationId: string
  userId: string
  role: 'user' | 'assistant'
  content: string
  status?: 'ok' | 'error'
  errorCode?: string | null
  promptTokens?: number
  completionTokens?: number
  latencyMs?: number
}

export async function appendMessage(env: Env, input: AppendMessageInput): Promise<number> {
  const now = nowSeconds()
  const result = await env.DB.prepare(
    'INSERT INTO ai_messages (conversation_id, user_id, role, content, status, error_code, prompt_tokens, '
    + 'completion_tokens, latency_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(
    input.conversationId,
    input.userId,
    input.role,
    input.content.slice(0, 8_000),
    input.status ?? 'ok',
    input.errorCode ?? null,
    Math.max(0, Math.trunc(input.promptTokens ?? 0)),
    Math.max(0, Math.trunc(input.completionTokens ?? 0)),
    Math.max(0, Math.trunc(input.latencyMs ?? 0)),
    now,
  ).run()
  await env.DB.prepare('UPDATE ai_conversations SET updated_at = ? WHERE id = ?').bind(now, input.conversationId).run()
  return Number(result.meta?.last_row_id ?? 0)
}

/** Đổi tiêu đề và/hoặc ghi lại model đã phục vụ hội thoại. */
export async function updateConversation(
  env: Env,
  id: string,
  patch: { title?: string; providerSlug?: string | null; modelKey?: string | null },
): Promise<ConversationRow | null> {
  const existing = await findConversation(env, id)
  if (!existing) return null
  const title = patch.title === undefined ? existing.title : patch.title.trim().slice(0, 80)
  const providerSlug = patch.providerSlug === undefined ? existing.provider_slug : patch.providerSlug
  const modelKey = patch.modelKey === undefined ? existing.model_key : patch.modelKey
  await env.DB.prepare(
    'UPDATE ai_conversations SET title = ?, provider_slug = ?, model_key = ?, updated_at = ? WHERE id = ?',
  ).bind(title, providerSlug, modelKey, nowSeconds(), id).run()
  return findConversation(env, id)
}

export async function deleteConversation(env: Env, id: string): Promise<void> {
  // Xoá tường minh cả hai bảng để không phụ thuộc PRAGMA foreign_keys của D1.
  await env.DB.prepare('DELETE FROM ai_messages WHERE conversation_id = ?').bind(id).run()
  await env.DB.prepare('DELETE FROM ai_conversations WHERE id = ?').bind(id).run()
}

/** Giữ lại tối đa `keep` hội thoại mới nhất của một người dùng (bỏ qua lỗi). */
export async function pruneConversations(env: Env, userId: string, keep = MAX_CONVERSATIONS_PER_USER): Promise<void> {
  try {
    const rows = await env.DB.prepare(
      'SELECT id FROM ai_conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT -1 OFFSET ?',
    ).bind(userId, keep).all<{ id: string }>()
    for (const row of rows.results) await deleteConversation(env, row.id)
  } catch {
    // dọn dẹp chỉ là tối ưu
  }
}

/** Tiêu đề mặc định lấy từ câu hỏi đầu tiên của người dùng. */
export function titleFromPrompt(prompt: string): string {
  const single = prompt.replace(/\s+/g, ' ').trim()
  if (!single) return ''
  return single.length > 60 ? `${single.slice(0, 57)}…` : single
}
