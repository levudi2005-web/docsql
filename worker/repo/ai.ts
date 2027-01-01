import type { Env } from '../types.ts'
import { generateToken } from '../lib/crypto.ts'
import { nowSeconds } from '../lib/http.ts'

/**
 * Kho dữ liệu của trung tâm AI. Mọi truy vấn chạy trên D1 thật; không có số liệu
 * mẫu. `estimated_cost_micros` chỉ được tính khi model đã có bảng giá, ngược lại
 * để NULL để báo cáo trung thực.
 */

export type AiProviderRow = {
  id: string
  slug: string
  name: string
  kind: string
  base_url: string
  default_model: string | null
  is_enabled: number
  health: 'unknown' | 'ok' | 'error'
  health_message: string | null
  last_checked_at: number | null
  daily_call_limit: number
  daily_token_limit: number
  priority: number
  created_at: number
  updated_at: number
  created_by: string | null
}

export type ProviderStats = AiProviderRow & {
  calls: number
  success_calls: number
  tokens: number
  avg_latency_ms: number | null
  active_keys: number
  enabled_models: number
}

export type AiModelRow = {
  id: string
  provider_id: string
  model_key: string
  display_name: string
  is_enabled: number
  is_default: number
  context_window: number | null
  supports_tools: number
  supports_vision: number
  supports_streaming: number
  input_cost_micros: number | null
  output_cost_micros: number | null
  daily_call_limit: number
  created_at: number
  updated_at: number
  created_by: string | null
}

export type AiCredentialRow = {
  id: string
  provider_id: string
  name: string
  key_cipher: string
  key_iv: string
  key_masked: string
  key_fingerprint: string
  status: 'active' | 'disabled' | 'revoked'
  created_at: number
  created_by: string | null
  expires_at: number | null
  last_used_at: number | null
  use_count: number
  last_verified_at: number | null
  last_verify_message: string | null
  revoked_at: number | null
  revoked_by: string | null
  revoke_reason: string | null
}

export type AiUsageRow = {
  id: number
  created_at: number
  user_id: string | null
  user_email: string | null
  provider_id: string | null
  provider_slug: string | null
  model_key: string | null
  feature: string
  status: 'success' | 'error'
  error_code: string | null
  http_status: number | null
  prompt_tokens: number
  completion_tokens: number
  total_tokens: number
  latency_ms: number
  credential_id: string | null
  request_id: string | null
  estimated_cost_micros: number | null
  fallback_from: string | null
  ip: string | null
}

/** Thông tin key trả về cho Admin — tuyệt đối không có ciphertext/nonce. */
export type PublicCredential = Omit<AiCredentialRow, 'key_cipher' | 'key_iv'>

export function publicCredential(row: AiCredentialRow): PublicCredential {
  return {
    id: row.id,
    provider_id: row.provider_id,
    name: row.name,
    key_masked: row.key_masked,
    key_fingerprint: row.key_fingerprint,
    status: row.status,
    created_at: row.created_at,
    created_by: row.created_by,
    expires_at: row.expires_at,
    last_used_at: row.last_used_at,
    use_count: row.use_count,
    last_verified_at: row.last_verified_at,
    last_verify_message: row.last_verify_message,
    revoked_at: row.revoked_at,
    revoked_by: row.revoked_by,
    revoke_reason: row.revoke_reason,
  }
}

