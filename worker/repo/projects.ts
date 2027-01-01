import type { Env } from '../types.ts'
import { generateToken } from '../lib/crypto.ts'
import { nowSeconds } from '../lib/http.ts'

export type ProjectRow = {
  id: string
  owner_id: string
  name: string
  dbms: string
  description: string | null
  data: string
  table_count: number
  created_at: number
  updated_at: number
  locked_at: number | null
  locked_by: string | null
  lock_reason: string | null
}

export type ProjectSummary = Omit<ProjectRow, 'data'> & { data_bytes: number }

const SUMMARY_COLUMNS = 'p.id, p.owner_id, p.name, p.dbms, p.description, p.table_count, p.created_at, p.updated_at, '
  + 'p.locked_at, p.locked_by, p.lock_reason, LENGTH(p.data) AS data_bytes'

/**
 * Ghi nhật ký hoạt động dự án vào `project_activity_logs` (migration 0005).
 * Best effort: nhật ký là kênh quan sát nên lỗi ghi log không làm hỏng thao tác.
 * Không bao giờ ghi nội dung SQL hay dữ liệu bí mật vào `detail`.
 */
export async function logProjectActivity(
  env: Env,
  input: {
    projectId: string | null
    userId: string | null
    action: string
    level?: 'INFO' | 'WARNING' | 'ERROR' | 'CRITICAL'
    detail?: Record<string, unknown> | null
  },
): Promise<void> {
  try {
    await env.DB.prepare(
      'INSERT INTO project_activity_logs (project_id, user_id, action, level, detail, created_at) '
      + 'VALUES (?, ?, ?, ?, ?, ?)',
    ).bind(
      input.projectId,
      input.userId,
      input.action.slice(0, 64),
      input.level ?? 'INFO',
      input.detail ? JSON.stringify(input.detail).slice(0, 2_000) : null,
      nowSeconds(),
    ).run()
  } catch {
    // bỏ qua: không được làm hỏng nghiệp vụ dự án
  }
}

export async function listProjectsByOwner(env: Env, ownerId: string, limit = 100): Promise<ProjectSummary[]> {
  const rows = await env.DB.prepare(
    `SELECT ${SUMMARY_COLUMNS} FROM projects p WHERE p.owner_id = ? ORDER BY p.updated_at DESC LIMIT ?`,
  ).bind(ownerId, limit).all<ProjectSummary>()
  return rows.results
}

export type AdminProjectFilters = { query?: string; dbms?: string; state?: 'locked' | 'open' | '' }

/** Danh sách dự án cho Admin: lọc theo tên/chủ sở hữu, DBMS và trạng thái khoá. */
export async function listAllProjects(
  env: Env,
  limit = 100,
  offset = 0,
  filters: AdminProjectFilters = {},
): Promise<{ rows: Array<ProjectSummary & { owner_email: string }>; total: number }> {
  const clauses: string[] = []
  const params: unknown[] = []
  if (filters.query) {
    const pattern = `%${filters.query.replace(/[%_]/g, (match) => `\\${match}`)}%`
    clauses.push("(p.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\')")
    params.push(pattern, pattern)
  }
  if (filters.dbms) {
    clauses.push('p.dbms = ?')
    params.push(filters.dbms)
  }
  if (filters.state === 'locked') clauses.push('p.locked_at IS NOT NULL')
  if (filters.state === 'open') clauses.push('p.locked_at IS NULL')
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''

  const total = await env.DB.prepare(
    `SELECT COUNT(*) AS total FROM projects p JOIN users u ON u.id = p.owner_id ${where}`,
  ).bind(...params).first<{ total: number }>()
  const rows = await env.DB.prepare(
    `SELECT ${SUMMARY_COLUMNS}, u.email AS owner_email FROM projects p JOIN users u ON u.id = p.owner_id ${where} `
    + 'ORDER BY p.updated_at DESC LIMIT ? OFFSET ?',
  ).bind(...params, limit, offset).all<ProjectSummary & { owner_email: string }>()
  return { rows: rows.results, total: Number(total?.total ?? 0) }
}

