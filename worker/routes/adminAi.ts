import type { RouteContext } from '../types.ts'
import { auditEvent } from '../lib/audit.ts'
import { aiEncryptionConfigured, apiKeyFingerprint, decryptApiKey, encryptApiKey, maskApiKey } from '../lib/aiCrypto.ts'
import { probeProvider } from '../lib/aiGateway.ts'
import { AI_SETTING_BOUNDS, AI_SETTING_KEYS, loadAiSettings, updateAiSettings } from '../lib/aiSettings.ts'
import { PROVIDER_KINDS, providerKindInfo } from '../lib/aiProvider.ts'
import { clampInt, errorResponse, jsonResponse, nowSeconds, readJson, stringField, textResponse, toCsv } from '../lib/http.ts'
import { guardAdmin } from '../lib/guards.ts'
import * as repo from '../repo/ai.ts'

/**
 * API của trung tâm quản trị AI. Mọi handler đều đi qua `guardAdmin` (phiên
 * quản trị + CSRF + quyền RBAC); không có nhánh nào tin dữ liệu từ frontend.
 */

function slugify(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:'
  } catch {
    return false
  }
}

export function safeParse(value: unknown): unknown {
  if (typeof value !== 'string' || !value) return null
  try {
    return JSON.parse(value) as unknown
  } catch {
    return null
  }
}

export type UsageRange = { from: number; to: number; bucket: 'hour' | 'day'; label: string }

/** Khoảng thời gian cho thống kê/log: 24h | 7d | 30d | 90d | custom. */
export function parseUsageRange(url: URL): UsageRange {
  const now = nowSeconds()
  const label = (url.searchParams.get('range') ?? '7d').toLowerCase()
  const requestedTo = clampInt(url.searchParams.get('to'), now, 0, Number.MAX_SAFE_INTEGER)
  const to = requestedTo > 0 ? requestedTo : now
  const day = 86_400
  if (label === '24h') return { from: to - day, to, bucket: 'hour', label }
  if (label === '30d') return { from: to - 30 * day, to, bucket: 'day', label }
  if (label === '90d') return { from: to - 90 * day, to, bucket: 'day', label }
  if (label === 'custom') {
    const from = clampInt(url.searchParams.get('from'), to - 7 * day, 0, Number.MAX_SAFE_INTEGER)
    const safeFrom = from > 0 && from < to ? from : to - 7 * day
    return { from: safeFrom, to, bucket: to - safeFrom <= 2 * day ? 'hour' : 'day', label }
  }
  return { from: to - 7 * day, to, bucket: 'day', label: '7d' }
}

function usageFiltersFrom(url: URL, range: UsageRange): repo.UsageFilters {
  return {
    from: range.from,
    to: range.to,
    status: url.searchParams.get('status') ?? undefined,
    provider: url.searchParams.get('provider') ?? undefined,
    model: url.searchParams.get('model') ?? undefined,
    userId: url.searchParams.get('user') ?? undefined,
    feature: url.searchParams.get('feature') ?? undefined,
    query: (url.searchParams.get('q') ?? '').trim().slice(0, 120) || undefined,
  }
}

export function publicProvider(row: repo.ProviderStats): Record<string, unknown> {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    kind: row.kind,
    baseUrl: row.base_url,
    defaultModel: row.default_model,
    enabled: row.is_enabled === 1,
    health: row.health,
    healthMessage: row.health_message,
    lastCheckedAt: row.last_checked_at,
    dailyCallLimit: row.daily_call_limit,
    dailyTokenLimit: row.daily_token_limit,
    priority: row.priority,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    calls: Number(row.calls ?? 0),
    successCalls: Number(row.success_calls ?? 0),
    tokens: Number(row.tokens ?? 0),
    avgLatencyMs: row.avg_latency_ms === null ? null : Number(row.avg_latency_ms),
    activeKeys: Number(row.active_keys ?? 0),
    enabledModels: Number(row.enabled_models ?? 0),
  }
}

