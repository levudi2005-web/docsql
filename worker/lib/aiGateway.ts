import type { Env } from '../types.ts'
import { writeAudit } from './audit.ts'
import { decryptApiKey } from './aiCrypto.ts'
import { aiError, chatCompletion, isAiError, type ChatMessage } from './aiProvider.ts'
import { loadAiSettings, type AiSettings } from './aiSettings.ts'
import { generateToken } from './crypto.ts'
import { nowSeconds } from './http.ts'
import * as repo from '../repo/ai.ts'

/**
 * Cổng thực thi AI phía máy chủ. Mọi lượt gọi AI của người dùng — bất kể đến từ
 * giao diện nào — đi qua đây để:
 *   1. Công tắc `AI SYSTEM: ON/OFF` có hiệu lực tuyệt đối (chặn ở backend).
 *   2. Hạn mức toàn hệ thống / theo người dùng / theo provider / theo model được áp dụng.
 *   3. Mỗi lượt gọi đều được ghi vào `ai_usage_logs` (kể cả lượt thất bại).
 *   4. Không bao giờ trả hay ghi log API key.
 */

export type GatewayFailureCode = 'ai_disabled' | 'ai_not_configured' | 'ai_limit_exceeded' | 'upstream_error'

export type GatewayOutcome =
  | {
    ok: true
    reply: string
    providerSlug: string
    modelKey: string
    promptTokens: number
    completionTokens: number
    totalTokens: number
    latencyMs: number
    fallbackFrom: string | null
  }
  | { ok: false; code: GatewayFailureCode; message: string }

export type GatewayRequest = {
  feature: string
  messages: ChatMessage[]
  userId: string
  userEmail: string
  ip: string
  providerId?: string
  modelKey?: string
  maxTokens?: number
  temperature?: number
}

/** Đầu ngày UTC — mốc cho mọi hạn mức "theo ngày". */
function dayStart(now = nowSeconds()): number {
  return Math.floor(now / 86_400) * 86_400
}

/** Chi phí ước tính (micro-USD) từ bảng giá của model; NULL khi chưa cấu hình giá. */
function estimateCostMicros(
  model: repo.AiModelRow,
  promptTokens: number,
  completionTokens: number,
): number | null {
  if (model.input_cost_micros === null && model.output_cost_micros === null) return null
  const input = Number(model.input_cost_micros ?? 0)
  const output = Number(model.output_cost_micros ?? 0)
  return Math.round((promptTokens * input + completionTokens * output) / 1_000_000)
}

type QuotaVerdict = { ok: true } | { ok: false; message: string }

async function checkQuotas(
  env: Env,
  settings: AiSettings,
  target: repo.TargetModel,
  userId: string,
): Promise<QuotaVerdict> {
  const since = dayStart()

  if (settings.dailyCallLimit > 0) {
    const global = await repo.countGlobalUsageSince(env, since)
    if (global.calls >= settings.dailyCallLimit) return { ok: false, message: 'system_daily_call_limit' }
  }
  if (settings.dailyTokenLimit > 0) {
    const global = await repo.countGlobalUsageSince(env, since)
    if (global.tokens >= settings.dailyTokenLimit) return { ok: false, message: 'system_daily_token_limit' }
  }
  if (settings.userDailyCallLimit > 0) {
    const mine = await repo.usageForUser(env, userId, since)
    if (mine.calls >= settings.userDailyCallLimit) return { ok: false, message: 'user_daily_call_limit' }
  }
  if (target.provider.daily_call_limit > 0 || target.provider.daily_token_limit > 0) {
    const used = await repo.countProviderUsageSince(env, target.provider.id, since)
    if (target.provider.daily_call_limit > 0 && used.calls >= target.provider.daily_call_limit) {
      return { ok: false, message: 'provider_daily_call_limit' }
    }
    if (target.provider.daily_token_limit > 0 && used.tokens >= target.provider.daily_token_limit) {
      return { ok: false, message: 'provider_daily_token_limit' }
    }
  }
  if (target.model.daily_call_limit > 0) {
    const calls = await repo.countModelCallsSince(env, target.provider.id, target.model.model_key, since)
    if (calls >= target.model.daily_call_limit) return { ok: false, message: 'model_daily_call_limit' }
  }
  if (settings.maxConcurrency > 0) {
    const running = await repo.inflightCount(env)
    if (running >= settings.maxConcurrency) return { ok: false, message: 'concurrency_limit' }
  }
  return { ok: true }
}

type AttemptResult = {
  text: string
  promptTokens: number
  completionTokens: number
  requestId: string | null
  latencyMs: number
}

/** Lỗi tạm thời: chỉ những lỗi này mới được thử lại, lỗi cấu hình thì không. */
function isRetryable(error: unknown): boolean {
  if (!isAiError(error)) return false
  if (error.code === 'timeout' || error.code === 'network_error') return true
  if (error.code === 'upstream_http') return error.httpStatus === 429 || error.httpStatus >= 500
  return false
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)))
}

