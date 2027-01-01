import type { Env } from '../types.ts'
import { nowSeconds } from '../lib/http.ts'

/**
 * Lớp quan sát (observability): log yêu cầu HTTP, chuỗi số liệu hệ thống và bảng
 * tổng hợp theo ngày.
 *
 * Nguyên tắc:
 *  - Chỉ ghi số liệu vận hành, KHÔNG ghi body, cookie, query, header hay token.
 *  - Mọi hàm đều "best effort": lỗi ghi log không bao giờ làm hỏng yêu cầu chính.
 *  - Bảng đích: `api_request_logs`, `system_metrics`, `daily_usage_statistics`
 *    (migration 0008).
 */

export type ApiRequestLogInput = {
  requestId: string
  method: string
  path: string
  route?: string | null
  status: number
  durationMs: number
  actorType?: 'anonymous' | 'user' | 'admin' | 'system'
  userId?: string | null
  ip?: string | null
  errorCode?: string | null
}

const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])

/** Ghi một dòng log tầng HTTP. Bỏ qua (im lặng) nếu dữ liệu không hợp lệ. */
export async function recordApiRequest(env: Env, input: ApiRequestLogInput): Promise<void> {
  try {
    const method = input.method.toUpperCase()
    if (!METHODS.has(method)) return
    if (!Number.isInteger(input.status) || input.status < 100 || input.status > 599) return
    await env.DB.prepare(
      'INSERT INTO api_request_logs (request_id, created_at, method, path, route, status, duration_ms, actor_type, '
      + 'user_id, ip, error_code) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(
      input.requestId,
      nowSeconds(),
      method,
      input.path.slice(0, 200),
      input.route ? input.route.slice(0, 200) : null,
      input.status,
      Math.max(0, Math.trunc(input.durationMs)),
      input.actorType ?? 'anonymous',
      input.userId ?? null,
      input.ip ? input.ip.slice(0, 64) : null,
      input.errorCode ? input.errorCode.slice(0, 64) : null,
    ).run()
  } catch {
    // Quan sát là kênh phụ: không được làm hỏng yêu cầu của người dùng.
  }
}

/** Ngày UTC dạng `YYYY-MM-DD` của một mốc thời gian (giây epoch). */
export function utcDay(seconds: number): string {
  return new Date(seconds * 1000).toISOString().slice(0, 10)
}

function dayBounds(day: string): { start: number; end: number } {
  const start = Math.floor(Date.parse(`${day}T00:00:00.000Z`) / 1000)
  return { start, end: start + 86_400 }
}

type CountRow = { total: number | null }

async function count(env: Env, query: string, ...params: unknown[]): Promise<number> {
  const row = await env.DB.prepare(query).bind(...params).first<CountRow>()
  return Number(row?.total ?? 0)
}

export type DailyStatistics = {
  day: string
  users_total: number
  users_new: number
  users_active: number
  projects_total: number
  ai_calls: number
  ai_errors: number
  ai_tokens: number
  ai_cost_micros: number
  api_requests: number
  api_errors: number
  avg_latency_ms: number | null
  computed_at: number
}

/**
 * Tính lại toàn bộ số liệu của một ngày (UTC) từ dữ liệu thật rồi ghi đè vào
 * `daily_usage_statistics`. Gọi được nhiều lần (idempotent) — dùng cho cron và
 * cho lệnh tính bù khi cần.
 */