export function publicModel(row: repo.AiModelRow): Record<string, unknown> {
  return {
    id: row.id,
    providerId: row.provider_id,
    modelKey: row.model_key,
    displayName: row.display_name,
    enabled: row.is_enabled === 1,
    isDefault: row.is_default === 1,
    contextWindow: row.context_window,
    supportsTools: row.supports_tools === 1,
    supportsVision: row.supports_vision === 1,
    supportsStreaming: row.supports_streaming === 1,
    inputCostMicros: row.input_cost_micros,
    outputCostMicros: row.output_cost_micros,
    dailyCallLimit: row.daily_call_limit,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

/** GET /api/admin/ai — số liệu tổng quan AI thật từ D1. */
export async function handleAiOverview(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'ai.monitor' })
  if (!guarded.ok) return guarded.response

  const settings = await loadAiSettings(ctx.env)
  const now = nowSeconds()
  const providers = await repo.listProviders(ctx.env)
  const models = await repo.listModels(ctx.env)
  const keys = await repo.listCredentials(ctx.env)
  const today = await repo.usageTotals(ctx.env, { from: Math.floor(now / 86_400) * 86_400, to: now })
  const last24h = await repo.usageTotals(ctx.env, { from: now - 86_400, to: now })
  const series = await repo.usageSeries(ctx.env, { from: now - 14 * 86_400, to: now }, 'day')
  const { rows: recentErrors } = await repo.listUsage(ctx.env, { from: now - 7 * 86_400, to: now, status: 'error' }, 10, 0)
  const target = await repo.pickTargetModel(ctx.env)
  const recent = await ctx.env.DB.prepare(
    "SELECT id, created_at, actor_email, action, level, metadata FROM audit_logs WHERE category = 'ai' "
    + 'ORDER BY created_at DESC LIMIT 15',
  ).all<Record<string, unknown>>()

  return jsonResponse({
    global: {
      enabled: settings.enabled,
      disabledReason: settings.disabledReason,
      updatedAt: settings.updatedAt,
      updatedBy: settings.updatedBy,
      ready: Boolean(target),
      activeProvider: target
        ? { slug: target.provider.slug, name: target.provider.name, model: target.model.model_key }
        : null,
    },
    encryptionConfigured: aiEncryptionConfigured(ctx.env),
    kinds: PROVIDER_KINDS,
    providers: providers.map(publicProvider),
    models: models.map(publicModel),
    keys: keys.map(repo.publicCredential),
    totals: { today, last24h },
    series,
    recentErrors,
    recentAudit: recent.results.map((row) => ({ ...row, metadata: safeParse(row.metadata) })),
    policy: {
      dailyCallLimit: settings.dailyCallLimit,
      userDailyCallLimit: settings.userDailyCallLimit,
      dailyTokenLimit: settings.dailyTokenLimit,
      timeoutMs: settings.timeoutMs,
      maxRetries: settings.maxRetries,
      maxConcurrency: settings.maxConcurrency,
      fallbackEnabled: settings.fallbackEnabled,
      fallbackProviderId: settings.fallbackProviderId,
      logRetentionDays: settings.logRetentionDays,
    },
  })
}

/**
 * POST /api/admin/ai/global — công tắc `AI SYSTEM: ON/OFF`.
 * Bật lại chỉ thành công khi đã có provider bật + key hoạt động + model bật.
 * Mọi lần đổi đều ghi audit: ai làm, khi nào, vì sao.
 */
export async function handleSetGlobalAi(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'ai.manage' })
  if (!guarded.ok) return guarded.response

  const body = await readJson<Record<string, unknown>>(ctx.request)
  if (!body) return errorResponse('bad_request')
  const enabled = body.enabled === true || body.enabled === 'true' || body.enabled === 1
  const reason = stringField(body, 'reason', 200)

  if (!enabled && !reason) return errorResponse('bad_request', { message: 'reason_required' })
  if (enabled && !(await repo.pickTargetModel(ctx.env))) return errorResponse('conflict', { message: 'ai_not_ready' })

  const settings = await updateAiSettings(
    ctx.env,
    { ai_enabled: enabled, ai_disabled_reason: enabled ? '' : reason },
    guarded.session.userId,
  )
  await auditEvent(ctx, {
    actorType: 'admin',
    actorId: guarded.session.userId,
    actorEmail: guarded.session.email,
    actorRole: guarded.session.role,
    category: 'ai',
    action: enabled ? 'ai.global.enabled' : 'ai.global.disabled',
    severity: enabled ? 'notice' : 'critical',
    targetType: 'ai_system',
    targetId: 'global',
    ip: ctx.ip,
    userAgent: ctx.request.headers.get('user-agent'),
    metadata: { enabled, reason },
  })

  return jsonResponse({
    global: {
      enabled: settings.enabled,
      disabledReason: settings.disabledReason,
      updatedAt: settings.updatedAt,
      updatedBy: settings.updatedBy,
    },
  })
}

/** GET /api/admin/ai/providers — nhà cung cấp thật đã cấu hình + thống kê 30 ngày. */
export async function handleListProviders(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'ai.monitor' })
  if (!guarded.ok) return guarded.response

  const providers = await repo.listProviders(ctx.env)
  const models = await repo.listModels(ctx.env)
  const keys = await repo.listCredentials(ctx.env)
  return jsonResponse({
    kinds: PROVIDER_KINDS,
    providers: providers.map(publicProvider),
    models: models.map(publicModel),
    keys: keys.map(repo.publicCredential),
    encryptionConfigured: aiEncryptionConfigured(ctx.env),
  })
}

