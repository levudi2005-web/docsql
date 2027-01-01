import type { RouteContext, SqlWorkspaceNamespace } from '../types.ts'
import { auditEvent } from '../lib/audit.ts'
import { generateToken } from '../lib/crypto.ts'
import { can } from '../lib/rbac.ts'
import { errorResponse, jsonResponse, readJson, stringField } from '../lib/http.ts'
import { guardUser } from '../lib/guards.ts'
import { findProject } from '../repo/projects.ts'
import {
  addSqlHistory,
  createSqlWorkspace,
  deleteSavedSqlQuery,
  findSqlWorkspace,
  listSavedSqlQueries,
  listSqlHistory,
  listSqlWorkspaces,
  saveSqlQuery,
  touchSqlWorkspace,
  type SqlWorkspaceRow,
} from '../repo/sqlWorkspaces.ts'

const MAX_SQL_BYTES = 16_384

type JsonObject = Record<string, unknown>

function workspaceView(row: SqlWorkspaceRow): Record<string, unknown> {
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    engine: row.engine,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    locked: Boolean(row.locked_at),
    lockReason: row.lock_reason,
  }
}

function sqlBinding(ctx: RouteContext): SqlWorkspaceNamespace | Response {
  const binding = ctx.env.SQL_WORKSPACE_DB
  if (!binding) return errorResponse('storage_unavailable', { message: 'sql_workspace_storage_not_configured' })
  return binding
}