export async function attempt(
  env: Env,
  settings: AiSettings,
  target: repo.TargetModel,
  messages: ChatMessage[],
  options: { maxTokens: number; temperature?: number },
): Promise<AttemptResult> {
  const credential = await repo.activeCredentialFor(env, target.provider.id)
  if (!credential) throw aiError('no_credential', 503, 'provider_key_missing')
  const apiKey = await decryptApiKey(env, { cipher: credential.key_cipher, iv: credential.key_iv })
  if (!apiKey) throw aiError('key_undecryptable', 503, 'provider_key_unreadable')

  const startedAt = Date.now()
  // Số lần thử = 1 lượt đầu + `max_retries` (chặn trên 3 để không giữ request quá lâu).
  const maxAttempts = Math.min(Math.max(settings.maxRetries, 0), 3) + 1
  let result: Awaited<ReturnType<typeof chatCompletion>> | null = null
  let lastError: unknown = null

  for (let index = 0; index < maxAttempts; index += 1) {
    try {
      result = await chatCompletion(
        { kind: target.provider.kind, baseUrl: target.provider.base_url, modelKey: target.model.model_key, apiKey },
        messages,
        { maxTokens: options.maxTokens, temperature: options.temperature, timeoutMs: settings.timeoutMs },
      )
      lastError = null
      break
    } catch (error) {
      lastError = error
      if (!isRetryable(error) || index === maxAttempts - 1) break
      // Backoff tuyến tính nhẹ: 150ms, 300ms, 450ms.
      await sleep(150 * (index + 1))
    }
  }
  if (!result) throw isAiError(lastError) ? lastError : aiError('unknown_error', 500, 'unknown_error')

  const latencyMs = Math.max(0, Date.now() - startedAt)
  await repo.markCredentialUsed(env, credential.id)
  return { text: result.text, promptTokens: result.promptTokens, completionTokens: result.completionTokens, requestId: result.requestId, latencyMs }
}

type LogInput = {
  request: GatewayRequest
  target: repo.TargetModel
  credentialId: string | null
  status: 'success' | 'error'
  promptTokens: number
  completionTokens: number
  latencyMs: number
  errorCode: string | null
  httpStatus: number | null
  requestId: string | null
  fallbackFrom: string | null
}

async function logUsage(env: Env, input: LogInput): Promise<void> {
  await repo.insertUsage(env, {
    userId: input.request.userId,
    userEmail: input.request.userEmail,
    providerId: input.target.provider.id,
    providerSlug: input.target.provider.slug,
    modelKey: input.target.model.model_key,
    feature: input.request.feature,
    status: input.status,
    errorCode: input.errorCode,
    httpStatus: input.httpStatus,
    promptTokens: input.promptTokens,
    completionTokens: input.completionTokens,
    latencyMs: input.latencyMs,
    credentialId: input.credentialId,
    requestId: input.requestId,
    estimatedCostMicros: input.status === 'success'
      ? estimateCostMicros(input.target.model, input.promptTokens, input.completionTokens)
      : null,
    fallbackFrom: input.fallbackFrom,
    ip: input.request.ip,
  })
}

type CallOptions = { maxTokens: number; temperature?: number }

type CallOutcome =
  | { ok: true; reply: string; promptTokens: number; completionTokens: number; latencyMs: number }
  | { ok: false; code: string; message: string; httpStatus: number }

/** Một lần gọi provider kèm ghi log sử dụng (thành công hay thất bại đều ghi). */
async function performCall(
  env: Env,
  settings: AiSettings,
  target: repo.TargetModel,
  request: GatewayRequest,
  options: CallOptions,
  fallbackFrom: string | null,
): Promise<CallOutcome> {
  try {
    const result = await attempt(env, settings, target, request.messages, options)
    await repo.setProviderHealth(env, target.provider.id, 'ok', 'ok')
    await logUsage(env, {
      request, target, credentialId: null, status: 'success',
      promptTokens: result.promptTokens, completionTokens: result.completionTokens,
      latencyMs: result.latencyMs, errorCode: null, httpStatus: 200,
      requestId: result.requestId, fallbackFrom,
    })
    return {
      ok: true,
      reply: result.text,
      promptTokens: result.promptTokens,
      completionTokens: result.completionTokens,
      latencyMs: result.latencyMs,
    }
  } catch (error) {
    const failure = isAiError(error) ? error : aiError('unknown_error', 500, 'unknown_error')
    await repo.setProviderHealth(env, target.provider.id, 'error', `${failure.code}: ${failure.message}`.slice(0, 180))
    await logUsage(env, {
      request, target, credentialId: null, status: 'error', promptTokens: 0, completionTokens: 0,
      latencyMs: 0, errorCode: failure.code, httpStatus: failure.httpStatus, requestId: null, fallbackFrom,
    })
    return { ok: false, code: failure.code, message: failure.message, httpStatus: failure.httpStatus }
  }
}