/** POST /api/admin/ai/providers — thêm nhà cung cấp (mặc định TẮT). */
export async function handleCreateProvider(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'ai.manage' })
  if (!guarded.ok) return guarded.response

  const body = await readJson<Record<string, unknown>>(ctx.request)
  if (!body) return errorResponse('bad_request')
  const name = stringField(body, 'name', 60)
  const kind = stringField(body, 'kind', 40)
  const baseUrl = stringField(body, 'baseUrl', 200)
  if (!name) return errorResponse('bad_request', { message: 'name_required' })
  const info = providerKindInfo(kind)
  if (!info) return errorResponse('bad_request', { message: 'invalid_provider_kind' })
  if (!isHttpUrl(baseUrl)) return errorResponse('bad_request', { message: 'invalid_base_url' })

  const slug = slugify(stringField(body, 'slug', 40) || name) || kind
  if (await repo.findProviderBySlug(ctx.env, slug)) return errorResponse('conflict', { message: 'provider_slug_taken' })

  const provider = await repo.createProvider(ctx.env, {
    slug,
    name,
    kind,
    baseUrl,
    defaultModel: stringField(body, 'defaultModel', 120) || info.defaultModel || null,
    dailyCallLimit: clampInt(body.dailyCallLimit, 0, 0, 10_000_000),
    dailyTokenLimit: clampInt(body.dailyTokenLimit, 0, 0, 1_000_000_000),
    priority: clampInt(body.priority, 100, 1, 999),
    createdBy: guarded.session.userId,
  })
  await auditEvent(ctx, {
    actorType: 'admin',
    actorId: guarded.session.userId,
    actorEmail: guarded.session.email,
    actorRole: guarded.session.role,
    category: 'admin',
    action: 'ai.provider.created',
    severity: 'notice',
    targetType: 'ai_provider',
    targetId: provider.id,
    ip: ctx.ip,
    metadata: { slug, kind, baseUrl },
  })

  return jsonResponse({ provider: publicProvider({ ...provider, calls: 0, success_calls: 0, tokens: 0, avg_latency_ms: null, active_keys: 0, enabled_models: 0 }) }, { status: 201 })
}

/** Ghi audit cho một thao tác quản trị AI (ai làm, khi nào, đối tượng nào). */
async function auditAdmin(
  ctx: RouteContext,
  session: { userId: string; email: string; role: string },
  action: string,
  severity: 'info' | 'notice' | 'warning' | 'critical',
  targetType: string,
  targetId: string,
  metadata?: Record<string, unknown>,
): Promise<void> {
  await auditEvent(ctx, {
    actorType: 'admin',
    actorId: session.userId,
    actorEmail: session.email,
    actorRole: session.role,
    category: 'admin',
    action,
    severity,
    targetType,
    targetId,
    ip: ctx.ip,
    userAgent: ctx.request.headers.get('user-agent'),
    metadata: metadata ?? null,
  })
}

/** PATCH /api/admin/ai/providers/:id — sửa cấu hình nhà cung cấp. */
export async function handleUpdateProvider(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'ai.manage' })
  if (!guarded.ok) return guarded.response

  const provider = await repo.findProvider(ctx.env, ctx.params.id)
  if (!provider) return errorResponse('not_found')
  const body = await readJson<Record<string, unknown>>(ctx.request)
  if (!body) return errorResponse('bad_request')

  const patch: repo.ProviderPatch = {}
  if ('name' in body) {
    const name = stringField(body, 'name', 60)
    if (!name) return errorResponse('bad_request', { message: 'name_required' })
    patch.name = name
  }
  if ('baseUrl' in body) {
    const baseUrl = stringField(body, 'baseUrl', 200)
    if (!isHttpUrl(baseUrl)) return errorResponse('bad_request', { message: 'invalid_base_url' })
    patch.baseUrl = baseUrl
  }
  if ('defaultModel' in body) patch.defaultModel = stringField(body, 'defaultModel', 120) || null
  if ('dailyCallLimit' in body) patch.dailyCallLimit = clampInt(body.dailyCallLimit, 0, 0, 10_000_000)
  if ('dailyTokenLimit' in body) patch.dailyTokenLimit = clampInt(body.dailyTokenLimit, 0, 0, 1_000_000_000)
  if ('priority' in body) patch.priority = clampInt(body.priority, 100, 1, 999)
  if ('enabled' in body) patch.isEnabled = body.enabled === true || body.enabled === 'true' || body.enabled === 1

  if (patch.isEnabled === true && !(await repo.activeCredentialFor(ctx.env, provider.id))) {
    return errorResponse('conflict', { message: 'provider_key_missing' })
  }

  const updated = await repo.updateProvider(ctx.env, provider.id, patch)
  if (!updated) return errorResponse('not_found')
  await auditAdmin(ctx, guarded.session, 'ai.provider.updated', 'notice', 'ai_provider', provider.id, {
    changed: Object.keys(patch).join(','),
    enabled: updated.is_enabled === 1,
  })

  const fresh = (await repo.listProviders(ctx.env)).find((item) => item.id === provider.id)
  return jsonResponse({
    provider: fresh
      ? publicProvider(fresh)
      : publicProvider({ ...updated, calls: 0, success_calls: 0, tokens: 0, avg_latency_ms: null, active_keys: 0, enabled_models: 0 }),
  })
}

