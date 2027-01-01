import { createTestEnv, SqliteD1, TEST_BOOTSTRAP_TOKEN } from './d1-sqlite.ts'
import { TestClient } from './client.ts'
import type { Env } from '../worker/types.ts'

export const ADMIN_EMAIL = 'root@docsql.test'
export const ADMIN_PASSWORD = 'SuperAdminPassword123'
export const ADMIN_SECRET = 'ADM-0A0B-0C0D-0E0F-0G0H-0J0K-0M0N-0P0Q-0R0S'
export const USER_PASSWORD = 'UserPassword123'

export type Suite = { db: SqliteD1; env: Env }

export function createSuite(overrides: Partial<Env> = {}): Suite {
  const db = new SqliteD1()
  const env = createTestEnv(db, overrides)
  return { db, env }
}

/** Khởi tạo Super Admin đầu tiên qua đúng endpoint bootstrap (cần BOOTSTRAP_TOKEN). */
export async function bootstrapSuperAdmin(
  env: Env,
  options: { email?: string; password?: string; secretKey?: string; token?: string } = {},
) {
  const client = new TestClient(env)
  const response = await client.post(
    '/api/admin-auth/bootstrap',
    {
      email: options.email ?? ADMIN_EMAIL,
      password: options.password ?? ADMIN_PASSWORD,
      displayName: 'Root Admin',
      secretKey: options.secretKey ?? ADMIN_SECRET,
    },
    { 'x-bootstrap-token': options.token ?? TEST_BOOTSTRAP_TOKEN },
  )
  return { client, response }
}

/** Đăng ký một tài khoản USER thường và trả về client đã có phiên. */
export async function registerUser(env: Env, email: string, password = USER_PASSWORD) {
  const client = new TestClient(env)
  const response = await client.post('/api/auth/register', { email, password, displayName: email.split('@')[0] })
  return { client, response, recoveryCode: String(response.body.recoveryCode ?? '') }
}

/** Đăng nhập Admin từ một client mới (email + mật khẩu + Secret Key). */
export async function loginAdmin(env: Env, secretKey: string, email = ADMIN_EMAIL, password = ADMIN_PASSWORD) {
  const client = new TestClient(env)
  const response = await client.post('/api/admin-auth/login', { email, password, secretKey })
  return { client, response }
}

/** Đẩy thời gian của một phiên về quá khứ để kiểm tra hết hạn mà không phải chờ. */
export async function expireSessions(env: Env, table: 'admin_sessions' | 'user_sessions', secondsAgo = 60): Promise<void> {
  const past = Math.floor(Date.now() / 1000) - secondsAgo
  if (table === 'admin_sessions') {
    await env.DB.prepare('UPDATE admin_sessions SET idle_expires_at = ?, expires_at = ?').bind(past, past).run()
    return
  }
  await env.DB.prepare('UPDATE user_sessions SET expires_at = ?').bind(past).run()
}