// ------------------------------------------------------------------ provider ---
export async function listProviders(env: Env, since = nowSeconds() - 30 * 86_400): Promise<ProviderStats[]> {
  const rows = await env.DB.prepare(
    'SELECT p.*, '
    + 'COALESCE(u.calls, 0) AS calls, COALESCE(u.success_calls, 0) AS success_calls, '
    + 'COALESCE(u.tokens, 0) AS tokens, u.avg_latency_ms AS avg_latency_ms, '
    + "(SELECT COUNT(*) FROM ai_credentials c WHERE c.provider_id = p.id AND c.status = 'active') AS active_keys, "
    + '(SELECT COUNT(*) FROM ai_models m WHERE m.provider_id = p.id AND m.is_enabled = 1) AS enabled_models '
    + 'FROM ai_providers p LEFT JOIN ('
    + 'SELECT provider_id, COUNT(*) AS calls, '
    + "SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) AS success_calls, "
    + 'COALESCE(SUM(total_tokens), 0) AS tokens, AVG(latency_ms) AS avg_latency_ms '
    + 'FROM ai_usage_logs WHERE created_at > ? GROUP BY provider_id'
    + ') u ON u.provider_id = p.id ORDER BY p.priority ASC, p.name ASC',
  ).bind(since).all<ProviderStats>()
  return rows.results
}

export async function findProvider(env: Env, id: string): Promise<AiProviderRow | null> {
  return env.DB.prepare('SELECT * FROM ai_providers WHERE id = ?').bind(id).first<AiProviderRow>()
}

export async function findProviderBySlug(env: Env, slug: string): Promise<AiProviderRow | null> {
  return env.DB.prepare('SELECT * FROM ai_providers WHERE slug = ?').bind(slug).first<AiProviderRow>()
}

export type ProviderInput = {
  slug: string
  name: string
  kind: string
  baseUrl: string
  defaultModel: string | null
  dailyCallLimit: number
  dailyTokenLimit: number
  priority: number
  createdBy: string | null
}

export async function createProvider(env: Env, input: ProviderInput): Promise<AiProviderRow> {
  const now = nowSeconds()
  const id = `aip_${generateToken(9)}`
  await env.DB.prepare(
    'INSERT INTO ai_providers (id, slug, name, kind, base_url, default_model, is_enabled, health, daily_call_limit, '
    + 'daily_token_limit, priority, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(
    id, input.slug, input.name, input.kind, input.baseUrl, input.defaultModel, 'unknown',
    input.dailyCallLimit, input.dailyTokenLimit, input.priority, now, now, input.createdBy,
  ).run()
  const created = await findProvider(env, id)
  if (!created) throw new Error('provider_insert_failed')
  return created
}

export type ProviderPatch = Partial<{
  name: string
  baseUrl: string
  defaultModel: string | null
  isEnabled: boolean
  dailyCallLimit: number
  dailyTokenLimit: number
  priority: number
}>

export async function updateProvider(env: Env, id: string, patch: ProviderPatch): Promise<AiProviderRow | null> {
  const existing = await findProvider(env, id)
  if (!existing) return null
  const next: AiProviderRow = {
    ...existing,
    name: patch.name ?? existing.name,
    base_url: patch.baseUrl ?? existing.base_url,
    default_model: patch.defaultModel === undefined ? existing.default_model : patch.defaultModel,
    is_enabled: patch.isEnabled === undefined ? existing.is_enabled : patch.isEnabled ? 1 : 0,
    daily_call_limit: patch.dailyCallLimit ?? existing.daily_call_limit,
    daily_token_limit: patch.dailyTokenLimit ?? existing.daily_token_limit,
    priority: patch.priority ?? existing.priority,
    updated_at: nowSeconds(),
  }
  await env.DB.prepare(
    'UPDATE ai_providers SET name = ?, base_url = ?, default_model = ?, is_enabled = ?, daily_call_limit = ?, '
    + 'daily_token_limit = ?, priority = ?, updated_at = ? WHERE id = ?',
  ).bind(
    next.name, next.base_url, next.default_model, next.is_enabled, next.daily_call_limit,
    next.daily_token_limit, next.priority, next.updated_at, id,
  ).run()
  return next
}

export async function setProviderHealth(env: Env, id: string, health: 'unknown' | 'ok' | 'error', message: string): Promise<void> {
  const now = nowSeconds()
  await env.DB.prepare('UPDATE ai_providers SET health = ?, health_message = ?, last_checked_at = ?, updated_at = ? WHERE id = ?')
    .bind(health, message.slice(0, 200), now, now, id).run()
}