/** POST /api/admin/ai/providers/:id/toggle — bật/tắt độc lập từng nhà cung cấp. */
export async function handleToggleProvider(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'ai.manage' })
  if (!guarded.ok) return guarded.response

  const provider = await repo.findProvider(ctx.env, ctx.params.id)
  if (!provider) return errorResponse('not_found')
  const next = provider.is_enabled !== 1
  if (next && !(await repo.activeCredentialFor(ctx.env, provider.id))) {
    return errorResponse('conflict', { message: 'provider_key_missing' })
  }
  const updated = await repo.updateProvider(ctx.env, provider.id, { isEnabled: next })
  await auditAdmin(ctx, guarded.session, next ? 'ai.provider.enabled' : 'ai.provider.disabled', 'notice', 'ai_provider', provider.id, {
    slug: provider.slug,
  })
  return jsonResponse({ provider: { id: provider.id, slug: provider.slug, enabled: next, updatedAt: updated?.updated_at ?? null } })
}

/** DELETE /api/admin/ai/providers/:id — chỉ xoá được provider đang TẮT. */
export async function handleDeleteProvider(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'ai.manage' })
  if (!guarded.ok) return guarded.response

  const provider = await repo.findProvider(ctx.env, ctx.params.id)
  if (!provider) return errorResponse('not_found')
  if (provider.is_enabled === 1) return errorResponse('conflict', { message: 'disable_provider_first' })

  const settings = await loadAiSettings(ctx.env)
  if (settings.fallbackProviderId === provider.id) {
    await updateAiSettings(ctx.env, { fallback_provider_id: '', fallback_enabled: false }, guarded.session.userId)
  }
  await repo.deleteProvider(ctx.env, provider.id)
  await auditAdmin(ctx, guarded.session, 'ai.provider.deleted', 'warning', 'ai_provider', provider.id, {
    slug: provider.slug,
    kind: provider.kind,
  })
  return jsonResponse({ ok: true })
}

/** POST /api/admin/ai/providers/:id/test — kiểm tra kết nối thật tới provider. */
export async function handleTestProvider(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'ai.manage' })
  if (!guarded.ok) return guarded.response

  const provider = await repo.findProvider(ctx.env, ctx.params.id)
  if (!provider) return errorResponse('not_found')
  const credential = await repo.activeCredentialFor(ctx.env, provider.id)
  if (!credential) return errorResponse('conflict', { message: 'provider_key_missing' })
  const apiKey = await decryptApiKey(ctx.env, { cipher: credential.key_cipher, iv: credential.key_iv })
  if (!apiKey) return errorResponse('secret_not_configured', { message: 'ai_key_encryption_missing' })

  const target = await repo.pickTargetModel(ctx.env, provider.id)
  const modelKey = target?.model.model_key ?? provider.default_model
  if (!modelKey) return errorResponse('conflict', { message: 'model_required' })

  const settings = await loadAiSettings(ctx.env)
  const result = await probeProvider({
    kind: provider.kind,
    baseUrl: provider.base_url,
    apiKey,
    modelKey,
    timeoutMs: settings.timeoutMs,
  })
  await repo.setProviderHealth(ctx.env, provider.id, result.ok ? 'ok' : 'error', result.message)
  await repo.markCredentialVerified(ctx.env, credential.id, `${result.ok ? 'ok' : 'error'}: ${result.message}`)
  await auditAdmin(ctx, guarded.session, 'ai.provider.tested', result.ok ? 'info' : 'warning', 'ai_provider', provider.id, {
    model: modelKey,
    ok: result.ok,
    latencyMs: result.latencyMs,
  })
  return jsonResponse({ ok: result.ok, latencyMs: result.latencyMs, message: result.message, model: modelKey })
}

// --------------------------------------------------------------------- model ---
function nullableInt(value: unknown): number | null | undefined {
  if (value === undefined) return undefined
  if (value === null || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : null
}

/** GET /api/admin/ai/models — model + lượt gọi/token 30 ngày của từng model. */
export async function handleListModels(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'ai.monitor' })
  if (!guarded.ok) return guarded.response

  const now = nowSeconds()
  const models = await repo.listModels(ctx.env, ctx.url.searchParams.get('providerId') ?? undefined)
  const usage = await repo.usageByModel(ctx.env, { from: now - 30 * 86_400, to: now })
  const byKey = new Map(usage.map((item) => [item.label, item]))
  return jsonResponse({
    models: models.map((row) => {
      const stats = byKey.get(row.model_key)
      return {
        ...publicModel(row),
        calls: stats?.calls ?? 0,
        tokens: stats?.tokens ?? 0,
        successCalls: stats?.success ?? 0,
        avgLatencyMs: stats?.avg_latency_ms ?? null,
      }
    }),
  })
}

