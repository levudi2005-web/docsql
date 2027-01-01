import { ArrowUpRight } from 'lucide-react'
import { adminRoutes } from '../../admin/routes'
import { useI18n } from '../../i18n'
import { formatTimestamp } from '../../lib/api'
import { Link } from '../../lib/router'
import {
  AdminBadge,
  AdminBarChart,
  AdminCard,
  AdminEmpty,
  AdminLoading,
  AdminNote,
  AdminPageHead,
  AdminRefresh,
  AdminStat,
  AdminTable,
  formatBytes,
  formatDuration,
  formatNumber,
  useAdminData,
} from './adminUi'

export type AuditRow = {
  id: number | string
  created_at: number
  actor_type?: string
  actor_email: string | null
  actor_role?: string | null
  category?: string
  action: string
  severity?: string
  level?: string
  status?: string
  target_type?: string | null
  target_id?: string | null
  ip?: string | null
  metadata?: unknown
}

type OverviewResponse = {
  stats: {
    usersTotal: number
    adminsTotal: number
    projectsTotal: number
    projectsBytes: number
    userSessions: number
    adminSessions: number
    stepUpSessions: number
    failedAdminLogins24h: number
  }
  recentAudit: AuditRow[]
}

type AiOverview = {
  global: {
    enabled: boolean
    disabledReason: string
    ready: boolean
    activeProvider: { slug: string; name: string; model: string } | null
  }
  providers: Array<{ id: string; name: string; enabled: boolean }>
  totals: {
    today: { calls: number; total_tokens: number }
    last24h: { calls: number; success: number; avg_latency_ms: number }
  }
  series: Array<{ label: string; calls: number; success: number; errors: number }>
}

export function AdminDashboard() {
  const { t } = useI18n()
  const overview = useAdminData<OverviewResponse>('/api/admin/overview')
  const ai = useAdminData<AiOverview>('/api/admin/ai')

  const reload = () => {
    void overview.reload()
    void ai.reload()
  }

  if (overview.error || ai.error) return <AdminNote tone="danger">{overview.error || ai.error}</AdminNote>
  if (overview.loading && !overview.data) return <AdminLoading />
  if (!overview.data) return <AdminLoading />

  const stats = overview.data.stats
  const aiData = ai.data
  const calls24h = aiData?.totals.last24h.calls ?? 0
  const success24h = aiData?.totals.last24h.success ?? 0
  const successRate = calls24h > 0 ? `${((success24h / calls24h) * 100).toFixed(1)}%` : t('adm.dashboard.noData')

  return (
    <>
      <AdminPageHead
        title={t('adm.dashboard.title')}
        hint={t('adm.dashboard.hint')}
        actions={<AdminRefresh onClick={reload} busy={overview.loading || ai.loading} />}
      />

      <div className="adm-grid">
        <AdminStat label={t('adm.overview.users')} value={formatNumber(stats.usersTotal)} hint={t('adm.dashboard.admins', { count: stats.adminsTotal })} />
        <AdminStat
          label={t('adm.overview.sessions')}
          value={formatNumber(stats.userSessions)}
          hint={t('adm.overview.adminSessions', { count: stats.adminSessions, stepUp: stats.stepUpSessions })}
        />
        <AdminStat
          label={t('adm.overview.projects')}
          value={formatNumber(stats.projectsTotal)}
          hint={t('adm.dashboard.storage', { size: formatBytes(stats.projectsBytes) })}
        />
        <AdminStat
          label={t('adm.overview.failedLogins')}
          value={formatNumber(stats.failedAdminLogins24h)}
          tone={stats.failedAdminLogins24h > 0 ? 'warn' : undefined}
        />
        <AdminStat
          label={t('adm.ai.requests')}
          value={formatNumber(aiData?.totals.today.calls ?? 0)}
          hint={t('adm.dashboard.aiTokens', { count: formatNumber(aiData?.totals.today.total_tokens ?? 0) })}
        />
        <AdminStat
          label={t('adm.dashboard.successRate')}
          value={successRate}
          hint={t('adm.dashboard.calls24h', { count: formatNumber(calls24h) })}
          tone={calls24h > 0 && success24h === 0 ? 'danger' : undefined}
        />
      </div>

      {aiData && (
        <AdminCard
          title={t('adm.dashboard.aiTitle')}
          actions={
            <Link to={adminRoutes.ai} className="adm-btn is-ghost">
              {t('adm.dashboard.openAi')}
              <ArrowUpRight size={13} />
            </Link>
          }
        >
          <div className="adm-toolbar">
            <AdminBadge tone={aiData.global.enabled ? 'ok' : 'muted'}>
              {t('adm.ai.switch')}: {aiData.global.enabled ? 'ON' : 'OFF'}
            </AdminBadge>
            {aiData.global.activeProvider ? (
              <AdminBadge tone="accent">
                {aiData.global.activeProvider.name} · {aiData.global.activeProvider.model}
              </AdminBadge>
            ) : (
              <AdminBadge tone="warn">{t('adm.ai.notReady')}</AdminBadge>
            )}
            <span className="adm-note">
              {!aiData.global.enabled && aiData.global.disabledReason
                ? t('adm.ai.disabledReason', { reason: aiData.global.disabledReason })
                : t('adm.ai.providersConfigured', { count: aiData.providers.length })}
            </span>
          </div>
        </AdminCard>
      )}

      <AdminCard title={t('adm.dashboard.chartTitle')} subtitle={t('adm.dashboard.chartHint')}>
        {aiData && aiData.series.length > 0 ? (
          <AdminBarChart points={aiData.series.map((point) => ({ label: point.label, value: point.success, danger: point.errors }))} />
        ) : (
          <AdminEmpty hint={t('adm.dashboard.noAiData')} />
        )}
        <p className="adm-note">{t('adm.ai.latency', { value: formatDuration(aiData?.totals.last24h.avg_latency_ms ?? 0) })}</p>
      </AdminCard>

      <AdminCard title={t('adm.overview.recent')}>
        <AdminTable<AuditRow>
          rows={overview.data.recentAudit}
          rowKey={(row) => String(row.id)}
          columns={[
            { key: 'created_at', label: t('adm.col.time'), mono: true, render: (row) => formatTimestamp(row.created_at) },
            { key: 'action', label: t('adm.col.action'), mono: true },
            {
              key: 'level',
              label: t('adm.col.level'),
              render: (row) => (
                <AdminBadge tone={row.level === 'CRITICAL' || row.level === 'SECURITY' ? 'danger' : row.level === 'WARNING' ? 'warn' : 'muted'}>
                  {row.level ?? row.severity ?? 'INFO'}
                </AdminBadge>
              ),
            },
            { key: 'actor_email', label: t('adm.col.actor'), render: (row) => row.actor_email ?? row.actor_type ?? '—' },
            { key: 'ip', label: t('adm.col.ip'), mono: true, render: (row) => row.ip ?? '—' },
          ]}
        />
      </AdminCard>
    </>
  )
}
