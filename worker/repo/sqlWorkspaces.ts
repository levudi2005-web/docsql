import type { Env } from '../types.ts'
import { generateToken } from '../lib/crypto.ts'
import { nowSeconds } from '../lib/http.ts'

export type SqlWorkspaceRow = {
  id: string
  owner_id: string
  project_id: string
  name: string
  engine: 'sqlite'
  project_dbms: string
  created_at: number
  updated_at: number
  locked_at: number | null
  lock_reason: string | null
}

const WORKSPACE_COLUMNS = 'w.id, w.owner_id, w.project_id, w.name, w.engine, w.created_at, w.updated_at, '
  + 'p.locked_at, p.lock_reason, p.dbms AS project_dbms'

export async function listSqlWorkspaces(env: Env, ownerId: string): Promise<SqlWorkspaceRow[]> {
  const rows = await env.DB.prepare(
    `SELECT ${WORKSPACE_COLUMNS} FROM sql_workspaces w JOIN projects p ON p.id = w.project_id `
      + 'WHERE w.owner_id = ? ORDER BY w.updated_at DESC LIMIT 100',
  ).bind(ownerId).all<SqlWorkspaceRow>()
  return rows.results
}

export async function listAllSqlWorkspaces(env: Env, limit = 100, offset = 0): Promise<{
  rows: Array<SqlWorkspaceRow & { owner_email: string }>
  total: number
}> {
  const total = await env.DB.prepare('SELECT COUNT(*) AS total FROM sql_workspaces')
    .first<{ total: number }>()
  const rows = await env.DB.prepare(
    `SELECT ${WORKSPACE_COLUMNS}, u.email AS owner_email FROM sql_workspaces w `
      + 'JOIN projects p ON p.id = w.project_id JOIN users u ON u.id = w.owner_id '
      + 'ORDER BY w.updated_at DESC LIMIT ? OFFSET ?',
  ).bind(limit, offset).all<SqlWorkspaceRow & { owner_email: string }>()
  return { rows: rows.results, total: Number(total?.total ?? 0) }
}

export async function findSqlWorkspace(env: Env, id: string, ownerId: string): Promise<SqlWorkspaceRow | null> {
  return env.DB.prepare(
    `SELECT ${WORKSPACE_COLUMNS} FROM sql_workspaces w JOIN projects p ON p.id = w.project_id `
      + 'WHERE w.id = ? AND w.owner_id = ?',
  ).bind(id, ownerId).first<SqlWorkspaceRow>()
}

export async function findSqlWorkspaceByProject(env: Env, projectId: string): Promise<SqlWorkspaceRow | null> {
  return env.DB.prepare(
    `SELECT ${WORKSPACE_COLUMNS} FROM sql_workspaces w JOIN projects p ON p.id = w.project_id `
      + 'WHERE w.project_id = ?',
  ).bind(projectId).first<SqlWorkspaceRow>()
}

export async function findSqlWorkspaceById(env: Env, id: string): Promise<SqlWorkspaceRow | null> {
  return env.DB.prepare(
    `SELECT ${WORKSPACE_COLUMNS} FROM sql_workspaces w JOIN projects p ON p.id = w.project_id `
      + 'WHERE w.id = ?',
  ).bind(id).first<SqlWorkspaceRow>()
}