/** POST /api/admin/ai/models — thêm model cho một provider. */
export async function handleCreateModel(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'ai.manage' })
  if (!guarded.ok) return guarded.response

  const body = await readJson<Record<string, unknown>>(ctx.request)
  if (!body) return errorResponse('bad_request')
  const providerId = stringField(body, 'providerId', 60)
  const modelKey = stringField(body, 'modelKey', 120)
  const displayName = stringField(body, 'displayName', 80) || modelKey
  if (!providerId || !modelKey) return errorResponse('bad_request', { message: 'provider_and_model_required' })
  if (!(await repo.findProvider(ctx.env, providerId))) return errorResponse('not_found', { message: 'provider_not_found' })

  const existing = await repo.listModels(ctx.env, providerId)
  if (existing.some((row) => row.model_key === modelKey)) return errorResponse('conflict', { message: 'model_already_exists' })

  const model = await repo.createModel(ctx.env, {
    providerId,
    modelKey,
    displayName,
    contextWindow: nullableInt(body.contextWindow) ?? null,
    supportsTools: body.supportsTools === true,
    supportsVision: body.supportsVision === true,
    supportsStreaming: body.supportsStreaming !== false,
    inputCostMicros: nullableInt(body.inputCostMicros) ?? null,
    outputCostMicros: nullableInt(body.outputCostMicros) ?? null,
    dailyCallLimit: clampInt(body.dailyCallLimit, 0, 0, 10_000_000),
    createdBy: guarded.session.userId,
  })
  await auditAdmin(ctx, guarded.session, 'ai.model.created', 'notice', 'ai_model', model.id, { providerId, modelKey })
  return jsonResponse({ model: publicModel(model) }, { status: 201 })
}

/** PATCH /api/admin/ai/models/:id — sửa tên, khả năng tương thích, giá, giới hạn. */
export async function handleUpdateModel(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'ai.manage' })
  if (!guarded.ok) return guarded.response

  const model = await repo.findModel(ctx.env, ctx.params.id)
  if (!model) return errorResponse('not_found')
  const body = await readJson<Record<string, unknown>>(ctx.request)
  if (!body) return errorResponse('bad_request')

  const patch: repo.ModelPatch = {}
  if ('displayName' in body) {
    const displayName = stringField(body, 'displayName', 80)
    if (!displayName) return errorResponse('bad_request', { message: 'name_required' })
    patch.displayName = displayName
  }
  if ('modelKey' in body) {
    const modelKey = stringField(body, 'modelKey', 120)
    if (!modelKey) return errorResponse('bad_request', { message: 'model_key_required' })
    patch.modelKey = modelKey
  }
  if ('enabled' in body) patch.isEnabled = body.enabled === true || body.enabled === 'true' || body.enabled === 1
  if ('supportsTools' in body) patch.supportsTools = body.supportsTools === true
  if ('supportsVision' in body) patch.supportsVision = body.supportsVision === true
  if ('supportsStreaming' in body) patch.supportsStreaming = body.supportsStreaming === true
  const contextWindow = nullableInt(body.contextWindow)
  if (contextWindow !== undefined) patch.contextWindow = contextWindow
  const inputCost = nullableInt(body.inputCostMicros)
  if (inputCost !== undefined) patch.inputCostMicros = inputCost
  const outputCost = nullableInt(body.outputCostMicros)
  if (outputCost !== undefined) patch.outputCostMicros = outputCost
  if ('dailyCallLimit' in body) patch.dailyCallLimit = clampInt(body.dailyCallLimit, 0, 0, 10_000_000)

  const updated = await repo.updateModel(ctx.env, model.id, patch)
  if (!updated) return errorResponse('not_found')
  await auditAdmin(ctx, guarded.session, 'ai.model.updated', 'notice', 'ai_model', model.id, {
    changed: Object.keys(patch).join(','),
  })
  return jsonResponse({ model: publicModel(updated) })
}

/** POST /api/admin/ai/models/:id/toggle — bật/tắt model. */
export async function handleToggleModel(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'ai.manage' })
  if (!guarded.ok) return guarded.response

  const model = await repo.findModel(ctx.env, ctx.params.id)
  if (!model) return errorResponse('not_found')
  const next = model.is_enabled !== 1
  const updated = await repo.updateModel(ctx.env, model.id, { isEnabled: next })
  await auditAdmin(ctx, guarded.session, next ? 'ai.model.enabled' : 'ai.model.disabled', 'notice', 'ai_model', model.id, {
    modelKey: model.model_key,
  })
  return jsonResponse({ model: updated ? publicModel(updated) : null })
}

/** POST /api/admin/ai/models/:id/default — đặt model mặc định toàn hệ thống. */
export async function handleSetDefaultModel(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'ai.manage' })
  if (!guarded.ok) return guarded.response

  const model = await repo.setDefaultModel(ctx.env, ctx.params.id)
  if (!model) return errorResponse('not_found')
  await auditAdmin(ctx, guarded.session, 'ai.model.default', 'notice', 'ai_model', model.id, {
    modelKey: model.model_key,
    providerId: model.provider_id,
  })
  return jsonResponse({ model: publicModel(model) })
}

/** DELETE /api/admin/ai/models/:id — xoá model. */
export async function handleDeleteModel(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'ai.manage' })
  if (!guarded.ok) return guarded.response

  const model = await repo.findModel(ctx.env, ctx.params.id)
  if (!model) return errorResponse('not_found')
  await repo.deleteModel(ctx.env, model.id)
  await auditAdmin(ctx, guarded.session, 'ai.model.deleted', 'warning', 'ai_model', model.id, { modelKey: model.model_key })
  return jsonResponse({ ok: true })
}

