import { DatabaseSync } from 'node:sqlite'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import type { D1Database, D1PreparedStatement, D1Result, Env, R2BucketLike, R2ObjectBodyLike, R2ObjectLike } from '../worker/types.ts'

/**
 * D1 giả lập chạy trên SQLite thật (node:sqlite). Nhờ vậy các test gọi đúng
 * câu SQL, đúng ràng buộc và đúng chỉ mục như trên Cloudflare D1.
 */
type Statement = {
  get: (...params: unknown[]) => Record<string, unknown> | undefined
  all: (...params: unknown[]) => Record<string, unknown>[]
  run: (...params: unknown[]) => { changes: number | bigint; lastInsertRowid: number | bigint }
}

export class SqliteD1 implements D1Database {
  private readonly db: DatabaseSync

  constructor(location = ':memory:', migrate = true) {
    this.db = new DatabaseSync(location)
    this.db.exec('PRAGMA foreign_keys = ON')
    if (migrate) this.applyMigrations()
  }

  private applyMigrations(): void {
    const here = dirname(fileURLToPath(import.meta.url))
    const directory = join(here, '..', 'migrations')
    // Chạy đúng thứ tự tên tệp như `wrangler d1 migrations apply`.
    for (const file of readdirSync(directory).filter((name) => name.endsWith('.sql')).sort()) {
      this.db.exec(readFileSync(join(directory, file), 'utf8'))
    }
  }

  prepare(query: string): D1PreparedStatement {
    const statement = this.db.prepare(query) as unknown as Statement
    const build = (params: unknown[]): D1PreparedStatement => ({
      bind: (...values: unknown[]) => build(values.map((value) => (value === undefined ? null : value))),
      first: async <T>(column?: string) => {
        const row = statement.get(...params)
        if (!row) return null
        if (column) return (row[column] ?? null) as T | null
        return { ...row } as T
      },
      all: async <T>() => ({ results: statement.all(...params).map((row) => ({ ...row })) as T[], success: true, meta: {} }),
      run: async () => {
        const result = statement.run(...params)
        return {
          results: [],
          success: true,
          meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) },
        }
      },
    })
    return build([])
  }

  async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    const results: D1Result<T>[] = []
    this.db.exec('BEGIN')
    try {
      for (const statement of statements) results.push(await statement.run() as D1Result<T>)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return results
  }

  async exec(query: string): Promise<unknown> {
    this.db.exec(query)
    return { count: 1 }
  }

  close(): void {
    this.db.close()
  }
}

/**
 * R2 giả lập trong bộ nhớ: đủ `put`/`get`/`delete`/`list` để kiểm tra Kho tệp
 * xuất mà không cần Cloudflare. Khoá lưu đúng như thật (`files/<ownerId>/<id>.<ext>`).
 */
export class FakeR2 implements R2BucketLike {
  private readonly store = new Map<string, { bytes: Uint8Array; contentType?: string; uploaded: string }>()

  async put(
    key: string,
    value: ArrayBuffer | Uint8Array | string,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown> {
    const bytes = typeof value === 'string'
      ? new TextEncoder().encode(value)
      : value instanceof Uint8Array ? value : new Uint8Array(value)
    this.store.set(key, { bytes, contentType: options?.httpMetadata?.contentType, uploaded: new Date().toISOString() })
    return { key, size: bytes.byteLength }
  }

  async get(key: string): Promise<R2ObjectBodyLike | null> {
    const item = this.store.get(key)
    if (!item) return null
    return { body: item.bytes, size: item.bytes.byteLength, httpMetadata: { contentType: item.contentType } }
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key)
  }

  async list(options: { limit?: number; prefix?: string } = {}): Promise<{ objects: R2ObjectLike[]; truncated?: boolean }> {
    const objects = [...this.store.entries()]
      .filter(([key]) => (options.prefix ? key.startsWith(options.prefix) : true))
      .slice(0, options.limit ?? 1000)
      .map(([key, item]) => ({ key, size: item.bytes.byteLength, uploaded: item.uploaded }))
    return { objects, truncated: false }
  }

  keys(): string[] {
    return [...this.store.keys()]
  }

  size(): number {
    return this.store.size
  }
}

export const TEST_PEPPER = 'test-pepper-value-with-enough-entropy-0123456789'
export const TEST_BOOTSTRAP_TOKEN = 'bootstrap-token-for-tests-0123456789'
/** 32 byte hex — khoá AES-256-GCM dùng riêng cho bộ test. */
export const TEST_AI_KEY = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90'

export function createTestEnv(db: D1Database, overrides: Partial<Env> = {}): Env {
  return {
    DB: db,
    ADMIN_KEY_PEPPER: TEST_PEPPER,
    BOOTSTRAP_TOKEN: TEST_BOOTSTRAP_TOKEN,
    AI_KEY_ENCRYPTION_KEY: TEST_AI_KEY,
    PBKDF2_ITERATIONS: '10000',
    ENVIRONMENT: 'test',
    ...overrides,
  }
}
