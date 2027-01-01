import type { Env } from '../types.ts'
import { DEFAULT_PBKDF2_ITERATIONS } from './crypto.ts'
import { nowSeconds } from './http.ts'

export type SecuritySettings = {
  adminLoginEnabled: boolean
  adminIdleTimeoutSeconds: number
  adminSessionMaxSeconds: number
  userSessionIdleSeconds: number
  userSessionMaxSeconds: number
  maxFailedLogins: number
  lockoutSeconds: number
  secretProbeThreshold: number
  secretStepUpSeconds: number
  passwordIterations: number
}

const DEFAULTS: SecuritySettings = {
  adminLoginEnabled: true,
  adminIdleTimeoutSeconds: 900, // 15 phút không hoạt động thì Admin Session hết hạn
  adminSessionMaxSeconds: 28_800, // trần tuyệt đối 8 giờ
  userSessionIdleSeconds: 604_800, // 7 ngày
  userSessionMaxSeconds: 2_592_000, // 30 ngày
  maxFailedLogins: 5,
  lockoutSeconds: 900,
  secretProbeThreshold: 3,
  secretStepUpSeconds: 600,
  passwordIterations: DEFAULT_PBKDF2_ITERATIONS,
}

/** Tên cột trong security_settings ↔ khoá trong bộ nhớ. */
const COLUMN_TO_FIELD: Record<string, keyof SecuritySettings> = {
  admin_login_enabled: 'adminLoginEnabled',
  admin_idle_timeout_seconds: 'adminIdleTimeoutSeconds',
  admin_session_max_seconds: 'adminSessionMaxSeconds',
  user_session_idle_seconds: 'userSessionIdleSeconds',
  user_session_max_seconds: 'userSessionMaxSeconds',
  max_failed_logins: 'maxFailedLogins',
  lockout_seconds: 'lockoutSeconds',
  secret_probe_threshold: 'secretProbeThreshold',
  secret_step_up_seconds: 'secretStepUpSeconds',
}

export const EDITABLE_SETTING_KEYS = Object.keys(COLUMN_TO_FIELD)

/** Giới hạn hợp lệ của từng thiết lập (chặn cấu hình tự khoá mình). */
export const SETTING_BOUNDS: Record<string, [number, number]> = {
  admin_idle_timeout_seconds: [120, 3600],
  admin_session_max_seconds: [600, 86_400],
  user_session_idle_seconds: [3600, 2_592_000],
  user_session_max_seconds: [3600, 7_776_000],
  max_failed_logins: [3, 20],
  lockout_seconds: [60, 86_400],
  secret_probe_threshold: [1, 10],
  secret_step_up_seconds: [60, 3600],
}

function envIterations(env: Env): number {
  const parsed = Number(env.PBKDF2_ITERATIONS)
  return Number.isInteger(parsed) && parsed >= 10_000 && parsed <= 1_000_000 ? parsed : DEFAULTS.passwordIterations
}

export async function loadSecuritySettings(env: Env): Promise<SecuritySettings> {
  const settings: SecuritySettings = { ...DEFAULTS, passwordIterations: envIterations(env) }
  try {
    const rows = await env.DB.prepare('SELECT key, value FROM security_settings').all<{ key: string; value: string }>()
    for (const row of rows.results) {
      const field = COLUMN_TO_FIELD[row.key]
      if (!field) continue
      if (field === 'adminLoginEnabled') {
        settings.adminLoginEnabled = row.value === '1'
        continue
      }
      const value = Number(row.value)
      if (Number.isFinite(value)) settings[field] = value as never
    }
  } catch {
    // Bảng chưa migrate: dùng mặc định an toàn thay vì mở toang.
  }
  return settings
}

export async function updateSecuritySettings(
  env: Env,
  patch: Record<string, unknown>,
  actorId: string,
): Promise<SecuritySettings> {
  const now = nowSeconds()
  for (const [key, raw] of Object.entries(patch)) {
    if (!(key in COLUMN_TO_FIELD)) continue
    let value: string
    if (key === 'admin_login_enabled') {
      value = raw === true || raw === 1 || raw === '1' || raw === 'true' ? '1' : '0'
    } else {
      const numeric = Number(raw)
      const bounds = SETTING_BOUNDS[key]
      if (!Number.isFinite(numeric) || !Number.isInteger(numeric)) continue
      if (bounds && (numeric < bounds[0] || numeric > bounds[1])) continue
      value = String(numeric)
    }
    await env.DB.prepare(
      'INSERT INTO security_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?) '
      + 'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by',
    ).bind(key, value, now, actorId).run()
  }
  return loadSecuritySettings(env)
}