// ------------------------------------------------------------------ api keys ---
/** GET /api/admin/ai/keys — chỉ metadata + dạng che, không bao giờ có khoá thật. */
export async function handleListKeys(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'ai.manage' })
  if (!guarded.ok) return guarded.response

  const keys = await repo.listCredentials(ctx.env, ctx.url.searchParams.get('providerId') ?? undefined)
  return jsonResponse({
    keys: keys.map(repo.publicCredential),
    encryptionConfigured: aiEncryptionConfigured(ctx.env),
  })
}

/** POST /api/admin/ai/keys — lưu API key mới (mã hoá AES-256-GCM ngay trong Worker). */
export async function handleCreateKey(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'ai.keys' })
  if (!guarded.ok) return guarded.response

  const body = await readJson<Record<string, unknown>>(ctx.request)
  if (!body) return errorResponse('bad_request')
  const providerId = stringField(body, 'providerId', 60)
  const name = stringField(body, 'name', 60) || 'default'
  const rawKey = typeof body.key === 'string' ? body.key.trim() : ''
  if (!providerId) return errorResponse('bad_request', { message: 'provider_required' })
  if (rawKey.length < 8 || rawKey.length > 300) return errorResponse('bad_request', { message: 'invalid_api_key' })
  if (!(await repo.findProvider(ctx.env, providerId))) return errorResponse('not_found', { message: 'provider_not_found' })
  if (!aiEncryptionConfigured(ctx.env)) return errorResponse('secret_not_configured', { message: 'ai_key_encryption_missing' })

  const expiresAt = nullableInt(body.expiresAt) ?? null
  const encrypted = await encryptApiKey(ctx.env, rawKey)
  const credential = await repo.insertCredential(ctx.env, {
    providerId,
    name,
    keyCipher: encrypted.cipher,
    keyIv: encrypted.iv,
    keyMasked: maskApiKey(rawKey),
    keyFingerprint: await apiKeyFingerprint(rawKey),
    expiresAt,
    createdBy: guarded.session.userId,
  })
  await auditAdmin(ctx, guarded.session, 'ai.key.created', 'critical', 'ai_credential', credential.id, {
    providerId,
    name,
    masked: credential.key_masked,
    fingerprint: credential.key_fingerprint,
  })
  // Khoá bản rõ KHÔNG được trả lại; chỉ trả metadata + dạng che.
  return jsonResponse({ key: repo.publicCredential(credential) }, { status: 201 })
}

/** PATCH /api/admin/ai/keys/:id — đổi tên / hạn dùng. */
export async function handleUpdateKey(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'ai.keys' })
  if (!guarded.ok) return guarded.response

  const credential = await repo.findCredential(ctx.env, ctx.params.id)
  if (!credential) return errorResponse('not_found')
  const body = await readJson<Record<string, unknown>>(ctx.request)
  if (!body) return errorResponse('bad_request')

  const patch: { name?: string; expiresAt?: number | null } = {}
  if ('name' in body) {
    const name = stringField(body, 'name', 60)
    if (!name) return errorResponse('bad_request', { message: 'name_required' })
    patch.name = name
  }
  const expiresAt = nullableInt(body.expiresAt)
  if (expiresAt !== undefined) patch.expiresAt = expiresAt

  const updated = await repo.updateCredentialMeta(ctx.env, credential.id, patch)
  if (!updated) return errorResponse('not_found')
  await auditAdmin(ctx, guarded.session, 'ai.key.updated', 'notice', 'ai_credential', credential.id, {
    changed: Object.keys(patch).join(','),
  })
  return jsonResponse({ key: repo.publicCredential(updated) })
}

/** POST /api/admin/ai/keys/:id/verify — giải mã và gọi thật provider để kiểm tra key. */
export async function handleVerifyKey(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'ai.keys' })
  if (!guarded.ok) return guarded.response

  const credential = await repo.findCredential(ctx.env, ctx.params.id)
  if (!credential) return errorResponse('not_found')
  if (credential.status === 'revoked') return errorResponse('conflict', { message: 'key_revoked' })
  const provider = await repo.findProvider(ctx.env, credential.provider_id)
  if (!provider) return errorResponse('not_found', { message: 'provider_not_found' })
  const apiKey = await decryptApiKey(ctx.env, { cipher: credential.key_cipher, iv: credential.key_iv })
  if (!apiKey) return errorResponse('secret_not_configured', { message: 'ai_key_encryption_missing' })

  const body = await readJson<Record<string, unknown>>(ctx.request)
  const target = await repo.pickTargetModel(ctx.env, provider.id)
  const modelKey = stringField(body, 'modelKey', 120) || target?.model.model_key || provider.default_model
  if (!modelKey) return errorResponse('conflict', { message: 'model_required' })

  const settings = await loadAiSettings(ctx.env)
  const result = await probeProvider({
    kind: provider.kind,
    baseUrl: provider.base_url,
    apiKey,
    modelKey,
    timeoutMs: settings.timeoutMs,
  })
  await repo.markCredentialVerified(ctx.env, credential.id, `${result.ok ? 'ok' : 'error'}: ${result.message}`)
  await repo.setProviderHealth(ctx.env, provider.id, result.ok ? 'ok' : 'error', result.message)
  await auditAdmin(ctx, guarded.session, 'ai.key.verified', result.ok ? 'info' : 'warning', 'ai_credential', credential.id, {
    ok: result.ok,
    latencyMs: result.latencyMs,
    model: modelKey,
  })
  return jsonResponse({ ok: result.ok, latencyMs: result.latencyMs, message: result.message, model: modelKey })
}