async function callWorkspace(
  ctx: RouteContext,
  workspaceId: string,
  path: string,
  method: 'GET' | 'POST',
  body?: JsonObject,
): Promise<Response> {
  const binding = sqlBinding(ctx)
  if (binding instanceof Response) return binding
  const id = binding.idFromName(workspaceId)
  const stub = binding.get(id)
  const url = new URL(path, 'https://sql-workspace.internal')
  const request = new Request(url, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  return stub.fetch(request)
}

async function userSession(ctx: RouteContext) {
  const guarded = await guardUser(ctx)
  if (!guarded.ok) return guarded
  if (!can(guarded.session.roles, 'studio.use')) {
    return { ok: false as const, response: errorResponse('forbidden', { message: 'permission_denied' }) }
  }
  return guarded
}

export async function handleListWorkspaces(ctx: RouteContext): Promise<Response> {
  const guarded = await userSession(ctx)
  if (!guarded.ok) return guarded.response
  const rows = await listSqlWorkspaces(ctx.env, guarded.session.userId)
  return jsonResponse({ workspaces: rows.map(workspaceView), engine: 'SQLite' })
}

export async function handleCreateWorkspace(ctx: RouteContext): Promise<Response> {
  const guarded = await userSession(ctx)
  if (!guarded.ok) return guarded.response
  if (!ctx.env.SQL_WORKSPACE_DB) {
    return errorResponse('storage_unavailable', { message: 'sql_workspace_storage_not_configured' })
  }
  const body = await readJson<JsonObject>(ctx.request)
  if (!body) return errorResponse('bad_request')
  const name = stringField(body, 'name', 120)
  if (!name) return errorResponse('bad_request', { message: 'workspace_name_required' })

  let projectId: string | undefined
  if (body.projectId !== undefined) {
    projectId = stringField(body, 'projectId', 80)
    if (!projectId) return errorResponse('bad_request', { message: 'project_id_invalid' })
    const project = await findProject(ctx.env, projectId)
    if (!project || project.owner_id !== guarded.session.userId) return errorResponse('not_found')
    if (project.dbms.toLowerCase() !== 'sqlite') {
      return errorResponse('conflict', { message: 'only_sqlite_projects_can_have_sql_workspaces' })
    }
    if (project.locked_at) return errorResponse('forbidden', { message: 'project_locked' })
    const existing = await ctx.env.DB.prepare('SELECT id FROM sql_workspaces WHERE project_id = ?')
      .bind(projectId).first<{ id: string }>()
    if (existing) return errorResponse('conflict', { message: 'project_already_has_sql_workspace' })
  }

  let workspace: SqlWorkspaceRow
  try {
    workspace = await createSqlWorkspace(ctx.env, { ownerId: guarded.session.userId, name, projectId })
  } catch (error) {
    if (error instanceof Error && error.message.includes('sql_workspace_limit_reached')) {
      return errorResponse('conflict', { message: 'sql_workspace_limit_reached' })
    }
    throw error
  }
  await auditEvent(ctx, {
    actorType: 'user',
    actorId: guarded.session.userId,
    actorEmail: guarded.session.email,
    actorRole: guarded.session.role,
    category: 'project',
    action: 'sql_workspace.created',
    targetType: 'sql_workspace',
    targetId: workspace.id,
    ip: ctx.ip,
    metadata: { projectId: workspace.project_id, engine: workspace.engine },
  })
  return jsonResponse({ workspace: workspaceView(workspace), engine: 'SQLite' }, { status: 201 })
}

async function ownedWorkspace(ctx: RouteContext, userId: string): Promise<SqlWorkspaceRow | Response> {
  const workspace = await findSqlWorkspace(ctx.env, ctx.params.id, userId)
  if (!workspace) return errorResponse('not_found')
  if (workspace.project_dbms.toLowerCase() !== 'sqlite') {
    return errorResponse('conflict', { message: 'only_sqlite_projects_can_have_sql_workspaces' })
  }
  if (workspace.locked_at) {
    return errorResponse('forbidden', {
      message: workspace.lock_reason ? `project_locked: ${workspace.lock_reason}` : 'project_locked',
    })
  }
  return workspace
}

export async function handleWorkspaceTables(ctx: RouteContext): Promise<Response> {
  const guarded = await userSession(ctx)
  if (!guarded.ok) return guarded.response
  const workspace = await ownedWorkspace(ctx, guarded.session.userId)
  if (workspace instanceof Response) return workspace
  const response = await callWorkspace(ctx, workspace.id, '/tables', 'GET')
  if (!response.ok) return errorResponse('storage_unavailable', { message: 'sql_workspace_unavailable' })
  const payload = await response.json() as JsonObject
  return jsonResponse(payload)
}

export async function handleWorkspaceSchema(ctx: RouteContext): Promise<Response> {
  const guarded = await userSession(ctx)
  if (!guarded.ok) return guarded.response
  const workspace = await ownedWorkspace(ctx, guarded.session.userId)
  if (workspace instanceof Response) return workspace
  const table = ctx.url.searchParams.get('table') ?? ''
  if (!table || table.length > 120) return errorResponse('bad_request', { message: 'table_required' })
  const response = await callWorkspace(
    ctx,
    workspace.id,
    `/schema?table=${encodeURIComponent(table)}`,
    'GET',
  )
  const payload = await response.json() as JsonObject
  return jsonResponse(payload, { status: response.status })
}

export async function handleExecuteSql(ctx: RouteContext): Promise<Response> {
  const guarded = await userSession(ctx)
  if (!guarded.ok) return guarded.response
  const workspace = await ownedWorkspace(ctx, guarded.session.userId)
  if (workspace instanceof Response) return workspace

  const body = await readJson<JsonObject>(ctx.request)
  if (!body || typeof body.sql !== 'string' || !body.sql.trim()) {
    return errorResponse('bad_request', { message: 'sql_required' })
  }
  if (new TextEncoder().encode(body.sql).byteLength > MAX_SQL_BYTES) {
    return errorResponse('bad_request', { message: 'query_too_large' })
  }

  const response = await callWorkspace(ctx, workspace.id, '/execute', 'POST', { sql: body.sql })
  let payload: JsonObject
  try {
    payload = await response.json() as JsonObject
  } catch {
    return errorResponse('storage_unavailable', { message: 'sql_workspace_unavailable' })
  }
  const ok = response.ok && payload.ok === true
  let historyRecorded = true
  try {
    await addSqlHistory(ctx.env, {
      id: `sqle_${generateToken(12)}`,
      workspaceId: workspace.id,
      ownerId: guarded.session.userId,
      sql: body.sql,
      status: ok ? 'success' : 'error',
      durationMs: Number(payload.durationMs ?? 0),
      rowCount: Number(payload.rowCount ?? 0),
      truncated: payload.truncated === true,
      errorMessage: ok ? null : String(payload.message ?? payload.error ?? 'sql_error').slice(0, 300),
    })
    await touchSqlWorkspace(ctx.env, workspace.id)
  } catch {
    historyRecorded = false
    console.error('[docsql-sql] execution history write failed')
  }
  return jsonResponse({ ...payload, historyRecorded }, { status: response.status })
}

export async function handleListSavedQueries(ctx: RouteContext): Promise<Response> {
  const guarded = await userSession(ctx)
  if (!guarded.ok) return guarded.response
  const queries = await listSavedSqlQueries(ctx.env, guarded.session.userId)
  return jsonResponse({ queries, engine: 'SQLite' })
}

export async function handleSaveQuery(ctx: RouteContext): Promise<Response> {
  const guarded = await userSession(ctx)
  if (!guarded.ok) return guarded.response
  const body = await readJson<JsonObject>(ctx.request)
  if (!body) return errorResponse('bad_request')
  const title = stringField(body, 'title', 120)
  const sql = typeof body.sql === 'string' ? body.sql.trim() : ''
  if (!title || !sql) return errorResponse('bad_request', { message: 'title_and_sql_required' })
  if (new TextEncoder().encode(sql).byteLength > MAX_SQL_BYTES) {
    return errorResponse('bad_request', { message: 'query_too_large' })
  }
  const id = body.id === undefined ? undefined : stringField(body, 'id', 80)
  if (body.id !== undefined && !id) return errorResponse('bad_request', { message: 'query_id_invalid' })
  if (id) {
    const existing = await ctx.env.DB.prepare('SELECT id FROM sql_saved_queries WHERE id = ? AND owner_id = ?')
      .bind(id, guarded.session.userId).first<{ id: string }>()
    if (!existing) return errorResponse('not_found')
  }
  const duplicate = await ctx.env.DB.prepare(
    'SELECT id FROM sql_saved_queries WHERE owner_id = ? AND title = ? COLLATE NOCASE AND (? IS NULL OR id <> ?) LIMIT 1',
  ).bind(guarded.session.userId, title, id ?? null, id ?? null).first<{ id: string }>()
  if (duplicate) return errorResponse('conflict', { message: 'saved_query_title_exists' })
  try {
    const query = await saveSqlQuery(ctx.env, { ownerId: guarded.session.userId, title, sql, id })
    return jsonResponse({ query }, { status: id ? 200 : 201 })
  } catch (error) {
    if (error instanceof Error && error.message === 'saved_query_limit_reached') {
      return errorResponse('conflict', { message: 'saved_query_limit_reached' })
    }
    throw error
  }
}

export async function handleDeleteSavedQuery(ctx: RouteContext): Promise<Response> {
  const guarded = await userSession(ctx)
  if (!guarded.ok) return guarded.response
  const removed = await deleteSavedSqlQuery(ctx.env, ctx.params.id, guarded.session.userId)
  return removed ? jsonResponse({ ok: true }) : errorResponse('not_found')
}

export async function handleListWorkspaceHistory(ctx: RouteContext): Promise<Response> {
  const guarded = await userSession(ctx)
  if (!guarded.ok) return guarded.response
  const workspace = await ownedWorkspace(ctx, guarded.session.userId)
  if (workspace instanceof Response) return workspace
  return jsonResponse({ history: await listSqlHistory(ctx.env, workspace.id, guarded.session.userId) })
}

export async function deleteWorkspaceStorage(ctx: RouteContext, workspace: SqlWorkspaceRow): Promise<boolean> {
  const response = await callWorkspace(ctx, workspace.id, '/delete', 'POST')
  return response.ok
}