export async function deleteProvider(env: Env, id: string): Promise<boolean> {
  const result = await env.DB.prepare('DELETE FROM ai_providers WHERE id = ?').bind(id).run()
  return Number(result.meta.changes ?? 0) > 0
}

// --------------------------------------------------------------------- model ---
export async function listModels(env: Env, providerId?: string): Promise<AiModelRow[]> {
  if (providerId) {
    const rows = await env.DB.prepare('SELECT * FROM ai_models WHERE provider_id = ? ORDER BY is_default DESC, display_name ASC')
      .bind(providerId).all<AiModelRow>()
    return rows.results
  }
  const rows = await env.DB.prepare('SELECT * FROM ai_models ORDER BY provider_id ASC, is_default DESC, display_name ASC')
    .all<AiModelRow>()
  return rows.results
}

export async function findModel(env: Env, id: string): Promise<AiModelRow | null> {
  return env.DB.prepare('SELECT * FROM ai_models WHERE id = ?').bind(id).first<AiModelRow>()
}

export type ModelInput = {
  providerId: string
  modelKey: string
  displayName: string
  contextWindow: number | null
  supportsTools: boolean
  supportsVision: boolean
  supportsStreaming: boolean
  inputCostMicros: number | null
  outputCostMicros: number | null
  dailyCallLimit: number
  createdBy: string | null
}

export async function createModel(env: Env, input: ModelInput): Promise<AiModelRow> {
  const now = nowSeconds()
  const id = `aim_${generateToken(9)}`
  await env.DB.prepare(
    'INSERT INTO ai_models (id, provider_id, model_key, display_name, is_enabled, is_default, context_window, supports_tools, '
    + 'supports_vision, supports_streaming, input_cost_micros, output_cost_micros, daily_call_limit, created_at, updated_at, created_by) '
    + 'VALUES (?, ?, ?, ?, 1, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(
    id, input.providerId, input.modelKey, input.displayName, input.contextWindow,
    input.supportsTools ? 1 : 0, input.supportsVision ? 1 : 0, input.supportsStreaming ? 1 : 0,
    input.inputCostMicros, input.outputCostMicros, input.dailyCallLimit, now, now, input.createdBy,
  ).run()
  const created = await findModel(env, id)
  if (!created) throw new Error('model_insert_failed')
  return created
}

export type ModelPatch = Partial<{
  displayName: string
  modelKey: string
  isEnabled: boolean
  contextWindow: number | null
  supportsTools: boolean
  supportsVision: boolean
  supportsStreaming: boolean
  inputCostMicros: number | null
  outputCostMicros: number | null
  dailyCallLimit: number
}>

export async function updateModel(env: Env, id: string, patch: ModelPatch): Promise<AiModelRow | null> {
  const existing = await findModel(env, id)
  if (!existing) return null
  const flag = (value: boolean | undefined, current: number): number => (value === undefined ? current : value ? 1 : 0)
  const next: AiModelRow = {
    ...existing,
    model_key: patch.modelKey ?? existing.model_key,
    display_name: patch.displayName ?? existing.display_name,
    is_enabled: flag(patch.isEnabled, existing.is_enabled),
    context_window: patch.contextWindow === undefined ? existing.context_window : patch.contextWindow,
    supports_tools: flag(patch.supportsTools, existing.supports_tools),
    supports_vision: flag(patch.supportsVision, existing.supports_vision),
    supports_streaming: flag(patch.supportsStreaming, existing.supports_streaming),
    input_cost_micros: patch.inputCostMicros === undefined ? existing.input_cost_micros : patch.inputCostMicros,
    output_cost_micros: patch.outputCostMicros === undefined ? existing.output_cost_micros : patch.outputCostMicros,
    daily_call_limit: patch.dailyCallLimit ?? existing.daily_call_limit,
    updated_at: nowSeconds(),
  }
  await env.DB.prepare(
    'UPDATE ai_models SET model_key = ?, display_name = ?, is_enabled = ?, context_window = ?, supports_tools = ?, '
    + 'supports_vision = ?, supports_streaming = ?, input_cost_micros = ?, output_cost_micros = ?, daily_call_limit = ?, '
    + 'updated_at = ? WHERE id = ?',
  ).bind(
    next.model_key, next.display_name, next.is_enabled, next.context_window, next.supports_tools,
    next.supports_vision, next.supports_streaming, next.input_cost_micros, next.output_cost_micros,
    next.daily_call_limit, next.updated_at, id,
  ).run()
  return next
}