/** POST /api/admin/ai/keys/:id/toggle — bật/tắt key (không xoá khoá). */
export async function handleToggleKey(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'ai.keys' })
  if (!guarded.ok) return guarded.response

  const credential = await repo.findCredential(ctx.env, ctx.params.id)
  if (!credential) return errorResponse('not_found')
  if (credential.status === 'revoked') return errorResponse('conflict', { message: 'key_revoked' })
  const next = credential.status === 'active' ? 'disabled' : 'active'
  const updated = await repo.updateCredentialMeta(ctx.env, credential.id, { status: next })
  if (!updated) return errorResponse('not_found')
  await auditAdmin(
    ctx,
    guarded.session,
    next === 'active' ? 'ai.key.enabled' : 'ai.key.disabled',
    'notice',
    'ai_credential',
    credential.id,
    { providerId: credential.provider_id },
  )
  return jsonResponse({ key: repo.publicCredential(updated) })
}

/** POST /api/admin/ai/keys/:id/revoke — thu hồi key và xoá ciphertext khỏi DB. */
export async function handleRevokeKey(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'ai.keys' })
  if (!guarded.ok) return guarded.response

  const body = await readJson<Record<string, unknown>>(ctx.request)
  const reason = stringField(body, 'reason', 120) || 'revoked_by_admin'
  const ok = await repo.revokeCredential(ctx.env, ctx.params.id, guarded.session.userId, reason)
  if (!ok) return errorResponse('not_found')
  await auditAdmin(ctx, guarded.session, 'ai.key.revoked', 'critical', 'ai_credential', ctx.params.id, { reason })
  return jsonResponse({ ok: true })
}

/** DELETE /api/admin/ai/keys/:id — xoá hẳn bản ghi cấu hình key (chỉ khi đã thu hồi/tắt). */
export async function handleDeleteKey(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'ai.keys' })
  if (!guarded.ok) return guarded.response

  const credential = await repo.findCredential(ctx.env, ctx.params.id)
  if (!credential) return errorResponse('not_found')
  if (credential.status === 'active') return errorResponse('conflict', { message: 'revoke_key_first' })
  await repo.deleteCredential(ctx.env, credential.id)
  await auditAdmin(ctx, guarded.session, 'ai.key.deleted', 'warning', 'ai_credential', credential.id, {
    providerId: credential.provider_id,
    masked: credential.key_masked,
  })
  return jsonResponse({ ok: true })
}

// -------------------------------------------------------------------- policy ---
/** GET /api/admin/ai/policy — chính sách AI hiện hành + miền giá trị hợp lệ. */
export async function handleGetPolicy(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'ai.manage' })
  if (!guarded.ok) return guarded.response

  const settings = await loadAiSettings(ctx.env)
  const providers = await repo.listProviders(ctx.env)
  return jsonResponse({
    settings: {
      enabled: settings.enabled,
      disabledReason: settings.disabledReason,
      dailyCallLimit: settings.dailyCallLimit,
      userDailyCallLimit: settings.userDailyCallLimit,
      dailyTokenLimit: settings.dailyTokenLimit,
      timeoutMs: settings.timeoutMs,
      maxRetries: settings.maxRetries,
      maxConcurrency: settings.maxConcurrency,
      fallbackEnabled: settings.fallbackEnabled,
      fallbackProviderId: settings.fallbackProviderId,
      logRetentionDays: settings.logRetentionDays,
      updatedAt: settings.updatedAt,
      updatedBy: settings.updatedBy,
    },
    bounds: AI_SETTING_BOUNDS,
    keys: AI_SETTING_KEYS,
    providers: providers.map((row) => ({ id: row.id, slug: row.slug, name: row.name, enabled: row.is_enabled === 1 })),
    canEditPolicy: guarded.session.permissions.includes('ai.policy'),
  })
}

/** PATCH /api/admin/ai/policy — đổi hạn mức / timeout / retry / fallback (SUPER_ADMIN). */
export async function handleUpdatePolicy(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'ai.policy' })
  if (!guarded.ok) return guarded.response

  const body = await readJson<Record<string, unknown>>(ctx.request)
  if (!body) return errorResponse('bad_request')
  const patch: Record<string, unknown> = {}
  for (const key of Object.keys(body)) {
    if (AI_SETTING_KEYS.includes(key)) patch[key] = body[key]
  }
  if (body.fallbackEnabled !== undefined) patch.fallback_enabled = body.fallbackEnabled
  if (body.fallbackProviderId !== undefined) patch.fallback_provider_id = stringField(body, 'fallbackProviderId', 60)
  if (!Object.keys(patch).length) return errorResponse('bad_request', { message: 'no_editable_settings' })

  const settings = await updateAiSettings(ctx.env, patch, guarded.session.userId)
  await auditAdmin(ctx, guarded.session, 'ai.policy.updated', 'notice', 'ai_policy', 'global', { values: patch })
  return jsonResponse({
    settings: {
      dailyCallLimit: settings.dailyCallLimit,
      userDailyCallLimit: settings.userDailyCallLimit,
      dailyTokenLimit: settings.dailyTokenLimit,
      timeoutMs: settings.timeoutMs,
      maxRetries: settings.maxRetries,
      maxConcurrency: settings.maxConcurrency,
      fallbackEnabled: settings.fallbackEnabled,
      fallbackProviderId: settings.fallbackProviderId,
      logRetentionDays: settings.logRetentionDays,
      updatedAt: settings.updatedAt,
    },
  })
}

