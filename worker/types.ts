/**
 * Kiểu dùng chung của Worker API. Chỉ khai báo đúng phần con của D1/R2 mà mã
 * nguồn dùng tới để không phụ thuộc gói @cloudflare/workers-types và để bộ test
 * Node (node:sqlite) có thể thay thế D1 bằng một adapter tương thích.
 */

export type D1Meta = { changes?: number; last_row_id?: number; duration?: number }

export type D1Result<T = unknown> = { results: T[]; success: boolean; meta: D1Meta }

export type D1PreparedStatement = {
  bind: (...values: unknown[]) => D1PreparedStatement
  first: <T = Record<string, unknown>>(column?: string) => Promise<T | null>
  all: <T = Record<string, unknown>>() => Promise<D1Result<T>>
  run: () => Promise<D1Result<unknown>>
}

export type D1Database = {
  prepare: (query: string) => D1PreparedStatement
  batch: <T = unknown>(statements: D1PreparedStatement[]) => Promise<D1Result<T>[]>
  exec: (query: string) => Promise<unknown>
}

export type R2ObjectLike = { key: string; size: number; uploaded?: string }

/** Phần của R2ObjectBody mà kho tệp xuất dùng tới. */
export type R2ObjectBodyLike = {
  body: ReadableStream | ArrayBuffer | Uint8Array | string
  size?: number
  httpMetadata?: { contentType?: string }
}

export type R2BucketLike = {
  list: (options?: { limit?: number; prefix?: string }) => Promise<{ objects: R2ObjectLike[]; truncated?: boolean }>
  delete: (key: string) => Promise<void>
  /** Tuỳ chọn để bộ test cũ (chỉ có list/delete) vẫn dùng được. */
  put?: (
    key: string,
    value: ArrayBuffer | Uint8Array | string,
    options?: { httpMetadata?: { contentType?: string } },
  ) => Promise<unknown>
  get?: (key: string) => Promise<R2ObjectBodyLike | null>
}

export type Env = {
  DB: D1Database
  ASSETS?: { fetch: (request: Request) => Promise<Response> }
  R2?: R2BucketLike
  /** Worker secret: pepper cho HMAC-SHA-256 của Admin Secret Key. Bắt buộc để bật luồng Admin. */
  ADMIN_KEY_PEPPER?: string
  /** Worker secret: mã dùng một lần để khởi tạo Super Admin đầu tiên. */
  BOOTSTRAP_TOKEN?: string
  /** Worker secret: khoá AES-256-GCM (32 byte, hex hoặc base64) để mã hoá API key của nhà cung cấp AI. */
  AI_KEY_ENCRYPTION_KEY?: string
  PBKDF2_ITERATIONS?: string
  ENVIRONMENT?: string
  APP_VERSION?: string
  /** Chỉ có khi bật Workers AI; dùng để báo cáo trung thực ở trang Giám sát AI. */
  AI_MODEL?: string
  /**
   * Đăng nhập qua nhà cung cấp OAuth (tuỳ chọn). Một provider chỉ được coi là
   * đã cấu hình khi có ĐỦ cả client id và client secret; thiếu một trong hai thì
   * nút đăng nhập tương ứng bị ẩn và API trả `not_configured` (không báo giả).
   */
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
  FACEBOOK_CLIENT_ID?: string
  FACEBOOK_CLIENT_SECRET?: string
  GITHUB_CLIENT_ID?: string
  GITHUB_CLIENT_SECRET?: string
  DISCORD_CLIENT_ID?: string
  DISCORD_CLIENT_SECRET?: string
  /** Gốc URL công khai dùng để dựng redirect_uri; trống ⇒ suy ra từ request. */
  OAUTH_REDIRECT_BASE?: string
}

export type ExecutionContext = {
  waitUntil: (promise: Promise<unknown>) => void
  passThroughOnException: () => void
}

export type RouteContext = {
  request: Request
  env: Env
  url: URL
  params: Record<string, string>
  ip: string
  ctx: ExecutionContext
  /**
   * Mã truy vết của yêu cầu hiện tại (dùng cho `api_request_logs` và
   * `audit_logs.request_id`). Không bao giờ chứa dữ liệu người dùng gửi lên.
   */
  requestId?: string
  /**
   * Danh tính đã xác thực do `guardUser` / `guardAdmin` gắn vào sau khi kiểm
   * phiên — chỉ dùng để ghi log, KHÔNG dùng để quyết định quyền.
   */
  actor?: { type: 'user' | 'admin'; userId: string } | null
}

export type RoleName = 'USER' | 'ADMIN' | 'SUPER_ADMIN'

export type UserRow = {
  id: string
  email: string
  email_normalized: string
  display_name: string
  password_hash: string
  recovery_code_hash: string | null
  status: 'active' | 'suspended'
  created_at: number
  updated_at: number
  last_login_at: number | null
}

export type AdminCredentialRow = {
  id: string
  label: string
  key_hash: string
  key_fingerprint: string
  pepper_version: number
  is_active: number
  created_at: number
  created_by: string | null
  revoked_at: number | null
  revoked_by: string | null
  revoke_reason: string | null
}

export type AuditInput = {
  actorType: 'anonymous' | 'user' | 'admin' | 'system'
  actorId?: string | null
  actorEmail?: string | null
  actorRole?: string | null
  category: 'auth' | 'admin' | 'security' | 'project' | 'converter' | 'ai' | 'storage' | 'system'
  action: string
  severity?: 'info' | 'notice' | 'warning' | 'critical'
  /** Mức của Logs hệ thống; suy ra từ category + severity khi bỏ trống. */
  level?: 'INFO' | 'WARNING' | 'ERROR' | 'CRITICAL' | 'SECURITY'
  targetType?: string | null
  targetId?: string | null
  ip?: string | null
  userAgent?: string | null
  metadata?: Record<string, unknown> | null
  /** Mã truy vết của yêu cầu HTTP đã sinh ra sự kiện này (audit_logs.request_id). */
  requestId?: string | null
}
