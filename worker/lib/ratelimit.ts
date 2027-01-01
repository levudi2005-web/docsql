import type { Env } from '../types.ts'
import { nowSeconds } from './http.ts'
import type { SecuritySettings } from './settings.ts'

/**
 * Chống dò mật khẩu / dò Secret Key. Đếm trực tiếp trong D1 để mọi isolate của
 * Worker dùng chung một trạng thái khoá.
 */
export type LockoutState = {
  locked: boolean
  retryAfter: number
  reason?: 'email_failures' | 'secret_probe' | 'ip_burst'
}

const UNLOCKED: LockoutState = { locked: false, retryAfter: 0 }

type AttemptCounts = {
  emailFailures: number
  secretFailures: number
  ipFailures: number
  lastFailureAt: number | null
}

export type AttemptScope = 'admin' | 'user'

function table(scope: AttemptScope): string {
  return scope === 'admin' ? 'admin_login_attempts' : 'user_login_attempts'
}

export async function recordAttempt(
  env: Env,
  scope: AttemptScope,
  input: { email: string; ip: string; success: boolean; reason: string },
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO ${table(scope)} (email_normalized, ip, success, reason, created_at) VALUES (?, ?, ?, ?, ?)`,
  ).bind(input.email, input.ip, input.success ? 1 : 0, input.reason, nowSeconds()).run()
}

export async function countRecentAttempts(
  env: Env,
  scope: AttemptScope,
  email: string,
  ip: string,
  windowSeconds: number,
): Promise<AttemptCounts> {
  const since = nowSeconds() - windowSeconds
  const row = await env.DB.prepare(
    'SELECT '
    + 'COALESCE(SUM(CASE WHEN email_normalized = ? AND success = 0 THEN 1 ELSE 0 END), 0) AS emailFailures, '
    + "COALESCE(SUM(CASE WHEN email_normalized = ? AND success = 0 AND reason = 'bad_secret' THEN 1 ELSE 0 END), 0) AS secretFailures, "
    + 'COALESCE(SUM(CASE WHEN ip = ? AND success = 0 THEN 1 ELSE 0 END), 0) AS ipFailures, '
    + 'MAX(CASE WHEN success = 0 THEN created_at ELSE NULL END) AS lastFailureAt '
    + `FROM ${table(scope)} WHERE created_at > ?`,
  ).bind(email, email, ip, since).first<AttemptCounts>()

  return {
    emailFailures: Number(row?.emailFailures ?? 0),
    secretFailures: Number(row?.secretFailures ?? 0),
    ipFailures: Number(row?.ipFailures ?? 0),
    lastFailureAt: row?.lastFailureAt ?? null,
  }
}

function remaining(now: number, lastFailureAt: number | null, windowSeconds: number): number {
  if (!lastFailureAt) return 1
  return Math.max(1, lastFailureAt + windowSeconds - now)
}

/**
 * Trạng thái khoá hiện tại:
 *  - ≥ maxFailedLogins lần sai trong cửa sổ ⇒ khoá theo email.
 *  - ≥ secretProbeThreshold lần sai Secret Key ⇒ khoá tạm thời (phát hiện dò khoá).
 *  - ≥ 4 × maxFailedLogins lần sai từ một IP ⇒ khoá theo IP.
 *  - Bất kỳ lần đăng nhập thành công nào cũng không xoá lịch sử sai (chỉ hết hạn theo thời gian).
 */
export async function lockoutState(
  env: Env,
  scope: AttemptScope,
  email: string,
  ip: string,
  settings: SecuritySettings,
): Promise<LockoutState> {
  const counts = await countRecentAttempts(env, scope, email, ip, settings.lockoutSeconds)
  const now = nowSeconds()

  if (counts.secretFailures >= settings.secretProbeThreshold) {
    return { locked: true, retryAfter: remaining(now, counts.lastFailureAt, settings.lockoutSeconds), reason: 'secret_probe' }
  }
  if (counts.emailFailures >= settings.maxFailedLogins) {
    return { locked: true, retryAfter: remaining(now, counts.lastFailureAt, settings.lockoutSeconds), reason: 'email_failures' }
  }
  if (counts.ipFailures >= settings.maxFailedLogins * 4) {
    return { locked: true, retryAfter: remaining(now, counts.lastFailureAt, settings.lockoutSeconds), reason: 'ip_burst' }
  }
  return UNLOCKED
}

/** Dọn lịch sử cũ để bảng không phình vô hạn (gọi không đồng bộ, bỏ qua lỗi). */
export async function pruneAttempts(env: Env, scope: AttemptScope, keepSeconds = 86_400): Promise<void> {
  try {
    await env.DB.prepare(`DELETE FROM ${table(scope)} WHERE created_at < ?`).bind(nowSeconds() - keepSeconds).run()
  } catch {
    // bỏ qua: dọn dẹp chỉ là tối ưu
  }
}
