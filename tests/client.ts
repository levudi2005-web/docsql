import worker from '../worker/index.ts'
import type { Env } from '../worker/types.ts'

const ORIGIN = 'https://studio.test'

export type ApiResponse = {
  status: number
  body: Record<string, any>
  cookies: string[]
  raw: Response
}

function readSetCookies(response: Response): string[] {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] }
  if (typeof headers.getSetCookie === 'function') return headers.getSetCookie()
  const combined = response.headers.get('set-cookie')
  return combined ? [combined] : []
}

/**
 * Trình khách giả lập trình duyệt: giữ cookie theo từng tên (giống một hồ sơ
 * trình duyệt duy nhất), tự gắn `Origin` và `X-CSRF-Token` để đi qua các lớp
 * same-origin + CSRF của Worker.
 */
export class TestClient {
  readonly cookies = new Map<string, string>()
  readonly env: Env
  readonly ip: string

  constructor(env: Env, ip = '10.0.0.1') {
    this.env = env
    this.ip = ip
  }

  private csrfFor(path: string): string {
    const admin = path.startsWith('/api/admin')
    return this.cookies.get(admin ? 'docsql_admin_csrf' : 'docsql_user_csrf') ?? ''
  }

  private cookieHeader(): string {
    return [...this.cookies.entries()].map(([name, value]) => `${name}=${value}`).join('; ')
  }

  private headersFor(method: string, path: string, headers: Record<string, string>): Record<string, string> {
    const finalHeaders: Record<string, string> = { origin: ORIGIN, 'cf-connecting-ip': this.ip, ...headers }
    if (this.cookies.size) finalHeaders.cookie = this.cookieHeader()
    if (method !== 'GET' && method !== 'HEAD') {
      const csrf = this.csrfFor(path)
      if (csrf && !('x-csrf-token' in finalHeaders)) finalHeaders['x-csrf-token'] = csrf
    }
    return finalHeaders
  }

  private async send(request: Request): Promise<ApiResponse> {
    const response = await worker.fetch(request, this.env, {
      waitUntil: () => {},
      passThroughOnException: () => {},
    })

    const cookies = readSetCookies(response)
    for (const cookie of cookies) {
      const [pair] = cookie.split(';')
      const index = pair.indexOf('=')
      const name = pair.slice(0, index).trim()
      const value = pair.slice(index + 1).trim()
      if (!value) this.cookies.delete(name)
      else this.cookies.set(name, value)
    }

    const text = await response.text()
    let parsed: Record<string, any> = {}
    try {
      parsed = text ? JSON.parse(text) : {}
    } catch {
      parsed = { raw: text }
    }
    return { status: response.status, body: parsed, cookies, raw: response }
  }

  async request(
    method: string,
    path: string,
    body?: Record<string, unknown>,
    headers: Record<string, string> = {},
  ): Promise<ApiResponse> {
    const finalHeaders = this.headersFor(method, path, headers)
    const request = new Request(`${ORIGIN}${path}`, {
      method,
      headers: finalHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return this.send(request)
  }

  /** Gửi thân nhị phân (tệp xuất) — dùng cho `POST /api/files`. */
  async upload(path: string, body: BodyInit, headers: Record<string, string> = {}): Promise<ApiResponse> {
    const finalHeaders = this.headersFor('POST', path, headers)
    const request = new Request(`${ORIGIN}${path}`, { method: 'POST', headers: finalHeaders, body })
    return this.send(request)
  }

  get(path: string, headers?: Record<string, string>) {
    return this.request('GET', path, undefined, headers)
  }

  post(path: string, body?: Record<string, unknown>, headers?: Record<string, string>) {
    return this.request('POST', path, body, headers)
  }

  patch(path: string, body?: Record<string, unknown>, headers?: Record<string, string>) {
    return this.request('PATCH', path, body, headers)
  }

  put(path: string, body?: Record<string, unknown>, headers?: Record<string, string>) {
    return this.request('PUT', path, body, headers)
  }

  delete(path: string, headers?: Record<string, string>) {
    return this.request('DELETE', path, undefined, headers)
  }
}

export function cookieValue(response: ApiResponse, name: string): string {
  const found = response.cookies.find((cookie) => cookie.startsWith(`${name}=`))
  if (!found) return ''
  return found.split(';')[0].slice(name.length + 1)
}
