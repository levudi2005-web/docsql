/** Lớp gọi API dùng chung cho mọi luồng xác thực và dữ liệu người dùng. */

export type ApiErrorCode =
  | 'bad_request'
  | 'invalid_credentials'
  | 'email_taken'
  | 'rate_limited'
  | 'locked'
  | 'unauthenticated'
  | 'forbidden'
  | 'step_up_required'
  | 'not_found'
  | 'method_not_allowed'
  | 'conflict'
  | 'secret_not_configured'
  | 'bootstrap_disabled'
  | 'bootstrap_completed'
  | 'csrf_failed'
  | 'storage_unavailable'
  | 'ai_disabled'
  | 'ai_limit_exceeded'
  | 'ai_not_configured'
  | 'upstream_error'
  | 'internal_error'
  | 'network_error'
  | 'api_unavailable'

export class ApiError extends Error {
  readonly code: ApiErrorCode | string
  readonly status: number
  readonly retryAfter: number | null

  constructor(code: string, status: number, message: string, retryAfter: number | null = null) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
    this.retryAfter = retryAfter
  }
}

/** Đọc cookie không HttpOnly (chỉ dùng cho CSRF token, không phải bí mật phiên). */
export function readCookie(name: string): string {
  const match = document.cookie.match(new RegExp(`(?:^|; )${name.replace(/([.*+?^${}()|[\]\\])/g, '\\$1')}=([^;]*)`))
  return match ? decodeURIComponent(match[1]) : ''
}

export type RequestOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?: unknown
  /** Gửi kèm X-CSRF-Token của đúng loại phiên (user hoặc admin). */
  csrf?: 'user' | 'admin'
  signal?: AbortSignal
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET'
  const headers: Record<string, string> = { accept: 'application/json' }
  if (options.body !== undefined) headers['content-type'] = 'application/json'
  if (method !== 'GET' && options.csrf) {
    const token = readCookie(options.csrf === 'admin' ? 'docsql_admin_csrf' : 'docsql_user_csrf')
    if (token) headers['x-csrf-token'] = token
  }

  let response: Response
  try {
    response = await fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      signal: options.signal,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new ApiError('network_error', 0, 'network_error')
  }

  const text = await response.text()
  let payload: Record<string, unknown> | null = null
  try {
    payload = text ? (JSON.parse(text) as Record<string, unknown>) : {}
  } catch {
    payload = null
  }

  // Chạy `vite dev` mà không có Worker thì /api/* trả về index.html.
  if (!payload) throw new ApiError('api_unavailable', response.status, 'api_unavailable')

  if (!response.ok) {
    const error = typeof payload.error === 'string'
      ? { code: payload.error, message: typeof payload.message === 'string' ? payload.message : payload.error }
      : (payload.error ?? {}) as { code?: string; message?: string }
    throw new ApiError(
      error.code ?? 'internal_error',
      response.status,
      error.message ?? 'request_failed',
      typeof payload.retryAfter === 'number' ? payload.retryAfter : null,
    )
  }

  return payload as T
}

export const api = {
  get: <T>(path: string, csrf?: 'user' | 'admin') => apiRequest<T>(path, { csrf }),
  post: <T>(path: string, body?: unknown, csrf?: 'user' | 'admin') => apiRequest<T>(path, { method: 'POST', body, csrf }),
  put: <T>(path: string, body?: unknown, csrf?: 'user' | 'admin') => apiRequest<T>(path, { method: 'PUT', body, csrf }),
  patch: <T>(path: string, body?: unknown, csrf?: 'user' | 'admin') => apiRequest<T>(path, { method: 'PATCH', body, csrf }),
  delete: <T>(path: string, csrf?: 'user' | 'admin') => apiRequest<T>(path, { method: 'DELETE', csrf }),
}

export function formatTimestamp(seconds: number | null | undefined): string {
  if (!seconds) return '—'
  return new Date(seconds * 1000).toLocaleString()
}