/** Chạy một lượt chat đầy đủ: công tắc → hạn mức → gọi provider → fallback → ghi log. */
export async function runAiGateway(env: Env, request: GatewayRequest): Promise<GatewayOutcome> {
  const settings = await loadAiSettings(env)
  if (!settings.enabled) {
    return { ok: false, code: 'ai_disabled', message: settings.disabledReason || 'ai_disabled_by_admin' }
  }

  const target = await repo.pickTargetModel(env, request.providerId, request.modelKey)
  if (!target) return { ok: false, code: 'ai_not_configured', message: 'no_enabled_provider_or_model' }

  const quota = await checkQuotas(env, settings, target, request.userId)
  if (!quota.ok) {
    await writeAudit(env, {
      actorType: 'user',
      actorId: request.userId,
      actorEmail: request.userEmail,
      category: 'ai',
      action: 'ai.request.limited',
      severity: 'warning',
      targetType: 'ai_model',
      targetId: target.model.model_key,
      ip: request.ip,
      metadata: { reason: quota.message, feature: request.feature },
    })
    return { ok: false, code: 'ai_limit_exceeded', message: quota.message }
  }

  const inflightId = `inf_${generateToken(6)}`
  const options: CallOptions = {
    maxTokens: Math.min(Math.max(request.maxTokens ?? 600, 16), 4_000),
    temperature: request.temperature,
  }

  await repo.inflightStart(env, inflightId)
  try {
    const primary = await performCall(env, settings, target, request, options, null)
    if (primary.ok) {
      void repo.pruneUsage(env, settings.logRetentionDays)
      return {
        ok: true,
        reply: primary.reply,
        providerSlug: target.provider.slug,
        modelKey: target.model.model_key,
        promptTokens: primary.promptTokens,
        completionTokens: primary.completionTokens,
        totalTokens: primary.promptTokens + primary.completionTokens,
        latencyMs: primary.latencyMs,
        fallbackFrom: null,
      }
    }

    // Chỉ chuyển dự phòng khi Admin bật rõ ràng và đã chọn provider dự phòng khác.
    if (settings.fallbackEnabled && settings.fallbackProviderId && settings.fallbackProviderId !== target.provider.id) {
      const backup = await repo.pickTargetModel(env, settings.fallbackProviderId)
      if (backup) {
        const secondary = await performCall(env, settings, backup, request, options, target.provider.slug)
        if (secondary.ok) {
          void repo.pruneUsage(env, settings.logRetentionDays)
          return {
            ok: true,
            reply: secondary.reply,
            providerSlug: backup.provider.slug,
            modelKey: backup.model.model_key,
            promptTokens: secondary.promptTokens,
            completionTokens: secondary.completionTokens,
            totalTokens: secondary.promptTokens + secondary.completionTokens,
            latencyMs: secondary.latencyMs,
            fallbackFrom: target.provider.slug,
          }
        }
      }
    }

    await writeAudit(env, {
      actorType: 'user',
      actorId: request.userId,
      actorEmail: request.userEmail,
      category: 'ai',
      action: 'ai.request.failed',
      severity: 'warning',
      targetType: 'ai_model',
      targetId: target.model.model_key,
      ip: request.ip,
      metadata: { code: primary.code, httpStatus: primary.httpStatus, provider: target.provider.slug, feature: request.feature },
    })
    void repo.pruneUsage(env, settings.logRetentionDays)
    const code: GatewayFailureCode = primary.code === 'no_credential' || primary.code === 'key_undecryptable'
      ? 'ai_not_configured'
      : 'upstream_error'
    return { ok: false, code, message: primary.message }
  } finally {
    await repo.inflightEnd(env, inflightId)
  }
}

/** Kiểm tra kết nối / kiểm tra API key: gọi thật một lượt rất ngắn tới provider. */
export async function probeProvider(
  input: { kind: string; baseUrl: string; apiKey: string; modelKey: string; timeoutMs?: number },
): Promise<{ ok: boolean; latencyMs: number; message: string }> {
  const startedAt = Date.now()
  try {
    const result = await chatCompletion(
      { kind: input.kind, baseUrl: input.baseUrl, modelKey: input.modelKey, apiKey: input.apiKey },
      [{ role: 'user', content: 'Reply with the single word: pong' }],
      { maxTokens: 8, temperature: 0, timeoutMs: input.timeoutMs ?? 15_000 },
    )
    return { ok: true, latencyMs: Math.max(0, Date.now() - startedAt), message: result.text.slice(0, 80) || 'ok' }
  } catch (error) {
    const failure = isAiError(error) ? error : aiError('unknown_error', 500, 'unknown_error')
    return {
      ok: false,
      latencyMs: Math.max(0, Date.now() - startedAt),
      message: `${failure.code}${failure.httpStatus ? ` (${failure.httpStatus})` : ''}: ${failure.message}`.slice(0, 180),
    }
  }
}
