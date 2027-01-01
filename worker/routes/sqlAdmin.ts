import type { RouteContext } from '../types.ts'
import { clampInt, errorResponse, jsonResponse } from '../lib/http.ts'
import { guardAdmin } from '../lib/guards.ts'
import { auditEvent } from '../lib/audit.ts'
import { deleteProject } from '../repo/projects.ts'
import { findSqlWorkspaceById, listAllSqlWorkspaces } from '../repo/sqlWorkspaces.ts'
import { deleteWorkspaceStorage } from './sql.ts'

export async function handleListSqlWorkspaces(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'projects.readAll' })
  if (!guarded.ok) return guarded.response
  const limit = clampInt(ctx.url.searchParams.get('limit'), 100, 1, 200)
  const offset = clampInt(ctx.url.searchParams.get('offset'), 0, 0, 100_000)
  const result = await listAllSqlWorkspaces(ctx.env, limit, offset)
  return jsonResponse({
    workspaces: result.rows.map((row) => ({
      id: row.id,
      ownerId: row.owner_id,
      ownerEmail: row.owner_email,
      projectId: row.project_id,
      name: row.name,
      engine: row.engine,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      locked: Boolean(row.locked_at),
    })),
    total: result.total,
  })
}

export async function handleDeleteSqlWorkspace(ctx: RouteContext): Promise<Response> {
  const guarded = await guardAdmin(ctx, { permission: 'projects.manage' })
  if (!guarded.ok) return guarded.response
  const workspace = await findSqlWorkspaceById(ctx.env, ctx.params.id)
  if (!workspace) return errorResponse('not_found')
  if (workspace.locked_at) return errorResponse('conflict', { message: 'unlock_project_first' })
  if ((ctx.url.searchParams.get('confirm') ?? '').trim() !== workspace.name) {
    return errorResponse('bad_request', { message: 'confirm_workspace_name' })
  }
  if (!(await deleteWorkspaceStorage(ctx, workspace))) {
    return errorResponse('storage_unavailable', { message: 'sql_workspace_cleanup_failed' })
  }
  await auditEvent(ctx, {
    actorType: 'admin',
    actorId: guarded.session.userId,
    actorEmail: guarded.session.email,
    actorRole: guarded.session.role,
    category: 'admin',
    action: 'admin.sql_workspace.deleted',
    severity: 'warning',
    targetType: 'sql_workspace',
    targetId: workspace.id,
    ip: ctx.ip,
    metadata: { projectId: workspace.project_id, ownerId: workspace.owner_id, name: workspace.name },
  })
  await deleteProject(ctx.env, workspace.project_id)
  return jsonResponse({ ok: true })
}