/** Khoá / mở khoá dự án. Dự án bị khoá thì chủ sở hữu không sửa hay xoá được. */
export async function setProjectLock(
  env: Env,
  id: string,
  locked: boolean,
  actorId: string | null,
  reason: string | null,
): Promise<ProjectRow | null> {
  const existing = await findProject(env, id)
  if (!existing) return null
  const now = nowSeconds()
  const next: ProjectRow = {
    ...existing,
    locked_at: locked ? now : null,
    locked_by: locked ? actorId : null,
    lock_reason: locked ? reason : null,
    updated_at: existing.updated_at,
  }
  await env.DB.prepare('UPDATE projects SET locked_at = ?, locked_by = ?, lock_reason = ? WHERE id = ?')
    .bind(next.locked_at, next.locked_by, next.lock_reason, id).run()
  await logProjectActivity(env, {
    projectId: id,
    userId: actorId,
    action: locked ? 'project.locked' : 'project.unlocked',
    level: locked ? 'WARNING' : 'INFO',
    detail: { locked, reason: reason ?? null },
  })
  return next
}

export async function findProject(env: Env, id: string): Promise<ProjectRow | null> {
  return env.DB.prepare('SELECT * FROM projects WHERE id = ?').bind(id).first<ProjectRow>()
}

export type ProjectInput = {
  ownerId: string
  name: string
  dbms: string
  description: string | null
  data: string
  tableCount: number
}

export async function createProject(env: Env, input: ProjectInput): Promise<ProjectRow> {
  const now = nowSeconds()
  const id = `prj_${generateToken(12)}`
  await env.DB.prepare(
    'INSERT INTO projects (id, owner_id, name, dbms, description, data, table_count, created_at, updated_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(id, input.ownerId, input.name, input.dbms, input.description, input.data, input.tableCount, now, now).run()
  await logProjectActivity(env, {
    projectId: id,
    userId: input.ownerId,
    action: 'project.created',
    detail: { name: input.name, dbms: input.dbms, tableCount: input.tableCount },
  })

  return {
    id,
    owner_id: input.ownerId,
    name: input.name,
    dbms: input.dbms,
    description: input.description,
    data: input.data,
    table_count: input.tableCount,
    created_at: now,
    updated_at: now,
    locked_at: null,
    locked_by: null,
    lock_reason: null,
  }
}

export async function updateProject(
  env: Env,
  id: string,
  patch: { name?: string; dbms?: string; description?: string | null; data?: string; tableCount?: number },
): Promise<ProjectRow | null> {
  const existing = await findProject(env, id)
  if (!existing) return null
  const next: ProjectRow = {
    ...existing,
    name: patch.name ?? existing.name,
    dbms: patch.dbms ?? existing.dbms,
    description: patch.description === undefined ? existing.description : patch.description,
    data: patch.data ?? existing.data,
    table_count: patch.tableCount ?? existing.table_count,
    updated_at: nowSeconds(),
  }
  await env.DB.prepare(
    'UPDATE projects SET name = ?, dbms = ?, description = ?, data = ?, table_count = ?, updated_at = ? WHERE id = ?',
  ).bind(next.name, next.dbms, next.description, next.data, next.table_count, next.updated_at, id).run()
  await logProjectActivity(env, {
    projectId: id,
    userId: existing.owner_id,
    action: 'project.updated',
    detail: {
      changed: Object.keys(patch).filter((key) => patch[key as keyof typeof patch] !== undefined),
      tableCount: next.table_count,
    },
  })
  return next
}

export async function deleteProject(env: Env, id: string): Promise<boolean> {
  const existing = await findProject(env, id)
  const result = await env.DB.prepare('DELETE FROM projects WHERE id = ?').bind(id).run()
  const removed = Number(result.meta.changes ?? 0) > 0
  if (removed) {
    // Dự án đã bị xoá nên log giữ lại bằng project_id NULL (ON DELETE SET NULL)
    // để lịch sử không mất theo dự án.
    await logProjectActivity(env, {
      projectId: null,
      userId: existing?.owner_id ?? null,
      action: 'project.deleted',
      level: 'WARNING',
      detail: { projectId: id, name: existing?.name ?? null },
    })
  }
  return removed
}

export async function countProjects(env: Env): Promise<{ total: number; bytes: number }> {
  const row = await env.DB.prepare('SELECT COUNT(*) AS total, COALESCE(SUM(LENGTH(data)), 0) AS bytes FROM projects')
    .first<{ total: number; bytes: number }>()
  return { total: Number(row?.total ?? 0), bytes: Number(row?.bytes ?? 0) }
}
