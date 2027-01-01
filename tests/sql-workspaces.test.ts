import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { SqlWorkspaceDatabase } from '../worker/sql/WorkspaceDatabase.ts'
import type { Env, SqlWorkspaceId, SqlWorkspaceNamespace, SqlWorkspaceStub } from '../worker/types.ts'
import { TestClient } from './client.ts'
import { bootstrapSuperAdmin, createSuite, registerUser, USER_PASSWORD } from './helpers.ts'

type TestValue = string | number | bigint | boolean | null | Uint8Array | ArrayBuffer

type TestCursor<T extends Record<string, TestValue> = Record<string, TestValue>> = {
  columnNames: string[]
  rowsWritten: number
  next: () => IteratorResult<T, undefined>
  toArray: () => T[]
}

type TestStatement = {
  columns: () => Array<{ name: string }>
  iterate: (...params: unknown[]) => Iterator<Record<string, TestValue>, undefined>
  run: (...params: unknown[]) => { changes: number | bigint }
}

class TestSqliteStorage {
  private readonly db = new DatabaseSync(':memory:')

  get databaseSize(): number {
    const row = this.db.prepare('PRAGMA page_count').get() as { page_count: number }
    const size = this.db.prepare('PRAGMA page_size').get() as { page_size: number }
    return Number(row.page_count) * Number(size.page_size)
  }

  readonly sql: {
    readonly databaseSize: number
    exec: (query: string, ...bindings: unknown[]) => TestCursor
  }

  constructor() {
    this.db.exec('PRAGMA foreign_keys = ON')
    this.sql = {
      databaseSize: 0,
      exec: (query, ...bindings) => this.execute(query, ...bindings),
    }
    Object.defineProperty(this.sql, 'databaseSize', { get: () => this.databaseSize })
  }

  private execute(query: string, ...bindings: unknown[]): TestCursor {
    const statement = this.db.prepare(query) as unknown as TestStatement
    const columns = statement.columns().map((column) => column.name)
    let rows: Iterator<Record<string, TestValue>, undefined> | null = null
    let rowsWritten = 0
    if (columns.length) {
      rows = statement.iterate(...bindings)
    } else {
      rowsWritten = Number(statement.run(...bindings).changes)
    }
    const materialize = (): Record<string, TestValue>[] => {
      const result: Record<string, TestValue>[] = []
      while (true) {
        const next = rows?.next()
        if (!next || next.done) break
        result.push(next.value)
      }
      return result
    }
    return {
      columnNames: columns,
      rowsWritten,
      next: (): IteratorResult<Record<string, TestValue>, undefined> => {
        return rows?.next() ?? { done: true, value: undefined }
      },
      toArray: materialize,
    }
  }

  transactionSync<T>(callback: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = callback()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  async deleteAll(): Promise<void> {
    this.db.exec('PRAGMA foreign_keys = OFF')
    const tables = this.db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>
    for (const table of tables) this.db.exec(`DROP TABLE IF EXISTS "${table.name.replace(/"/g, '""')}"`)
    this.db.exec('PRAGMA foreign_keys = ON')
  }

  close(): void {
    this.db.close()
  }
}

class TestWorkspaceNamespace implements SqlWorkspaceNamespace {
  private readonly stores = new Map<string, TestSqliteStorage>()

  idFromName(name: string): SqlWorkspaceId {
    return { toString: () => name }
  }

  get(id: SqlWorkspaceId): SqlWorkspaceStub {
    const name = id.toString()
    let storage = this.stores.get(name)
    if (!storage) {
      storage = new TestSqliteStorage()
      this.stores.set(name, storage)
    }
    return {
      fetch: async (request) => new SqlWorkspaceDatabase({ storage: storage! }, {} as Env).fetch(request),
    }
  }