export async function createSqlWorkspace(
  env: Env,
  input: { ownerId: string; name: string; projectId?: string },
): Promise<SqlWorkspaceRow> {
  const now = nowSeconds()
  const id = `sqlw_${generateToken(12)}`
  let projectId = input.projectId
  if (!projectId) {
    projectId = `prj_${generateToken(12)}`
    await env.DB.batch([
      env.DB.prepare(
        'INSERT INTO projects (id, owner_id, name, dbms, description, data, table_count, created_at, updated_at) '
          + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).bind(projectId, input.ownerId, input.name, 'sqlite', 'SQLite SQL workspace', '{}', 0, now, now),
      env.DB.prepare(
        'INSERT INTO sql_workspaces (id, owner_id, project_id, name, engine, created_at, updated_at) '
          + 'VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).bind(id, input.ownerId, projectId, input.name, 'sqlite', now, now),
    ])
  } else {
    await env.DB.prepare(
      'INSERT INTO sql_workspaces (id, owner_id, project_id, name, engine, created_at, updated_at) '
        + 'VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).bind(id, input.ownerId, projectId, input.name, 'sqlite', now, now).run()
  }
  return {
    id,
    owner_id: input.ownerId,
    project_id: projectId,
    name: input.name,
    engine: 'sqlite',
    project_dbms: 'sqlite',
    created_at: now,
    updated_at: now,
    locked_at: null,
    lock_reason: null,
  }
}

export async function touchSqlWorkspace(env: Env, id: string): Promise<void> {
  await env.DB.prepare('UPDATE sql_workspaces SET updated_at = ? WHERE id = ?')
    .bind(nowSeconds(), id).run()
}

export async function saveSqlQuery(
  env: Env,
  input: { ownerId: string; title: string; sql: string; id?: string },
): Promise<{ id: string; title: string; sql: string; created_at: number; updated_at: number }> {
  const now = nowSeconds()
  const id = input.id ?? `sqlq_${generateToken(12)}`
  if (input.id) {
    await env.DB.prepare(
      'UPDATE sql_saved_queries SET title = ?, sql_text = ?, updated_at = ? WHERE id = ? AND owner_id = ?',
    ).bind(input.title, input.sql, now, id, input.ownerId).run()
  } else {
    const count = await env.DB.prepare('SELECT COUNT(*) AS total FROM sql_saved_queries WHERE owner_id = ?')
      .bind(input.ownerId).first<{ total: number }>()
    if (Number(count?.total ?? 0) >= 100) throw new Error('saved_query_limit_reached')
    await env.DB.prepare(
      'INSERT INTO sql_saved_queries (id, owner_id, title, sql_text, engine, created_at, updated_at) '
        + 'VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).bind(id, input.ownerId, input.title, input.sql, 'sqlite', now, now).run()
  }
  const row = await env.DB.prepare(
    'SELECT id, title, sql_text AS sql, created_at, updated_at FROM sql_saved_queries WHERE id = ? AND owner_id = ?',
  ).bind(id, input.ownerId).first<{ id: string; title: string; sql: string; created_at: number; updated_at: number }>()
  if (!row) throw new Error('saved_query_not_found')
  return row
}

export async function listSavedSqlQueries(env: Env, ownerId: string): Promise<Array<{
  id: string
  title: string
  sql: string
  created_at: number
  updated_at: number
}>> {
  const rows = await env.DB.prepare(
    'SELECT id, title, sql_text AS sql, created_at, updated_at FROM sql_saved_queries '
    + 'WHERE owner_id = ? ORDER BY updated_at DESC LIMIT 100',
  ).bind(ownerId).all<{ id: string; title: string; sql: string; created_at: number; updated_at: number }>()
  return rows.results
}

export async function deleteSavedSqlQuery(env: Env, id: string, ownerId: string): Promise<boolean> {
  const result = await env.DB.prepare('DELETE FROM sql_saved_queries WHERE id = ? AND owner_id = ?')
    .bind(id, ownerId).run()
  return Number(result.meta.changes ?? 0) > 0
}

export async function addSqlHistory(
  env: Env,
  input: {
    id: string
    workspaceId: string
    ownerId: string
    sql: string
    status: 'success' | 'error'
    durationMs: number
    rowCount: number
    truncated: boolean
    errorMessage: string | null
  },
): Promise<void> {
  const now = nowSeconds()
  await env.DB.prepare(
    'INSERT INTO sql_query_history '
      + '(id, workspace_id, owner_id, sql_text, status, duration_ms, row_count, truncated, error_message, executed_at) '
      + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(
    input.id,
    input.workspaceId,
    input.ownerId,
    input.sql,
    input.status,
    input.durationMs,
    input.rowCount,
    input.truncated ? 1 : 0,
    input.errorMessage,
    now,
  ).run()
  await env.DB.prepare(
    'DELETE FROM sql_query_history WHERE workspace_id = ? AND id NOT IN '
      + '(SELECT id FROM sql_query_history WHERE workspace_id = ? ORDER BY executed_at DESC LIMIT 100)',
  ).bind(input.workspaceId, input.workspaceId).run()
}

export async function listSqlHistory(env: Env, workspaceId: string, ownerId: string): Promise<Array<{
  id: string
  sql: string
  status: 'success' | 'error'
  duration_ms: number
  row_count: number
  truncated: number
  error_message: string | null
  executed_at: number
}>> {
  const rows = await env.DB.prepare(
    'SELECT id, sql_text AS sql, status, duration_ms, row_count, truncated, error_message, executed_at '
      + 'FROM sql_query_history WHERE workspace_id = ? AND owner_id = ? ORDER BY executed_at DESC LIMIT 100',
  ).bind(workspaceId, ownerId).all<{
    id: string
    sql: string
    status: 'success' | 'error'
    duration_ms: number
    row_count: number
    truncated: number
    error_message: string | null
    executed_at: number
  }>()
  return rows.results
}
