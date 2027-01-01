import type { Env } from '../types.ts'
import { nowSeconds } from './http.ts'

/**
 * Chính sách AI toàn hệ thống (bảng `ai_settings`). Mọi giới hạn đều tuỳ chọn:
 * 0 = không giới hạn. Worker đọc lại các giá trị này ở từng yêu cầu nên thay đổi
 * của Admin có hiệu lực ngay, không cần deploy lại.
 */
export type AiSettings = {
  enabled: boolean
  disabledReason: string
  dailyCallLimit: number
  userDailyCallLimit: number
  dailyTokenLimit: number
  timeoutMs: number
  maxRetries: number
  maxConcurrency: number
  fallbackEnabled: boolean
  fallbackProviderId: string
  logRetentionDays: number
  updatedAt: number
  updatedBy: string | null
}

const DEFAULTS: AiSettings = {
  enabled: false,
  disabledReason: '',
  dailyCallLimit: 0,
  userDailyCallLimit: 0,
  dailyTokenLimit: 0,
  timeoutMs: 20_000,
  maxRetries: 1,
  maxConcurrency: 4,
  fallbackEnabled: false,
  fallbackProviderId: '',
  logRetentionDays: 30,
  updatedAt: 0,
  updatedBy: null,
}

/** Tên cột trong `ai_settings` ↔ khoá trong bộ nhớ. */
const FIELD_BY_KEY: Record<string, keyof AiSettings> = {
  ai_enabled: 'enabled',
  ai_disabled_reason: 'disabledReason',
  daily_call_limit: 'dailyCallLimit',
  user_daily_call_limit: 'userDailyCallLimit',
  daily_token_limit: 'dailyTokenLimit',
  timeout_ms: 'timeoutMs',
  max_retries: 'maxRetries',
  max_concurrency: 'maxConcurrency',
  fallback_enabled: 'fallbackEnabled',
  fallback_provider_id: 'fallbackProviderId',
  log_retention_days: 'logRetentionDays',
}

export const AI_SETTING_KEYS = Object.keys(FIELD_BY_KEY)

/** Miền hợp lệ của từng giá trị số (chặn cấu hình tự làm hỏng hệ thống). */
export const AI_SETTING_BOUNDS: Record<string, [number, number]> = {
  daily_call_limit: [0, 10_000_000],
  user_daily_call_limit: [0, 100_000],
  daily_token_limit: [0, 1_000_000_000],
  timeout_ms: [1_000, 120_000],
  max_retries: [0, 5],
  max_concurrency: [1, 64],
  log_retention_days: [1, 365],
}

const BOOLEAN_KEYS = new Set(['ai_enabled', 'fallback_enabled'])

export async function loadAiSettings(env: Env): Promise<AiSettings> {
  const settings: AiSettings = { ...DEFAULTS }
  try {
    const rows = await env.DB.prepare('SELECT key, value, updated_at, updated_by FROM ai_settings')
      .all<{ key: string; value: string; updated_at: number; updated_by: string | null }>()
    for (const row of rows.results) {
      const field = FIELD_BY_KEY[row.key]
      if (!field) continue
      if (field === 'enabled' || field === 'fallbackEnabled') {
        settings[field] = row.value === '1'
      } else if (field === 'disabledReason' || field === 'fallbackProviderId') {
        settings[field] = row.value
      } else {
        const numeric = Number(row.value)
        if (Number.isFinite(numeric)) settings[field] = numeric as never
      }
      if (row.updated_at > settings.updatedAt) {
        settings.updatedAt = row.updated_at
        settings.updatedBy = row.updated_by
      }
    }
  } catch {
    // Bảng chưa migrate: giữ mặc định AI TẮT để không mở cổng ngoài ý muốn.
  }
  return settings
}

export async function updateAiSettings(
  env: Env,
  patch: Record<string, unknown>,
  actorId: string,
): Promise<AiSettings> {
  const now = nowSeconds()
  for (const [key, raw] of Object.entries(patch)) {
    if (!(key in FIELD_BY_KEY)) continue
    let value: string
    if (BOOLEAN_KEYS.has(key)) {
      value = raw === true || raw === 1 || raw === '1' || raw === 'true' ? '1' : '0'
    } else if (key === 'ai_disabled_reason' || key === 'fallback_provider_id') {
      value = typeof raw === 'string' ? raw.trim().slice(0, 200) : ''
    } else {
      const numeric = Number(raw)
      const bounds = AI_SETTING_BOUNDS[key]
      if (!Number.isFinite(numeric) || !Number.isInteger(numeric)) continue
      if (bounds && (numeric < bounds[0] || numeric > bounds[1])) continue
      value = String(numeric)
    }
    await env.DB.prepare(
      'INSERT INTO ai_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?) '
      + 'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by',
    ).bind(key, value, now, actorId).run()
  }
  return loadAiSettings(env)
}
