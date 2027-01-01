import type { RouteContext } from '../types.ts'
import { auditEvent } from '../lib/audit.ts'
import { errorResponse, jsonResponse, readJson, stringField } from '../lib/http.ts'
import { guardUser } from '../lib/guards.ts'
import { createProject, deleteProject, findProject, listProjectsByOwner, updateProject } from '../repo/projects.ts'
import { findSqlWorkspaceByProject } from '../repo/sqlWorkspaces.ts'
import { deleteWorkspaceStorage } from './sql.ts'

const MAX_PROJECT_BYTES = 1_000_000

type ProjectLike = {
  id: string
  name: string
  dbms: string
  description: string | null
  table_count: number
  created_at: number
  updated_at: number
  locked_at?: number | null
  lock_reason?: string | null
}

function projectView(row: ProjectLike): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    dbms: row.dbms,
    description: row.description,
    tableCount: row.table_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    locked: Boolean(row.locked_at),
    lockedAt: row.locked_at ?? null,
    lockReason: row.lock_reason ?? null,
  }
}

/** Dự án bị Admin khoá thì chủ sở hữu chỉ đọc được, không sửa hay xoá. */
function lockedResponse(row: ProjectLike): Response {
  return errorResponse('forbidden', { message: row.lock_reason ? `project_locked: ${row.lock_reason}` : 'project_locked' })
}

/** GET /api/projects — chỉ dự án của chính người đang đăng nhập. */
export async function handleListMyProjects(ctx: RouteContext): Promise<Response> {
  const guarded = await guardUser(ctx)
  if (!guarded.ok) return guarded.response

  const rows = await listProjectsByOwner(ctx.env, guarded.session.userId)
  return jsonResponse({
    projects: rows.map((row) => ({ ...projectView(row), dataBytes: Number(row.data_bytes ?? 0) })),
  })
}

/** POST /api/projects — tạo dự án cá nhân. */
export async function handleCreateProject(ctx: RouteContext): Promise<Response> {
  const guarded = await guardUser(ctx)
  if (!guarded.ok) return guarded.response

  const body = await readJson<Record<string, unknown>>(ctx.request)
  if (!body) return errorResponse('bad_request')

  const name = stringField(body, 'name', 120)
  if (!name) return errorResponse('bad_request', { message: 'name_required' })
  const dbms = stringField(body, 'dbms', 40) || 'mysql'
  const description = stringField(body, 'description', 400) || null
  const data = typeof body.data === 'string' ? body.data : JSON.stringify(body.data ?? {})
  if (data.length > MAX_PROJECT_BYTES) return errorResponse('bad_request', { message: 'project_too_large' })

  const tableCount = Number.isFinite(Number(body.tableCount)) ? Math.max(0, Math.trunc(Number(body.tableCount))) : 0
  const row = await createProject(ctx.env, {
    ownerId: guarded.session.userId,
    name,
    dbms,
    description,
    data,
    tableCount,
  })
  await auditEvent(ctx, {
    actorType: 'user',
    actorId: guarded.session.userId,
    actorEmail: guarded.session.email,
    actorRole: guarded.session.role,
    category: 'project',
    action: 'project.created',
    targetType: 'project',
    targetId: row.id,
    ip: ctx.ip,
    metadata: { name, dbms, tableCount },
  })

  return jsonResponse({ project: projectView(row) }, { status: 201 })
}

/** GET /api/projects/:id — nội dung dự án (chỉ chủ sở hữu). */
export async function handleGetProject(ctx: RouteContext): Promise<Response> {
  const guarded = await guardUser(ctx)
  if (!guarded.ok) return guarded.response

  const row = await findProject(ctx.env, ctx.params.id)
  // Không phải chủ sở hữu ⇒ trả 404 để không tiết lộ dự án có tồn tại hay không.
  if (!row || row.owner_id !== guarded.session.userId) return errorResponse('not_found')
  return jsonResponse({ project: { ...projectView(row), data: row.data } })
}

/** PATCH /api/projects/:id — cập nhật dự án (chỉ chủ sở hữu). */
export async function handleUpdateProject(ctx: RouteContext): Promise<Response> {
  const guarded = await guardUser(ctx)
  if (!guarded.ok) return guarded.response

  const existing = await findProject(ctx.env, ctx.params.id)
  if (!existing || existing.owner_id !== guarded.session.userId) return errorResponse('not_found')
  if (existing.locked_at) return lockedResponse(existing)

  const body = await readJson<Record<string, unknown>>(ctx.request)
  if (!body) return errorResponse('bad_request')

  const requestedDbms = stringField(body, 'dbms', 40)
  if (requestedDbms && requestedDbms.toLowerCase() !== 'sqlite'
    && await findSqlWorkspaceByProject(ctx.env, existing.id)) {
    return errorResponse('conflict', { message: 'delete_or_reassign_sql_workspace_first' })
  }

  const data = typeof body.data === 'string' ? body.data : undefined
  if (data && data.length > MAX_PROJECT_BYTES) return errorResponse('bad_request', { message: 'project_too_large' })

  const updated = await updateProject(ctx.env, existing.id, {
    name: body.name === undefined ? undefined : stringField(body, 'name', 120) || existing.name,
    dbms: body.dbms === undefined ? undefined : stringField(body, 'dbms', 40) || existing.dbms,
    description: body.description === undefined ? undefined : stringField(body, 'description', 400) || null,
    data,
    tableCount: body.tableCount === undefined ? undefined : Math.max(0, Math.trunc(Number(body.tableCount) || 0)),
  })
  if (!updated) return errorResponse('not_found')

  return jsonResponse({ project: projectView(updated) })
}

/** DELETE /api/projects/:id — xoá dự án (chỉ chủ sở hữu). */
export async function handleDeleteProject(ctx: RouteContext): Promise<Response> {
  const guarded = await guardUser(ctx)
  if (!guarded.ok) return guarded.response

  const existing = await findProject(ctx.env, ctx.params.id)
  if (!existing || existing.owner_id !== guarded.session.userId) return errorResponse('not_found')
  if (existing.locked_at) return lockedResponse(existing)

  const sqlWorkspace = await findSqlWorkspaceByProject(ctx.env, existing.id)
  if (sqlWorkspace && !(await deleteWorkspaceStorage(ctx, sqlWorkspace))) {
    return errorResponse('storage_unavailable', { message: 'sql_workspace_cleanup_failed' })
  }
  await deleteProject(ctx.env, existing.id)
  await auditEvent(ctx, {
    actorType: 'user',
    actorId: guarded.session.userId,
    actorEmail: guarded.session.email,
    category: 'project',
    action: 'project.deleted',
    targetType: 'project',
    targetId: existing.id,
    ip: ctx.ip,
  })
  return jsonResponse({ ok: true })
}

/** POST /api/telemetry/conversion — đếm lượt chuyển đổi SQL cho trang quản trị DBMS. */
export async function handleConversionTelemetry(ctx: RouteContext): Promise<Response> {
  const guarded = await guardUser(ctx)
  if (!guarded.ok) return guarded.response

  const body = await readJson<Record<string, unknown>>(ctx.request)
  const from = stringField(body, 'from', 40) || 'unknown'
  const to = stringField(body, 'to', 40) || 'unknown'
  await auditEvent(ctx, {
    actorType: 'user',
    actorId: guarded.session.userId,
    actorEmail: guarded.session.email,
    actorRole: guarded.session.role,
    category: 'converter',
    action: 'converter.completed',
    ip: ctx.ip,
    metadata: { from, to },
  })
  return jsonResponse({ ok: true })
}