/** Chỉ một model mặc định trong toàn hệ thống. */
export async function setDefaultModel(env: Env, id: string): Promise<AiModelRow | null> {
  const model = await findModel(env, id)
  if (!model) return null
  const now = nowSeconds()
  await env.DB.batch([
    env.DB.prepare('UPDATE ai_models SET is_default = 0, updated_at = ? WHERE is_default = 1').bind(now),
    env.DB.prepare('UPDATE ai_models SET is_default = 1, is_enabled = 1, updated_at = ? WHERE id = ?').bind(now, id),
  ])
  return { ...model, is_default: 1, is_enabled: 1 }
}

export async function deleteModel(env: Env, id: string): Promise<boolean> {
  const result = await env.DB.prepare('DELETE FROM ai_models WHERE id = ?').bind(id).run()
  return Number(result.meta.changes ?? 0) > 0
}

// ---------------------------------------------------------------- credential ---
export async function listCredentials(env: Env, providerId?: string): Promise<AiCredentialRow[]> {
  if (providerId) {
    const rows = await env.DB.prepare('SELECT * FROM ai_credentials WHERE provider_id = ? ORDER BY created_at DESC')
      .bind(providerId).all<AiCredentialRow>()
    return rows.results
  }
  const rows = await env.DB.prepare('SELECT * FROM ai_credentials ORDER BY created_at DESC').all<AiCredentialRow>()
  return rows.results
}

export async function findCredential(env: Env, id: string): Promise<AiCredentialRow | null> {
  return env.DB.prepare('SELECT * FROM ai_credentials WHERE id = ?').bind(id).first<AiCredentialRow>()
}

export type CredentialInsert = {
  providerId: string
  name: string
  keyCipher: string
  keyIv: string
  keyMasked: string
  keyFingerprint: string
  expiresAt: number | null
  createdBy: string | null
}

export async function insertCredential(env: Env, input: CredentialInsert): Promise<AiCredentialRow> {
  const now = nowSeconds()
  const id = `aik_${generateToken(9)}`
  await env.DB.prepare(
    'INSERT INTO ai_credentials (id, provider_id, name, key_cipher, key_iv, key_masked, key_fingerprint, status, '
    + 'created_at, created_by, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(
    id, input.providerId, input.name, input.keyCipher, input.keyIv, input.keyMasked, input.keyFingerprint,
    'active', now, input.createdBy, input.expiresAt,
  ).run()
  const created = await findCredential(env, id)
  if (!created) throw new Error('credential_insert_failed')
  return created
}

export async function updateCredentialMeta(
  env: Env,
  id: string,
  patch: { name?: string; expiresAt?: number | null; status?: 'active' | 'disabled' },
): Promise<AiCredentialRow | null> {
  const existing = await findCredential(env, id)
  if (!existing) return null
  const next: AiCredentialRow = {
    ...existing,
    name: patch.name ?? existing.name,
    expires_at: patch.expiresAt === undefined ? existing.expires_at : patch.expiresAt,
    status: patch.status ?? existing.status,
  }
  await env.DB.prepare('UPDATE ai_credentials SET name = ?, expires_at = ?, status = ? WHERE id = ?')
    .bind(next.name, next.expires_at, next.status, id).run()
  return next
}