export async function rollupDailyStatistics(env: Env, day: string): Promise<DailyStatistics | null> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null
  const { start, end } = dayBounds(day)
  const now = nowSeconds()

  const usersTotal = await count(env, 'SELECT COUNT(*) AS total FROM users WHERE created_at < ?', end)
  const usersNew = await count(
    env,
    'SELECT COUNT(*) AS total FROM users WHERE created_at >= ? AND created_at < ?',
    start,
    end,
  )
  const usersActive = await count(
    env,
    'SELECT COUNT(DISTINCT user_id) AS total FROM ('
    + 'SELECT user_id FROM ai_usage_logs WHERE created_at >= ? AND created_at < ? AND user_id IS NOT NULL '
    + 'UNION SELECT user_id FROM api_request_logs WHERE created_at >= ? AND created_at < ? AND user_id IS NOT NULL)',
    start,
    end,
    start,
    end,
  )
  const projectsTotal = await count(env, 'SELECT COUNT(*) AS total FROM projects WHERE created_at < ?', end)

  const ai = await env.DB.prepare(
    'SELECT COUNT(*) AS calls, '
    + "COALESCE(SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END), 0) AS errors, "
    + 'COALESCE(SUM(total_tokens), 0) AS tokens, '
    + 'COALESCE(SUM(COALESCE(estimated_cost_micros, 0)), 0) AS cost '
    + 'FROM ai_usage_logs WHERE created_at >= ? AND created_at < ?',
  ).bind(start, end).first<{ calls: number; errors: number; tokens: number; cost: number }>()

  const api = await env.DB.prepare(
    'SELECT COUNT(*) AS requests, '
    + 'COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors, '
    + 'AVG(duration_ms) AS avg_latency '
    + 'FROM api_request_logs WHERE created_at >= ? AND created_at < ?',
  ).bind(start, end).first<{ requests: number; errors: number; avg_latency: number | null }>()

  const stats: DailyStatistics = {
    day,
    users_total: usersTotal,
    users_new: usersNew,
    users_active: usersActive,
    projects_total: projectsTotal,
    ai_calls: Number(ai?.calls ?? 0),
    ai_errors: Number(ai?.errors ?? 0),
    ai_tokens: Number(ai?.tokens ?? 0),
    ai_cost_micros: Number(ai?.cost ?? 0),
    api_requests: Number(api?.requests ?? 0),
    api_errors: Number(api?.errors ?? 0),
    avg_latency_ms: api?.avg_latency === null || api?.avg_latency === undefined ? null : Number(api.avg_latency),
    computed_at: now,
  }

  await env.DB.prepare(
    'INSERT INTO daily_usage_statistics (day, users_total, users_new, users_active, projects_total, ai_calls, '
    + 'ai_errors, ai_tokens, ai_cost_micros, api_requests, api_errors, avg_latency_ms, computed_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) '
    + 'ON CONFLICT(day) DO UPDATE SET users_total = excluded.users_total, users_new = excluded.users_new, '
    + 'users_active = excluded.users_active, projects_total = excluded.projects_total, ai_calls = excluded.ai_calls, '
    + 'ai_errors = excluded.ai_errors, ai_tokens = excluded.ai_tokens, ai_cost_micros = excluded.ai_cost_micros, '
    + 'api_requests = excluded.api_requests, api_errors = excluded.api_errors, '
    + 'avg_latency_ms = excluded.avg_latency_ms, computed_at = excluded.computed_at',
  ).bind(
    stats.day, stats.users_total, stats.users_new, stats.users_active, stats.projects_total,
    stats.ai_calls, stats.ai_errors, stats.ai_tokens, stats.ai_cost_micros,
    stats.api_requests, stats.api_errors, stats.avg_latency_ms, stats.computed_at,
  ).run()

  return stats
}

/** Chụp nhanh vài số liệu vận hành vào `system_metrics` (một dòng / chỉ số). */
export async function captureSystemMetrics(env: Env): Promise<number> {
  const now = nowSeconds()
  const since = now - 86_400
  try {
    const users = await count(env, 'SELECT COUNT(*) AS total FROM users')
    const projects = await count(env, 'SELECT COUNT(*) AS total FROM projects')
    const files = await count(env, 'SELECT COUNT(*) AS total FROM library_files')
    const aiCalls = await count(env, 'SELECT COUNT(*) AS total FROM ai_usage_logs WHERE created_at > ?', since)
    const apiRequests = await count(env, 'SELECT COUNT(*) AS total FROM api_request_logs WHERE created_at > ?', since)
    const inflight = await count(env, 'SELECT COUNT(*) AS total FROM ai_inflight WHERE created_at > ?', now - 120)
    const auditLogs = await count(env, 'SELECT COUNT(*) AS total FROM audit_logs WHERE created_at > ?', since)

    const rows: Array<[string, number, string, string]> = [
      ['users.total', users, 'count', 'Tổng số tài khoản'],
      ['projects.total', projects, 'count', 'Tổng số dự án trong D1'],
      ['library.files.total', files, 'count', 'Tổng số tệp trong Kho SQL (metadata)'],
      ['ai.calls.24h', aiCalls, 'count', 'Lượt gọi AI trong 24 giờ'],
      ['ai.inflight', inflight, 'count', 'Yêu cầu AI đang chạy'],
      ['api.requests.24h', apiRequests, 'count', 'Yêu cầu /api/* trong 24 giờ'],
      ['audit.events.24h', auditLogs, 'count', 'Sự kiện kiểm toán trong 24 giờ'],
    ]

    await env.DB.batch(rows.map(([metric, value, unit, label]) => env.DB.prepare(
      'INSERT INTO system_metrics (captured_at, metric, value, unit, label) VALUES (?, ?, ?, ?, ?)',
    ).bind(now, metric, value, unit, label)))
    return rows.length
  } catch {
    return 0
  }
}

/** Dọn log yêu cầu HTTP cũ hơn số ngày giữ lại (mặc định 30). */
export async function pruneApiRequestLogs(env: Env, keepDays = 30): Promise<void> {
  try {
    const cutoff = nowSeconds() - Math.max(1, keepDays) * 86_400
    await env.DB.prepare('DELETE FROM api_request_logs WHERE created_at < ?').bind(cutoff).run()
  } catch {
    // dọn dẹp chỉ là tối ưu
  }
}

/** Đọc lại bảng tổng hợp của những ngày gần nhất (dùng cho báo cáo/kiểm thử). */
export async function recentDailyStatistics(env: Env, days = 7): Promise<DailyStatistics[]> {
  const rows = await env.DB.prepare(
    'SELECT * FROM daily_usage_statistics ORDER BY day DESC LIMIT ?',
  ).bind(Math.min(Math.max(days, 1), 90)).all<DailyStatistics>()
  return rows.results
}

