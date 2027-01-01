import type { ReactElement } from 'react'
import { adminPageFromPath, type AdminPageId } from '../../admin/routes'
import { useI18n } from '../../i18n'
import { AdminAi } from './AdminAi'
import { AdminAiKeys } from './AdminAiKeys'
import { AdminAiLogs } from './AdminAiLogs'
import { AdminAiProviders } from './AdminAiProviders'
import { AdminAiUsage } from './AdminAiUsage'
import { AdminDashboard } from './AdminDashboard'
import { AdminLogs } from './AdminLogs'
import { AdminProjects } from './AdminProjects'
import { AdminSecurity } from './AdminSecurity'
import { AdminSettings } from './AdminSettings'
import { AdminUsers } from './AdminUsers'

const PAGES: Record<AdminPageId, () => ReactElement> = {
  dashboard: AdminDashboard,
  users: AdminUsers,
  projects: AdminProjects,
  ai: AdminAi,
  aiProviders: AdminAiProviders,
  aiKeys: AdminAiKeys,
  aiLogs: AdminAiLogs,
  aiUsage: AdminAiUsage,
  logs: AdminLogs,
  security: AdminSecurity,
  settings: AdminSettings,
}

/**
 * Bộ định tuyến nội bộ của khu vực quản trị. Đường dẫn đã được App xác nhận
 * thuộc `/internal/<id>/admin/*`; trang nào không khớp sẽ báo không tồn tại.
 */
export function AdminPages({ path }: { path: string }) {
  const { t } = useI18n()
  const page = adminPageFromPath(path)
  const Page = page ? PAGES[page] : null
  if (!Page) return <p className="adm-empty">{t('adm.notFound')}</p>
  return <Page />
}