/** Thu hồi: xoá luôn ciphertext để không thể khôi phục, nhưng giữ lại dòng kiểm toán. */
export async function revokeCredential(env: Env, id: string, actorId: string | null, reason: string): Promise<boolean> {
  const now = nowSeconds()
  const result = await env.DB.prepare(
    "UPDATE ai_credentials SET status = 'revoked', key_cipher = '', key_iv = '', revoked_at = ?, revoked_by = ?, "
    + 'revoke_reason = ? WHERE id = ? AND status != \'revoked\'',
  ).bind(now, actorId, reason.slice(0, 120), id).run()
  return Number(result.meta.changes ?? 0) > 0
}

export async function deleteCredential(env: Env, id: string): Promise<boolean> {
  const result = await env.DB.prepare('DELETE FROM ai_credentials WHERE id = ?').bind(id).run()
  return Number(result.meta.changes ?? 0) > 0
}

export async function markCredentialUsed(env: Env, id: string): Promise<void> {
  await env.DB.prepare('UPDATE ai_credentials SET last_used_at = ?, use_count = use_count + 1 WHERE id = ?')
    .bind(nowSeconds(), id).run()
}

export async function markCredentialVerified(env: Env, id: string, message: string): Promise<void> {
  await env.DB.prepare('UPDATE ai_credentials SET last_verified_at = ?, last_verify_message = ? WHERE id = ?')
    .bind(nowSeconds(), message.slice(0, 200), id).run()
}

/** Key đang dùng được cho một provider: active, chưa hết hạn, ưu tiên key mới nhất. */
export async function activeCredentialFor(env: Env, providerId: string): Promise<AiCredentialRow | null> {
  const now = nowSeconds()
  return env.DB.prepare(
    "SELECT * FROM ai_credentials WHERE provider_id = ? AND status = 'active' AND key_cipher != '' "
    + 'AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at DESC LIMIT 1',
  ).bind(providerId, now).first<AiCredentialRow>()
}

// --------------------------------------------------------------- usage logs ---
export type UsageInput = {
  userId: string | null
  userEmail: string | null
  providerId: string | null
  providerSlug: string | null
  modelKey: string | null
  feature: string
  status: 'success' | 'error'
  errorCode: string | null
  httpStatus: number | null
  promptTokens: number
  completionTokens: number
  latencyMs: number
  credentialId: string | null
  requestId: string | null
  estimatedCostMicros: number | null
  fallbackFrom: string | null
  ip: string | null
}

export async function insertUsage(env: Env, input: UsageInput): Promise<void> {
  await env.DB.prepare(
    'INSERT INTO ai_usage_logs (created_at, user_id, user_email, provider_id, provider_slug, model_key, feature, status, '
    + 'error_code, http_status, prompt_tokens, completion_tokens, total_tokens, latency_ms, credential_id, request_id, '
    + 'estimated_cost_micros, fallback_from, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(
    nowSeconds(), input.userId, input.userEmail, input.providerId, input.providerSlug, input.modelKey,
    input.feature, input.status, input.errorCode, input.httpStatus, input.promptTokens, input.completionTokens,
    input.promptTokens + input.completionTokens, input.latencyMs, input.credentialId, input.requestId,
    input.estimatedCostMicros, input.fallbackFrom, input.ip,
  ).run()
}

export type UsageFilters = {
  from: number
  to: number
  status?: string
  provider?: string
  model?: string
  userId?: string
  feature?: string
  query?: string
}