  close(): void {
    for (const storage of this.stores.values()) storage.close()
  }
}

function sqlPath(workspaceId: string, endpoint: string): string {
  return `/api/sql/workspaces/${encodeURIComponent(workspaceId)}/${endpoint}`
}

test('SQL workspace executes SQLite statements, returns real schema/results and persists independently', async () => {
  const namespace = new TestWorkspaceNamespace()
  const { db, env } = createSuite({ SQL_WORKSPACE_DB: namespace })
  try {
    const alice = await registerUser(env, 'sql-alice@example.com')
    const bob = await registerUser(env, 'sql-bob@example.com')
    const created = await alice.client.post('/api/sql/workspaces', { name: 'Alice SQLite' })
    assert.equal(created.status, 201)
    const workspaceId = String(created.body.workspace.id)
    const projectId = String(created.body.workspace.projectId)
    assert.equal(created.body.workspace.engine, 'sqlite')
    assert.equal((await alice.client.patch(`/api/projects/${projectId}`, { dbms: 'mysql' })).status, 409)

    const ddlAndInsert = await alice.client.post(sqlPath(workspaceId, 'execute'), {
      sql: 'CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL); INSERT INTO notes(body) VALUES (\'first\'), (\'second\');',
    })
    assert.equal(ddlAndInsert.status, 200)
    assert.equal(ddlAndInsert.body.statementCount, 2)
    assert.equal(ddlAndInsert.body.results[1].rowsWritten, 2)

    const update = await alice.client.post(sqlPath(workspaceId, 'execute'), {
      sql: "UPDATE notes SET body = 'changed' WHERE id = 1",
    })
    assert.equal(update.status, 200)
    assert.equal(update.body.results[0].rowsWritten, 1)

    const listedTables = await alice.client.get(`${sqlPath(workspaceId, 'tables')}`)
    assert.equal(listedTables.status, 200)
    assert.deepEqual(listedTables.body.tables.map((table: { name: string }) => table.name), ['notes'])
    const schema = await alice.client.get(`${sqlPath(workspaceId, 'schema')}?table=notes`)
    assert.equal(schema.status, 200)
    assert.deepEqual(schema.body.columns.map((column: { name: string }) => column.name), ['id', 'body'])

    const selected = await alice.client.post(sqlPath(workspaceId, 'execute'), { sql: 'SELECT id, body FROM notes ORDER BY id' })
    assert.equal(selected.status, 200)
    assert.deepEqual(selected.body.results[0].rows, [{ id: 1, body: 'changed' }, { id: 2, body: 'second' }])

    const deleted = await alice.client.post(sqlPath(workspaceId, 'execute'), { sql: 'DELETE FROM notes WHERE id = 2' })
    assert.equal(deleted.status, 200)
    assert.equal(deleted.body.results[0].rowsWritten, 1)
    const afterDelete = await alice.client.post(sqlPath(workspaceId, 'execute'), { sql: 'SELECT * FROM notes' })
    assert.deepEqual(afterDelete.body.results[0].rows, [{ id: 1, body: 'changed' }])

    const systemUsers = await env.DB.prepare('SELECT COUNT(*) AS total FROM users').first<{ total: number }>()
    assert.equal(Number(systemUsers?.total), 2)
    const systemNotes = await env.DB.prepare("SELECT COUNT(*) AS total FROM sqlite_schema WHERE name = 'notes'")
      .first<{ total: number }>()
    assert.equal(Number(systemNotes?.total), 0)

    const bobList = await bob.client.get('/api/sql/workspaces')
    assert.equal(bobList.status, 200)
    assert.equal(bobList.body.workspaces.length, 0)
    assert.equal((await bob.client.get(sqlPath(workspaceId, 'tables'))).status, 404)
    assert.equal((await bob.client.post(sqlPath(workspaceId, 'execute'), {
      sql: 'DROP TABLE notes',
      userId: alice.response.body.user.id,
      role: 'SUPER_ADMIN',
    })).status, 404)

    const history = await alice.client.get(sqlPath(workspaceId, 'history'))
    assert.equal(history.status, 200)
    assert.equal(history.body.history.length, 5)

    const saved = await alice.client.post('/api/sql/saved-queries', { title: 'Recent notes', sql: 'SELECT * FROM notes' })
    assert.equal(saved.status, 201)
    assert.equal((await alice.client.post('/api/sql/saved-queries', { title: 'recent NOTES', sql: 'SELECT 1' })).status, 409)
    assert.equal((await bob.client.get('/api/sql/saved-queries')).body.queries.length, 0)
    assert.equal((await bob.client.delete(`/api/sql/saved-queries/${saved.body.query.id}`)).status, 404)

    const secondAliceSession = new TestClient(env)
    assert.equal((await secondAliceSession.post('/api/auth/login', { email: 'sql-alice@example.com', password: USER_PASSWORD })).status, 200)
    const savedAfterLogin = await secondAliceSession.get('/api/sql/saved-queries')
    assert.equal(savedAfterLogin.body.queries[0].sql, 'SELECT * FROM notes')
    const persistedData = await secondAliceSession.post(sqlPath(workspaceId, 'execute'), { sql: 'SELECT body FROM notes' })
    assert.equal(persistedData.body.results[0].rows[0].body, 'changed')
  } finally {
    namespace.close()
    db.close()
  }
})

test('workspace creation is capped per user without leaving partial project rows', async () => {
  const namespace = new TestWorkspaceNamespace()
  const { db, env } = createSuite({ SQL_WORKSPACE_DB: namespace })
  try {
    const user = await registerUser(env, 'sql-workspace-limit@example.com')
    for (let index = 0; index < 10; index += 1) {
      const response = await user.client.post('/api/sql/workspaces', { name: `Workspace ${index + 1}` })
      assert.equal(response.status, 201)
    }
    const overflow = await user.client.post('/api/sql/workspaces', { name: 'Workspace 11' })
    assert.equal(overflow.status, 409)
    assert.equal(overflow.body.error.message, 'sql_workspace_limit_reached')
    const projects = await env.DB.prepare("SELECT COUNT(*) AS total FROM projects WHERE owner_id = ? AND dbms = 'sqlite'")
      .bind(user.response.body.user.id).first<{ total: number }>()
    assert.equal(Number(projects?.total), 10)
  } finally {
    namespace.close()
    db.close()
  }
})

test('SQL workspace rejects anonymous access, unsafe SQLite control statements and oversized results', async () => {
  const namespace = new TestWorkspaceNamespace()
  const { db, env } = createSuite({ SQL_WORKSPACE_DB: namespace })
  try {
    const anonymous = new TestClient(env)
    assert.equal((await anonymous.get('/api/sql/workspaces')).status, 401)
    const user = await registerUser(env, 'sql-limits@example.com')
    const created = await user.client.post('/api/sql/workspaces', { name: 'Limits' })
    const workspaceId = String(created.body.workspace.id)

    const pragma = await user.client.post(sqlPath(workspaceId, 'execute'), { sql: 'PRAGMA user_version' })
    assert.equal(pragma.status, 400)
    assert.equal(pragma.body.error, 'statement_not_supported')
    const syntax = await user.client.post(sqlPath(workspaceId, 'execute'), { sql: 'SELECT FROM' })
    assert.equal(syntax.status, 400)
    assert.equal(syntax.body.error, 'sql_error')
    assert.match(String(syntax.body.message), /syntax error/i)

    const rows = await user.client.post(sqlPath(workspaceId, 'execute'), {
      sql: 'WITH RECURSIVE series(value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM series WHERE value < 110) SELECT value FROM series',
    })
    assert.equal(rows.status, 200)
    assert.equal(rows.body.rowCount, 100)
    assert.equal(rows.body.truncated, true)

    const timed = await user.client.post(sqlPath(workspaceId, 'execute'), {
      sql: 'CREATE TABLE timeout_rollback (value INTEGER); '
        + 'WITH RECURSIVE series(value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM series WHERE value < 1000000000) '
        + 'SELECT value FROM series',
    })
    assert.equal(timed.status, 400)
    assert.equal(timed.body.error, 'execution_time_limit')
    assert.ok(Number(timed.body.durationMs) >= 1_000)
    const rolledBack = await user.client.post(sqlPath(workspaceId, 'execute'), {
      sql: "SELECT name FROM sqlite_schema WHERE name = 'timeout_rollback'",
    })
    assert.deepEqual(rolledBack.body.results[0].rows, [])

    const tooMany = await user.client.post(sqlPath(workspaceId, 'execute'), {
      sql: Array.from({ length: 21 }, () => 'SELECT 1').join(';'),
    })
    assert.equal(tooMany.status, 400)
    assert.equal(tooMany.body.error, 'too_many_statements')
  } finally {
    namespace.close()
    db.close()
  }
})

test('multi-statement SQL respects string/comment boundaries and rolls back an invalid batch', async () => {
  const namespace = new TestWorkspaceNamespace()
  const { db, env } = createSuite({ SQL_WORKSPACE_DB: namespace })
  try {
    const user = await registerUser(env, 'sql-atomic@example.com')
    const created = await user.client.post('/api/sql/workspaces', { name: 'Atomic batch' })
    const workspaceId = String(created.body.workspace.id)
    const goodBatch = await user.client.post(sqlPath(workspaceId, 'execute'), {
      sql: "CREATE TABLE messages (body TEXT); INSERT INTO messages VALUES ('one; two'); -- trailing comment ; ignored",
    })
    assert.equal(goodBatch.status, 200)
    assert.deepEqual(goodBatch.body.results[1].rows, [])
    const selected = await user.client.post(sqlPath(workspaceId, 'execute'), { sql: 'SELECT body FROM messages' })
    assert.equal(selected.body.results[0].rows[0].body, 'one; two')

    const badBatch = await user.client.post(sqlPath(workspaceId, 'execute'), {
      sql: 'CREATE TABLE rolled_back (id INTEGER); INSERT INTO missing_table VALUES (1)',
    })
    assert.equal(badBatch.status, 400)
    const stillMissing = await user.client.post(sqlPath(workspaceId, 'execute'), {
      sql: "SELECT name FROM sqlite_schema WHERE name = 'rolled_back'",
    })
    assert.deepEqual(stillMissing.body.results[0].rows, [])
  } finally {
    namespace.close()
    db.close()
  }
})

test('deleting a user project clears its Durable Object SQL data before removing ownership metadata', async () => {
  const namespace = new TestWorkspaceNamespace()
  const { db, env } = createSuite({ SQL_WORKSPACE_DB: namespace })
  try {
    const user = await registerUser(env, 'sql-project-delete@example.com')
    const created = await user.client.post('/api/sql/workspaces', { name: 'Delete with project' })
    const workspaceId = String(created.body.workspace.id)
    const projectId = String(created.body.workspace.projectId)
    await user.client.post(sqlPath(workspaceId, 'execute'), { sql: 'CREATE TABLE private_data (value TEXT)' })

    assert.equal((await user.client.delete(`/api/projects/${projectId}`)).status, 200)
    assert.equal((await user.client.get('/api/sql/workspaces')).body.workspaces.length, 0)
    const orphanedObject = await namespace.get(namespace.idFromName(workspaceId)).fetch(
      new Request('https://sql-workspace.internal/tables'),
    )
    const objectData = await orphanedObject.json() as { tables: Array<{ name: string }> }
    assert.deepEqual(objectData.tables, [])
  } finally {
    namespace.close()
    db.close()
  }
})

test('Admin can inspect and remove SQL workspaces; ordinary users cannot use admin management APIs', async () => {
  const namespace = new TestWorkspaceNamespace()
  const { db, env } = createSuite({ SQL_WORKSPACE_DB: namespace })
  try {
    await bootstrapSuperAdmin(env)
    const admin = new TestClient(env)
    assert.equal((await admin.post('/api/admin-auth/login', {
      email: 'root@docsql.test',
      password: 'SuperAdminPassword123',
      secretKey: 'ADM-0A0B-0C0D-0E0F-0G0H-0J0K-0M0N-0P0Q-0R0S',
    })).status, 200)
    const user = await registerUser(env, 'sql-admin-target@example.com')
    const created = await user.client.post('/api/sql/workspaces', { name: 'Managed sandbox' })
    const workspaceId = String(created.body.workspace.id)
    await user.client.post(sqlPath(workspaceId, 'execute'), { sql: 'CREATE TABLE keep_me (id INTEGER)' })

    assert.equal((await user.client.get('/api/admin/sql/workspaces')).status, 401)
    const listing = await admin.get('/api/admin/sql/workspaces')
    assert.equal(listing.status, 200)
    assert.equal(listing.body.total, 1)
    assert.equal(listing.body.workspaces[0].ownerEmail, 'sql-admin-target@example.com')

    assert.equal((await admin.delete(`/api/admin/sql/workspaces/${workspaceId}?confirm=Managed%20sandbox`)).status, 200)
    assert.equal((await user.client.get('/api/sql/workspaces')).body.workspaces.length, 0)
    const projectWorkspaces = await env.DB.prepare('SELECT COUNT(*) AS total FROM sql_workspaces')
      .first<{ total: number }>()
    assert.equal(Number(projectWorkspaces?.total), 0)
  } finally {
    namespace.close()
    db.close()
  }
})