// ---------------------------------------------------------------------- logs ---
function publicUsage(row: repo.AiUsageRow): Record<string, unknown> {
  return {
    id: row.id,
    createdAt: row.created_at,
    userId: row.user_id,
    userEmail: row.user_email,
    providerId: row.provider_id,
    providerSlug: row.provider_slug,
    modelKey: row.model_key,
    feature: row.feature,
    status: row.status,
    errorCode: row.error_code,
    httpStatus: row.http_status,
    promptTokens: row.prompt_tokens,
    completionTokens: row.completion_tokens,
    totalTokens: row.total_tokens,
    latencyMs: row.latency_ms,
    credentialId: row.credential_id,
    requestId: row.request_id,
    estimatedCostMicros: row.estimated_cost_micros,
    fallbackFrom: row.fallback_from,
  }
}

/** GET /api/admin/ai/logs — lịch sử gọi AI có lọc/tìm kiếm/phân trang. */
export async function handleAiLogs(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'ai.monitor' })
  if (!guarded.ok) return guarded.response

  const range = parseUsageRange(ctx.url)
  const filters = usageFiltersFrom(ctx.url, range)
  const limit = clampInt(ctx.url.searchParams.get('limit'), 100, 1, 500)
  const offset = clampInt(ctx.url.searchParams.get('offset'), 0, 0, 1_000_000)
  const { rows, total } = await repo.listUsage(ctx.env, filters, limit, offset)

  return jsonResponse({
    logs: rows.map(publicUsage),
    total,
    limit,
    offset,
    range: { label: range.label, from: range.from, to: range.to },
  })
}

/** GET /api/admin/ai/logs.csv — xuất CSV theo đúng bộ lọc đang xem. */
export async function handleAiLogsCsv(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'ai.monitor' })
  if (!guarded.ok) return guarded.response

  const range = parseUsageRange(ctx.url)
  const filters = usageFiltersFrom(ctx.url, range)
  const { rows } = await repo.listUsage(ctx.env, filters, 5_000, 0)
  const csv = toCsv(
    rows.map((row) => ({ ...publicUsage(row), createdAt: new Date(row.created_at * 1000).toISOString() })),
    [
      'id', 'createdAt', 'userEmail', 'providerSlug', 'modelKey', 'feature', 'status', 'errorCode', 'httpStatus',
      'promptTokens', 'completionTokens', 'totalTokens', 'latencyMs', 'estimatedCostMicros', 'fallbackFrom',
    ],
  )
  return textResponse(csv, 'text/csv; charset=utf-8', { filename: `ai-logs-${range.label}.csv` })
}

/** GET /api/admin/ai/logs/:id — chi tiết một lượt gọi. */
export async function handleAiLogDetail(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'ai.monitor' })
  if (!guarded.ok) return guarded.response

  const id = Number(ctx.params.id)
  if (!Number.isInteger(id) || id <= 0) return errorResponse('bad_request')
  const row = await repo.findUsage(ctx.env, id)
  if (!row) return errorResponse('not_found')
  return jsonResponse({ log: publicUsage(row) })
}

/** GET /api/admin/ai/usage — thống kê theo khoảng thời gian, lấy từ log thật. */
export async function handleAiUsage(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'ai.monitor' })
  if (!guarded.ok) return guarded.response

  const range = parseUsageRange(ctx.url)
  const filters = usageFiltersFrom(ctx.url, range)
  const [totals, byProvider, byModel, byUser, series] = await Promise.all([
    repo.usageTotals(ctx.env, filters),
    repo.usageByProvider(ctx.env, filters),
    repo.usageByModel(ctx.env, filters),
    repo.usageByUser(ctx.env, filters),
    repo.usageSeries(ctx.env, filters, range.bucket),
  ])

  return jsonResponse({
    range: { label: range.label, from: range.from, to: range.to, bucket: range.bucket },
    totals,
    cost: {
      currency: 'USD',
      estimatedMicros: totals.estimated_cost_micros,
      pricedCalls: totals.priced_calls,
      unpricedCalls: totals.calls - totals.priced_calls,
      // Chưa có bảng giá hoá đơn của nhà cung cấp ⇒ chỉ báo cáo ước tính nội bộ, không bịa chi phí.
      billable: false,
    },
    byProvider,
    byModel,
    byUser,
    series,
  })
}