function usageWhere(filters: UsageFilters): { where: string; params: unknown[] } {
  const clauses = ['created_at >= ?', 'created_at <= ?']
  const params: unknown[] = [filters.from, filters.to]
  if (filters.status === 'success' || filters.status === 'error') {
    clauses.push('status = ?')
    params.push(filters.status)
  }
  if (filters.provider) {
    clauses.push('provider_slug = ?')
    params.push(filters.provider)
  }
  if (filters.model) {
    clauses.push('model_key = ?')
    params.push(filters.model)
  }
  if (filters.userId) {
    clauses.push('user_id = ?')
    params.push(filters.userId)
  }
  if (filters.feature) {
    clauses.push('feature = ?')
    params.push(filters.feature)
  }
  if (filters.query) {
    const pattern = `%${filters.query.replace(/[%_]/g, (match) => `\\${match}`)}%`
    clauses.push("(COALESCE(user_email, '') LIKE ? ESCAPE '\\' OR feature LIKE ? ESCAPE '\\' OR COALESCE(error_code, '') LIKE ? ESCAPE '\\' OR COALESCE(model_key, '') LIKE ? ESCAPE '\\')")
    params.push(pattern, pattern, pattern, pattern)
  }
  return { where: `WHERE ${clauses.join(' AND ')}`, params }
}

