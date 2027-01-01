import {
  Activity,
  BarChart3,
  FolderKanban,
  KeyRound,
  LayoutDashboard,
  ScrollText,
  Server,
  Settings,
  ShieldCheck,
  Sparkles,
  Users,
  type LucideIcon,
} from 'lucide-react'
import type { TranslationKey } from '../i18n'

/**
 * Khu vực quản trị là một hệ thống ĐỘC LẬP với khu vực người dùng:
 * đường dẫn cố định dưới `/internal/<id>/admin`, không nằm trong `/user/...`,
 * không dùng chung cookie hay API với người dùng thường.
 *
 * Đường dẫn bí mật chỉ giảm khả năng bị dò; quyền thật được quyết định ở Worker
 * (phiên quản trị + RBAC trên từng API).
 */
export const ADMIN_BASE = '/internal/a8f92d71c6e84b/admin'

export type AdminPageId =
  | 'dashboard'
  | 'users'
  | 'projects'
  | 'ai'
  | 'aiProviders'
  | 'aiKeys'
  | 'aiLogs'
  | 'aiUsage'
  | 'logs'
  | 'security'
  | 'settings'

export const adminRoutes: Record<AdminPageId, string> = {
  dashboard: `${ADMIN_BASE}/dashboard`,
  users: `${ADMIN_BASE}/users`,
  projects: `${ADMIN_BASE}/projects`,
  ai: `${ADMIN_BASE}/ai`,
  aiProviders: `${ADMIN_BASE}/ai/providers`,
  aiKeys: `${ADMIN_BASE}/ai/keys`,
  aiLogs: `${ADMIN_BASE}/ai/logs`,
  aiUsage: `${ADMIN_BASE}/ai/usage`,
  logs: `${ADMIN_BASE}/logs`,
  security: `${ADMIN_BASE}/security`,
  settings: `${ADMIN_BASE}/settings`,
}

export const ADMIN_LOGIN_PATH = ADMIN_BASE

export type AdminNavItem = {
  id: AdminPageId
  path: string
  labelKey: TranslationKey
  hintKey: TranslationKey
  icon: LucideIcon
  permission: string
}

export type AdminNavGroup = {
  id: string
  labelKey: TranslationKey
  icon: LucideIcon
  items: AdminNavItem[]
}

/** Đúng 5 nhóm điều hướng; chức năng cùng nhóm nằm trong menu con. */
export const adminNavGroups: AdminNavGroup[] = [
  {
    id: 'overview',
    labelKey: 'adm.nav.g.overview',
    icon: LayoutDashboard,
    items: [
      {
        id: 'dashboard',
        path: adminRoutes.dashboard,
        labelKey: 'adm.nav.overview',
        hintKey: 'adm.hint.overview',
        icon: LayoutDashboard,
        permission: 'admin.access',
      },
    ],
  },
  {
    id: 'people',
    labelKey: 'adm.nav.g.people',
    icon: Users,
    items: [
      { id: 'users', path: adminRoutes.users, labelKey: 'adm.nav.users', hintKey: 'adm.hint.users', icon: Users, permission: 'users.read' },
      {
        id: 'projects',
        path: adminRoutes.projects,
        labelKey: 'adm.nav.projects',
        hintKey: 'adm.hint.projects',
        icon: FolderKanban,
        permission: 'projects.readAll',
      },
    ],
  },
  {
    id: 'ai',
    labelKey: 'adm.nav.g.ai',
    icon: Sparkles,
    items: [
      { id: 'ai', path: adminRoutes.ai, labelKey: 'adm.nav.aiOverview', hintKey: 'adm.hint.ai', icon: Sparkles, permission: 'ai.monitor' },
      {
        id: 'aiProviders',
        path: adminRoutes.aiProviders,
        labelKey: 'adm.nav.providers',
        hintKey: 'adm.hint.providers',
        icon: Server,
        permission: 'ai.manage',
      },
      { id: 'aiKeys', path: adminRoutes.aiKeys, labelKey: 'adm.nav.keys', hintKey: 'adm.hint.keys', icon: KeyRound, permission: 'ai.keys' },
      { id: 'aiLogs', path: adminRoutes.aiLogs, labelKey: 'adm.nav.aiLogs', hintKey: 'adm.hint.aiLogs', icon: ScrollText, permission: 'ai.monitor' },
      { id: 'aiUsage', path: adminRoutes.aiUsage, labelKey: 'adm.nav.usage', hintKey: 'adm.hint.usage', icon: BarChart3, permission: 'ai.monitor' },
    ],
  },
  {
    id: 'logs',
    labelKey: 'adm.nav.g.logs',
    icon: Activity,
    items: [
      { id: 'logs', path: adminRoutes.logs, labelKey: 'adm.nav.logs', hintKey: 'adm.hint.logs', icon: Activity, permission: 'audit.read' },
    ],
  },
  {
    id: 'system',
    labelKey: 'adm.nav.g.system',
    icon: ShieldCheck,
    items: [
      {
        id: 'security',
        path: adminRoutes.security,
        labelKey: 'adm.nav.security',
        hintKey: 'adm.hint.security',
        icon: ShieldCheck,
        permission: 'system.read',
      },
      {
        id: 'settings',
        path: adminRoutes.settings,
        labelKey: 'adm.nav.settings',
        hintKey: 'adm.hint.settings',
        icon: Settings,
        permission: 'security.manage',
      },
    ],
  },
]

export const adminPageIds = adminNavGroups.flatMap((group) => group.items.map((item) => item.id))

/** Trang hiện tại theo đường dẫn; `null` = không có trang quản trị nào khớp. */
export function adminPageFromPath(path: string): AdminPageId | null {
  const ordered = [...adminPageIds].sort((left, right) => adminRoutes[right].length - adminRoutes[left].length)
  for (const id of ordered) {
    if (path === adminRoutes[id]) return id
  }
  return null
}

/** Đường dẫn cũ `/admin/*` được chuyển hướng sang địa chỉ cố định mới. */
export function legacyAdminRedirect(path: string): string | null {
  if (path !== '/admin' && !path.startsWith('/admin/')) return null
  if (path === '/admin' || path === '/admin/login') return ADMIN_LOGIN_PATH
  const suffix = path.slice('/admin'.length)
  const known = Object.values(adminRoutes).find((route) => route.endsWith(suffix))
  return known ?? ADMIN_LOGIN_PATH
}
