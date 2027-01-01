import type { RoleName } from '../types.ts'

/** Mọi quyền trong hệ thống. Frontend không bao giờ là nguồn quyết định. */
export type Permission =
  | 'studio.use'
  | 'projects.own'
  | 'admin.access'
  | 'users.read'
  | 'users.manage'
  | 'projects.readAll'
  | 'projects.manage'
  | 'ai.monitor'
  | 'ai.manage'
  | 'ai.keys'
  | 'ai.policy'
  | 'dbms.manage'
  | 'storage.manage'
  | 'system.read'
  | 'audit.read'
  | 'admins.manage'
  | 'roles.assign'
  | 'security.manage'
  | 'sessions.revoke'
  | 'secretKey.manage'

export const ROLE_LEVEL: Record<RoleName, number> = { USER: 10, ADMIN: 20, SUPER_ADMIN: 30 }

export const ROLE_ID: Record<RoleName, string> = {
  USER: 'role_user',
  ADMIN: 'role_admin',
  SUPER_ADMIN: 'role_super_admin',
}

const USER_PERMISSIONS: Permission[] = ['studio.use', 'projects.own']

const ADMIN_PERMISSIONS: Permission[] = [
  ...USER_PERMISSIONS,
  'admin.access',
  'users.read',
  'users.manage',
  'projects.readAll',
  'projects.manage',
  'ai.monitor',
  'ai.manage',
  'dbms.manage',
  'storage.manage',
  'system.read',
  'audit.read',
]

const SUPER_ADMIN_PERMISSIONS: Permission[] = [
  ...ADMIN_PERMISSIONS,
  'ai.keys',
  'ai.policy',
  'admins.manage',
  'roles.assign',
  'security.manage',
  'sessions.revoke',
  'secretKey.manage',
]

const PERMISSIONS_BY_ROLE: Record<RoleName, Permission[]> = {
  USER: USER_PERMISSIONS,
  ADMIN: ADMIN_PERMISSIONS,
  SUPER_ADMIN: SUPER_ADMIN_PERMISSIONS,
}

export function isRoleName(value: string): value is RoleName {
  return value === 'USER' || value === 'ADMIN' || value === 'SUPER_ADMIN'
}

/** Vai trò mạnh nhất trong danh sách (bậc cao nhất thắng). */
export function primaryRole(roles: RoleName[]): RoleName {
  let best: RoleName = 'USER'
  for (const role of roles) {
    if (ROLE_LEVEL[role] > ROLE_LEVEL[best]) best = role
  }
  return best
}

export function permissionsFor(roles: RoleName[]): Permission[] {
  const granted = new Set<Permission>()
  for (const role of roles) for (const permission of PERMISSIONS_BY_ROLE[role]) granted.add(permission)
  return [...granted]
}

export function hasRole(roles: RoleName[], ...allowed: RoleName[]): boolean {
  return roles.some((role) => allowed.includes(role))
}

export function can(roles: RoleName[], permission: Permission): boolean {
  return permissionsFor(roles).includes(permission)
}

/**
 * Quy tắc phân quyền — chặn tự nâng cấp và chặn ADMIN cấp quyền quản trị:
 *  1. Không ai được đổi vai trò của chính mình.
 *  2. ADMIN chỉ gán/gỡ được vai trò USER.
 *  3. Chỉ SUPER_ADMIN gán/gỡ được ADMIN và SUPER_ADMIN.
 *  4. Không ai đổi được vai trò của một SUPER_ADMIN trừ khi chính họ là SUPER_ADMIN.
 */
export function canAssignRoles(
  actorRoles: RoleName[],
  actorId: string,
  targetId: string,
  targetRoles: RoleName[],
  nextRoles: RoleName[],
): { ok: boolean; reason?: string } {
  if (actorId === targetId) return { ok: false, reason: 'self_role_change' }

  const actorLevel = ROLE_LEVEL[primaryRole(actorRoles)]
  if (actorLevel < ROLE_LEVEL.SUPER_ADMIN) {
    for (const role of nextRoles) {
      if (ROLE_LEVEL[role] >= ROLE_LEVEL.ADMIN) return { ok: false, reason: 'role_above_actor' }
    }
    for (const role of targetRoles) {
      if (ROLE_LEVEL[role] >= ROLE_LEVEL.ADMIN) return { ok: false, reason: 'target_above_actor' }
    }
  }
  return { ok: true }
}

/** ADMIN không được đổi trạng thái của tài khoản có bậc cao hơn hoặc bằng mình. */
export function canManageUser(actorRoles: RoleName[], actorId: string, targetId: string, targetRoles: RoleName[]): boolean {
  if (actorId === targetId) return false
  const actorLevel = ROLE_LEVEL[primaryRole(actorRoles)]
  if (actorLevel >= ROLE_LEVEL.SUPER_ADMIN) return true
  const targetLevel = ROLE_LEVEL[primaryRole(targetRoles)]
  if (targetLevel >= ROLE_LEVEL.ADMIN) return false
  return true
}