export async function listUsage(
  env: Env,
  filters: UsageFilters,
  limit: number,
  offset: number,
): Promise<{ rows: AiUsageRow[]; total: number }> {
  const { where, params } = usageWhere(filters)
  const total = await env.DB.prepare(`SELECT COUNT(*) AS total FROM ai_usage_logs ${where}`)
    .bind(...params).first<{ total: number }>()
  const rows = await env.DB.prepare(`SELECT * FROM ai_usage_logs ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
    .bind(...params, limit, offset).all<AiUsageRow>()
  return { rows: rows.results, total: Number(total?.total ?? 0) }
}

export async function findUsage(env: Env, id: number): Promise<AiUsageRow | null> {
  return env.DB.prepare('SELECT * FROM ai_usage_logs WHERE id = ?').bind(id).first<AiUsageRow>()
}

export type UsageTotals = {
  calls: number
  success: number
  errors: number
  prompt_tokens: number
  completion_tokens: number
  total_tokens: number
  avg_latency_ms: number
  estimated_cost_micros: number
  priced_calls: number
}

export async function usageTotals(env: Env, filters: UsageFilters): Promise<UsageTotals> {
  const { where, params } = usageWhere(filters)
  const row = await env.DB.prepare(
    'SELECT COUNT(*) AS calls, '
    + "COALESCE(SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END), 0) AS success, "
    + "COALESCE(SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END), 0) AS errors, "
    + 'COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens, COALESCE(SUM(completion_tokens), 0) AS completion_tokens, '
    + 'COALESCE(SUM(total_tokens), 0) AS total_tokens, COALESCE(AVG(latency_ms), 0) AS avg_latency_ms, '
    + 'COALESCE(SUM(estimated_cost_micros), 0) AS estimated_cost_micros, '
    + 'COALESCE(SUM(CASE WHEN estimated_cost_micros IS NOT NULL THEN 1 ELSE 0 END), 0) AS priced_calls '
    + `FROM ai_usage_logs ${where}`,
  ).bind(...params).first<UsageTotals>()
  return {
    calls: Number(row?.calls ?? 0),
    success: Number(row?.success ?? 0),
    errors: Number(row?.errors ?? 0),
    prompt_tokens: Number(row?.prompt_tokens ?? 0),
    completion_tokens: Number(row?.completion_tokens ?? 0),
    total_tokens: Number(row?.total_tokens ?? 0),
    avg_latency_ms: Number(row?.avg_latency_ms ?? 0),
    estimated_cost_micros: Number(row?.estimated_cost_micros ?? 0),
    priced_calls: Number(row?.priced_calls ?? 0),
  }
}

export type UsageBucket = {
  label: string
  calls: number
  success: number
  errors: number
  tokens: number
}

/** Gom số liệu theo ngày hoặc theo giờ (tuỳ độ dài khoảng thời gian). */
export async function usageSeries(env: Env, filters: UsageFilters, bucket: 'hour' | 'day'): Promise<UsageBucket[]> {
  const { where, params } = usageWhere(filters)
  const format = bucket === 'hour' ? '%Y-%m-%d %H:00' : '%Y-%m-%d'
  const rows = await env.DB.prepare(
    `SELECT strftime('${format}', created_at, 'unixepoch') AS label, COUNT(*) AS calls, `
    + "COALESCE(SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END), 0) AS success, "
    + "COALESCE(SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END), 0) AS errors, "
    + `COALESCE(SUM(total_tokens), 0) AS tokens FROM ai_usage_logs ${where} GROUP BY label ORDER BY label ASC`,
  ).bind(...params).all<UsageBucket>()
  return rows.results.map((row) => ({
    label: String(row.label ?? ''),
    calls: Number(row.calls ?? 0),
    success: Number(row.success ?? 0),
    errors: Number(row.errors ?? 0),
    tokens: Number(row.tokens ?? 0),
  }))
}

export type UsageGroup = {
  key: string
  label: string
  calls: number
  success: number
  errors: number
  tokens: number
  avg_latency_ms: number
}

const GROUP_COLUMNS = 'COUNT(*) AS calls, '
  + "COALESCE(SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END), 0) AS success, "
  + "COALESCE(SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END), 0) AS errors, "
  + 'COALESCE(SUM(total_tokens), 0) AS tokens, COALESCE(AVG(latency_ms), 0) AS avg_latency_ms '

export async function usageByProvider(env: Env, filters: UsageFilters): Promise<UsageGroup[]> {
  const { where, params } = usageWhere(filters)
  const rows = await env.DB.prepare(
    `SELECT COALESCE(provider_slug, 'unknown') AS label, ${GROUP_COLUMNS}`
    + `FROM ai_usage_logs ${where} GROUP BY label ORDER BY calls DESC LIMIT 20`,
  ).bind(...params).all<Omit<UsageGroup, 'key'>>()
  return rows.results.map((row) => ({ key: row.label, ...row }))
}

export async function usageByModel(env: Env, filters: UsageFilters): Promise<UsageGroup[]> {
  const { where, params } = usageWhere(filters)
  const rows = await env.DB.prepare(
    `SELECT COALESCE(model_key, 'unknown') AS label, ${GROUP_COLUMNS}`
    + `FROM ai_usage_logs ${where} GROUP BY label ORDER BY calls DESC LIMIT 20`,
  ).bind(...params).all<Omit<UsageGroup, 'key'>>()
  return rows.results.map((row) => ({ key: row.label, ...row }))
}

export async function usageByUser(env: Env, filters: UsageFilters): Promise<UsageGroup[]> {
  const { where, params } = usageWhere(filters)
  const rows = await env.DB.prepare(
    `SELECT COALESCE(user_id, 'anonymous') AS key, COALESCE(user_email, user_id, 'anonymous') AS label, ${GROUP_COLUMNS}`
    + `FROM ai_usage_logs ${where} GROUP BY key ORDER BY calls DESC LIMIT 20`,
  ).bind(...params).all<UsageGroup>()
  return rows.results
}

export async function usageForUser(env: Env, userId: string, since: number): Promise<{ calls: number; tokens: number }> {
  const row = await env.DB.prepare(
    'SELECT COUNT(*) AS calls, COALESCE(SUM(total_tokens), 0) AS tokens FROM ai_usage_logs WHERE user_id = ? AND created_at >= ?',
  ).bind(userId, since).first<{ calls: number; tokens: number }>()
  return { calls: Number(row?.calls ?? 0), tokens: Number(row?.tokens ?? 0) }
}

export async function countProviderUsageSince(env: Env, providerId: string, since: number): Promise<{ calls: number; tokens: number }> {
  const row = await env.DB.prepare(
    'SELECT COUNT(*) AS calls, COALESCE(SUM(total_tokens), 0) AS tokens FROM ai_usage_logs WHERE provider_id = ? AND created_at >= ?',
  ).bind(providerId, since).first<{ calls: number; tokens: number }>()
  return { calls: Number(row?.calls ?? 0), tokens: Number(row?.tokens ?? 0) }
}

export async function countModelCallsSince(env: Env, providerId: string, modelKey: string, since: number): Promise<number> {
  const row = await env.DB.prepare(
    'SELECT COUNT(*) AS calls FROM ai_usage_logs WHERE provider_id = ? AND model_key = ? AND created_at >= ?',
  ).bind(providerId, modelKey, since).first<{ calls: number }>()
  return Number(row?.calls ?? 0)
}

export async function countGlobalUsageSince(env: Env, since: number): Promise<{ calls: number; tokens: number }> {
  const row = await env.DB.prepare(
    'SELECT COUNT(*) AS calls, COALESCE(SUM(total_tokens), 0) AS tokens FROM ai_usage_logs WHERE created_at >= ?',
  ).bind(since).first<{ calls: number; tokens: number }>()
  return { calls: Number(row?.calls ?? 0), tokens: Number(row?.tokens ?? 0) }
}

// ------------------------------------------------------------- in-flight ------
export async function inflightStart(env: Env, id: string): Promise<void> {
  await env.DB.prepare('INSERT INTO ai_inflight (id, created_at) VALUES (?, ?)').bind(id, nowSeconds()).run()
}

export async function inflightEnd(env: Env, id: string): Promise<void> {
  await env.DB.prepare('DELETE FROM ai_inflight WHERE id = ?').bind(id).run()
}

export async function inflightCount(env: Env): Promise<number> {
  const row = await env.DB.prepare('SELECT COUNT(*) AS total FROM ai_inflight WHERE created_at > ?')
    .bind(nowSeconds() - 120).first<{ total: number }>()
  return Number(row?.total ?? 0)
}

/** Dọn log quá hạn lưu trữ (chạy sau mỗi lượt gọi, bỏ qua lỗi). */
export async function pruneUsage(env: Env, retentionDays: number): Promise<void> {
  try {
    const cutoff = nowSeconds() - Math.max(1, retentionDays) * 86_400
    await env.DB.prepare('DELETE FROM ai_usage_logs WHERE created_at < ?').bind(cutoff).run()
    await env.DB.prepare('DELETE FROM ai_inflight WHERE created_at < ?').bind(nowSeconds() - 600).run()
  } catch {
    // dọn dẹp chỉ là tối ưu
  }
}

// ------------------------------------------------------------ target picker ---
export type TargetModel = { provider: AiProviderRow; model: AiModelRow }

/**
 * Chọn cặp provider + model sẽ phục vụ yêu cầu: ưu tiên model mặc định, rồi
 * provider có `priority` nhỏ hơn. Bỏ qua mọi provider/model đang tắt.
 */
export async function pickTargetModel(
  env: Env,
  providerId?: string,
  modelKey?: string,
): Promise<TargetModel | null> {
  const clauses = ['m.is_enabled = 1', 'p.is_enabled = 1']
  const params: unknown[] = []
  if (providerId) {
    clauses.push('p.id = ?')
    params.push(providerId)
  }
  if (modelKey) {
    clauses.push('m.model_key = ?')
    params.push(modelKey)
  }
  const row = await env.DB.prepare(
    'SELECT m.id AS model_id FROM ai_models m JOIN ai_providers p ON p.id = m.provider_id '
    + `WHERE ${clauses.join(' AND ')} ORDER BY m.is_default DESC, p.priority ASC, m.display_name ASC LIMIT 1`,
  ).bind(...params).first<{ model_id: string }>()
  if (!row) return null
  const model = await findModel(env, row.model_id)
  if (!model) return null
  const provider = await findProvider(env, model.provider_id)
  if (!provider) return null
  return { provider, model }
}
