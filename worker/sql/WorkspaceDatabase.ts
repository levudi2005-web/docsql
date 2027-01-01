import type { Env } from '../types.ts'

const MAX_SQL_BYTES = 16_384
const MAX_STATEMENTS = 20
const MAX_RESULT_ROWS = 100
const MAX_RESULT_COLUMNS = 100
const MAX_RESULT_BYTES = 256 * 1024
const MAX_DATABASE_BYTES = 1024 * 1024
const MAX_PAGE_COUNT = 256
const EXECUTION_BUDGET_MS = 1_000

type SqlValue = string | number | bigint | boolean | null | Uint8Array | ArrayBuffer
type SqlRow = Record<string, SqlValue>

type SqlCursor = {
  columnNames: string[]
  rowsWritten: number
  next: () => IteratorResult<SqlRow, undefined>
  toArray: () => SqlRow[]
}

type SqlStorage = {
  exec: (query: string, ...bindings: SqlValue[]) => SqlCursor
  databaseSize: number
}

type WorkspaceStorage = {
  sql: SqlStorage
  transactionSync: <T>(callback: () => T) => T
  deleteAll: () => Promise<void>
}

type WorkspaceState = { storage: WorkspaceStorage }

type ExecuteInput = { sql: string }

type StatementResult = {
  columns: string[]
  rows: Array<Record<string, string | number | boolean | null>>
  rowsWritten: number
  truncated: boolean
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

function splitStatements(sql: string): string[] {
  const statements: string[] = []
  let start = 0
  let quote = ''
  let lineComment = false
  let blockComment = false

  for (let index = 0; index < sql.length; index += 1) {
    const char = sql[index]!
    const next = sql[index + 1]

    if (lineComment) {
      if (char === '\n' || char === '\r') lineComment = false
      continue
    }
    if (blockComment) {
      if (char === '*' && next === '/') {
        blockComment = false
        index += 1
      }
      continue
    }
    if (quote) {
      if (char === quote) {
        if (next === quote) index += 1
        else quote = ''
      }
      continue
    }
    if (char === '-' && next === '-') {
      lineComment = true
      index += 1
      continue
    }
    if (char === '/' && next === '*') {
      blockComment = true
      index += 1
      continue
    }
    if (char === '\'' || char === '"' || char === '`') {
      quote = char
      continue
    }
    if (char === '[') {
      quote = ']'
      continue
    }
    if (char === ';') {
      const statement = sql.slice(start, index).trim()
      if (hasSqlCode(statement)) statements.push(statement)
      start = index + 1
    }
  }

  const tail = sql.slice(start).trim()
  if (hasSqlCode(tail)) statements.push(tail)
  return statements
}

function hasSqlCode(sql: string): boolean {
  let index = 0
  while (index < sql.length) {
    const char = sql[index]!
    const next = sql[index + 1]
    if (/\s/.test(char)) {
      index += 1
      continue
    }
    if (char === '-' && next === '-') {
      index += 2
      while (index < sql.length && sql[index] !== '\n' && sql[index] !== '\r') index += 1
      continue
    }
    if (char === '/' && next === '*') {
      index += 2
      while (index < sql.length && !(sql[index] === '*' && sql[index + 1] === '/')) index += 1
      index = Math.min(sql.length, index + 2)
      continue
    }
    return true
  }
  return false
}

function leadingWords(sql: string, count: number): string[] {
  const words: string[] = []
  let index = 0
  while (index < sql.length && words.length < count) {
    const char = sql[index]!
    const next = sql[index + 1]
    if (/\s/.test(char) || char === ';') {
      index += 1
      continue
    }
    if (char === '-' && next === '-') {
      index += 2
      while (index < sql.length && sql[index] !== '\n' && sql[index] !== '\r') index += 1
      continue
    }
    if (char === '/' && next === '*') {
      index += 2
      while (index < sql.length && !(sql[index] === '*' && sql[index + 1] === '/')) index += 1
      index = Math.min(sql.length, index + 2)
      continue
    }
    const match = /^[a-z_][a-z0-9_]*/i.exec(sql.slice(index))
    if (!match) break
    words.push(match[0]!.toUpperCase())
    index += match[0]!.length
  }
  return words
}

function forbiddenStatement(sql: string): boolean {
  const words = leadingWords(sql, 3)
  const first = words[0]
  if (first === 'PRAGMA' || first === 'ATTACH' || first === 'DETACH' || first === 'VACUUM'
    || first === 'BEGIN' || first === 'COMMIT' || first === 'END' || first === 'ROLLBACK'
    || first === 'SAVEPOINT' || first === 'RELEASE') return true
  if (first === 'CREATE') {
    const objectType = words[1] === 'TEMP' || words[1] === 'TEMPORARY' ? words[2] : words[1]
    if (objectType === 'TRIGGER' || objectType === 'VIRTUAL') return true
  }
  return false
}

function safeCell(value: SqlValue): string | number | boolean | null {
  if (typeof value === 'bigint') return value.toString()
  if (value instanceof ArrayBuffer) return `[BLOB ${value.byteLength} bytes]`
  if (value instanceof Uint8Array) return `[BLOB ${value.byteLength} bytes]`
  if (typeof value === 'string') return value
  return value
}

function safeSqlError(error: unknown): string {
  const raw = error instanceof Error ? error.message : 'SQL execution failed'
  let printable = ''
  for (const char of raw) {
    const code = char.codePointAt(0) ?? 0
    printable += code < 0x20 || code === 0x7f ? ' ' : char
  }
  return printable.replace(/\s+/g, ' ').slice(0, 300) || 'SQL execution failed'
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`
}

export class SqlWorkspaceDatabase {
  private readonly state: WorkspaceState

  constructor(state: WorkspaceState, _env: Env) {
    this.state = state
    this.state.storage.sql.exec(`PRAGMA max_page_count = ${MAX_PAGE_COUNT}`).toArray()
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (request.method === 'GET' && url.pathname === '/tables') return this.listTables()
    if (request.method === 'GET' && url.pathname === '/schema') return this.getSchema(url.searchParams.get('table') ?? '')
    if (request.method === 'POST' && url.pathname === '/execute') return this.execute(request)
    if (request.method === 'POST' && url.pathname === '/delete') {
      await this.state.storage.deleteAll()
      return jsonResponse({ ok: true })
    }
    return jsonResponse({ error: 'not_found' }, 404)
  }

  private listTables(): Response {
    const cursor = this.state.storage.sql.exec(
      "SELECT name, type FROM sqlite_schema WHERE type IN ('table', 'view') "
        + "AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '__cf_%' ORDER BY name LIMIT 200",
    )
    return jsonResponse({
      engine: 'SQLite',
      databaseSizeBytes: this.state.storage.sql.databaseSize,
      databaseLimitBytes: MAX_DATABASE_BYTES,
      tables: cursor.toArray().map((row) => ({ name: String(row.name), type: String(row.type) })),
    })
  }

  private getSchema(table: string): Response {
    if (!table || table.length > 120) return jsonResponse({ error: 'table_required' }, 400)
    const exists = this.state.storage.sql.exec(
      "SELECT name FROM sqlite_schema WHERE type IN ('table', 'view') AND name = ? "
        + "AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '__cf_%'",
      table,
    ).next()
    if (exists.done) return jsonResponse({ error: 'table_not_found' }, 404)
    const columns = this.state.storage.sql.exec(
      `PRAGMA table_info(${quoteIdentifier(table)})`,
    ).toArray()
    return jsonResponse({ table, columns })
  }

  private async execute(request: Request): Promise<Response> {
    let input: ExecuteInput
    try {
      input = await request.json() as ExecuteInput
    } catch {
      return jsonResponse({ error: 'invalid_request' }, 400)
    }
    if (typeof input?.sql !== 'string' || !input.sql.trim()) {
      return jsonResponse({ error: 'sql_required' }, 400)
    }
    if (new TextEncoder().encode(input.sql).byteLength > MAX_SQL_BYTES) {
      return jsonResponse({ error: 'query_too_large' }, 413)
    }

    const statements = splitStatements(input.sql)
    if (statements.length === 0) return jsonResponse({ error: 'sql_required' }, 400)
    if (statements.length > MAX_STATEMENTS) return jsonResponse({ error: 'too_many_statements' }, 400)
    if (statements.some(forbiddenStatement)) return jsonResponse({ error: 'statement_not_supported' }, 400)

    const startedAt = performance.now()
    const results: StatementResult[] = []
    let truncated = false
    let returnedRows = 0
    let returnedBytes = 0

    try {
      this.state.storage.transactionSync(() => {
        for (const statement of statements) {
          if (performance.now() - startedAt > EXECUTION_BUDGET_MS) throw new Error('execution_time_limit')
          const cursor = this.state.storage.sql.exec(statement)
          const columns = cursor.columnNames.slice(0, MAX_RESULT_COLUMNS)
          const rows: StatementResult['rows'] = []
          let statementTruncated = cursor.columnNames.length > MAX_RESULT_COLUMNS
          let skipRows = false
          if (statementTruncated) truncated = true
          while (true) {
            const next = cursor.next()
            if (performance.now() - startedAt > EXECUTION_BUDGET_MS) throw new Error('execution_time_limit')
            if (next.done) break
            if (returnedRows >= MAX_RESULT_ROWS || skipRows) {
              truncated = true
              statementTruncated = true
              continue
            }
            const row: StatementResult['rows'][number] = {}
            for (const column of columns) {
              row[column] = safeCell(next.value[column] ?? null)
            }
            const rowBytes = new TextEncoder().encode(JSON.stringify(row)).byteLength
            if (returnedBytes + rowBytes > MAX_RESULT_BYTES) {
              truncated = true
              statementTruncated = true
              skipRows = true
              continue
            }
            rows.push(row)
            returnedRows += 1
            returnedBytes += rowBytes
          }
          results.push({ columns, rows, rowsWritten: cursor.rowsWritten, truncated: statementTruncated })
          if (this.state.storage.sql.databaseSize > MAX_DATABASE_BYTES) throw new Error('workspace_quota_exceeded')
          if (performance.now() - startedAt > EXECUTION_BUDGET_MS) throw new Error('execution_time_limit')
        }
      })
    } catch (error) {
      const message = safeSqlError(error)
      const code = message === 'workspace_quota_exceeded' || /database or disk is full/i.test(message)
        ? 'workspace_quota_exceeded'
        : message === 'execution_time_limit' ? 'execution_time_limit' : 'sql_error'
      return jsonResponse({
        error: code,
        message: code === 'sql_error' ? message : code,
        statementCount: statements.length,
        durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
      }, 400)
    }

    return jsonResponse({
      ok: true,
      engine: 'SQLite',
      statementCount: statements.length,
      results,
      rowCount: returnedRows,
      truncated,
      durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
      databaseSizeBytes: this.state.storage.sql.databaseSize,
      databaseLimitBytes: MAX_DATABASE_BYTES,
    })
  }
}
