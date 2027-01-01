import { useI18n } from '../../i18n'
import { formatTimestamp } from '../../lib/api'
import type { AuditRow } from './AdminDashboard'
import {
  AdminBadge,
  AdminCard,
  AdminLoading,
  AdminNote,
  AdminPageHead,
  AdminRefresh,
  AdminStat,
  AdminTable,
  formatBytes,
  formatNumber,
  formatUptime,
  useAdminData,
} from './adminUi'

type SystemResponse = {
  app: { version: string; environment: string; uptimeSeconds: number; bootedAt: number; serverTime: number }
  database: { ok: boolean; tables: number; counts: { users: number; projects: number; auditLogs: number; aiLogs: number; adminSessions: number; userSessions: number } }
  storage: { aiEncryptionConfigured: boolean; adminPepperConfigured: boolean; bootstrapTokenConfigured: boolean }
  ai: {
    enabled: boolean
    disabledReason: string
    updatedAt: number
    dailyCallLimit: number
    userDailyCallLimit: number
    dailyTokenLimit: number
    providers: Array<{ id: string; slug: string; name: string; kind: string; enabled: boolean; health: string; healthMessage: string | null; lastCheckedAt: number | null }>
  }
  security: {
    adminLoginEnabled: boolean
    adminIdleTimeoutSeconds: number
    adminSessionMaxSeconds: number
    maxFailedLogins: number
    lockoutSeconds: number
    secretStepUpSeconds: number
    secretKeyConfigured: boolean
  }
  recentErrors: AuditRow[]
  adminActions: AuditRow[]
}

type DbmsResponse = {
  engines: Array<{ id: string; name: string; family: string }>
  converterRuns: number
  conversions: Array<{ pair: string; count: number }>
}

type StorageResponse = {
  d1: { projects: number; projectBytes: number }
  library: { files: number; contentBytes: number; legacy: number }
}

export function AdminSecurity() {
  const { t } = useI18n()
  const system = useAdminData<SystemResponse>('/api/admin/system')
  const dbms = useAdminData<DbmsResponse>('/api/admin/dbms')
  const storage = useAdminData<StorageResponse>('/api/admin/storage')

  const reload = () => {
    void system.reload()
    void dbms.reload()
    void storage.reload()
  }

  if (system.error) return <AdminNote tone="danger">{system.error}</AdminNote>
  if (system.loading && !system.data) return <AdminLoading />
  if (!system.data) return <AdminLoading />

  const data = system.data
  const flag = (value: boolean) => (
    <AdminBadge tone={value ? 'ok' : 'warn'}>{value ? t('adm.security.configured') : t('adm.security.missing')}</AdminBadge>
  )

  return (
    <>
      <AdminPageHead
        title={t('adm.nav.security')}
        hint={t('adm.security.hint')}
        actions={<AdminRefresh onClick={reload} busy={system.loading} />}
      />

      <div className="adm-grid">
        <AdminStat label={t('adm.security.version')} value={data.app.version} hint={data.app.environment} />
        <AdminStat label={t('adm.security.uptime')} value={formatUptime(data.app.uptimeSeconds)} hint={formatTimestamp(data.app.bootedAt)} />
        <AdminStat
          label={t('adm.security.database')}
          value={data.database.ok ? t('adm.security.dbOk') : t('adm.security.dbDown')}
          tone={data.database.ok ? 'ok' : 'danger'}
          hint={t('adm.security.tables', { count: data.database.tables })}
        />
        <AdminStat label={t('adm.overview.users')} value={formatNumber(data.database.counts.users)} hint={t('adm.overview.projects') + `: ${formatNumber(data.database.counts.projects)}`} />
        <AdminStat label={t('adm.security.sessions')} value={formatNumber(data.database.counts.adminSessions)} hint={t('adm.overview.sessions') + `: ${formatNumber(data.database.counts.userSessions)}`} />
        <AdminStat label={t('adm.security.auditRows')} value={formatNumber(data.database.counts.auditLogs)} hint={t('adm.aiLogs.title') + `: ${formatNumber(data.database.counts.aiLogs)}`} />
      </div>

      <AdminCard title={t('adm.security.aiTitle')} subtitle={t('adm.security.aiSubtitle')}>
        <div className="adm-toolbar">
          <AdminBadge tone={data.ai.enabled ? 'ok' : 'muted'}>{t('adm.ai.switch')}: {data.ai.enabled ? 'ON' : 'OFF'}</AdminBadge>
          {!data.ai.enabled && data.ai.disabledReason && <span className="adm-note">{t('adm.ai.disabledReason', { reason: data.ai.disabledReason })}</span>}
        </div>
        <AdminTable<SystemResponse['ai']['providers'][number] & Record<string, unknown>>
          rows={data.ai.providers as Array<SystemResponse['ai']['providers'][number] & Record<string, unknown>>}
          rowKey={(row) => row.id}
          empty={t('adm.ai.noProviders')}
          columns={[
            { key: 'name', label: t('adm.col.provider') },
            { key: 'kind', label: t('adm.col.kind') },
            {
              key: 'enabled',
              label: t('adm.col.status'),
              render: (row) => <AdminBadge tone={row.enabled ? 'ok' : 'muted'}>{row.enabled ? 'ON' : 'OFF'}</AdminBadge>,
            },
            {
              key: 'health',
              label: t('adm.col.health'),
              render: (row) => (
                <div>
                  <AdminBadge tone={row.health === 'ok' ? 'ok' : row.health === 'error' ? 'danger' : 'muted'}>{row.health}</AdminBadge>
                  {row.healthMessage && <div className="adm-note">{row.healthMessage}</div>}
                </div>
              ),
            },
            { key: 'lastCheckedAt', label: t('adm.col.lastChecked'), mono: true, render: (row) => formatTimestamp(row.lastCheckedAt) },
          ]}
        />
      </AdminCard>

      <AdminCard title={t('adm.security.configTitle')}>
        <dl className="adm-kv">
          <dt>{t('adm.settings.loginEnabled')}</dt><dd>{data.security.adminLoginEnabled ? t('adm.settings.loginOn') : t('adm.settings.loginOff')}</dd>
          <dt>{t('adm.settings.idle')}</dt><dd>{data.security.adminIdleTimeoutSeconds}</dd>
          <dt>{t('adm.settings.max')}</dt><dd>{data.security.adminSessionMaxSeconds}</dd>
          <dt>{t('adm.settings.maxFailed')}</dt><dd>{data.security.maxFailedLogins}</dd>
          <dt>{t('adm.settings.lockout')}</dt><dd>{data.security.lockoutSeconds}</dd>
          <dt>{t('adm.settings.stepUp')}</dt><dd>{data.security.secretStepUpSeconds}</dd>
          <dt>{t('adm.settings.secretTitle')}</dt><dd>{flag(data.security.secretKeyConfigured)}</dd>
          <dt>{t('adm.security.pepper')}</dt><dd>{flag(data.storage.adminPepperConfigured)}</dd>
          <dt>{t('adm.security.aiEncryption')}</dt><dd>{flag(data.storage.aiEncryptionConfigured)}</dd>
          <dt>{t('adm.security.bootstrapToken')}</dt><dd>{flag(data.storage.bootstrapTokenConfigured)}</dd>
          <dt>{t('adm.security.aiLimits')}</dt>
          <dd>
            {t('adm.security.aiLimitsValue', {
              daily: data.ai.dailyCallLimit || '∞',
              user: data.ai.userDailyCallLimit || '∞',
              tokens: data.ai.dailyTokenLimit || '∞',
            })}
          </dd>
        </dl>
      </AdminCard>

      <AdminCard title={t('adm.security.errorsTitle')}>
        <AdminTable<AuditRow & Record<string, unknown>>
          rows={data.recentErrors as Array<AuditRow & Record<string, unknown>>}
          rowKey={(row) => String(row.id)}
          empty={t('adm.dashboard.noErrors')}
          columns={[
            { key: 'created_at', label: t('adm.col.time'), mono: true, render: (row) => formatTimestamp(row.created_at) },
            { key: 'level', label: t('adm.col.level'), render: (row) => <AdminBadge tone="danger">{row.level ?? 'ERROR'}</AdminBadge> },
            { key: 'action', label: t('adm.col.action'), mono: true },
            { key: 'category', label: t('adm.col.category') },
          ]}
        />
      </AdminCard>

      <AdminCard title={t('adm.security.adminActionsTitle')}>
        <AdminTable<AuditRow & Record<string, unknown>>
          rows={data.adminActions as Array<AuditRow & Record<string, unknown>>}
          rowKey={(row) => String(row.id)}
          columns={[
            { key: 'created_at', label: t('adm.col.time'), mono: true, render: (row) => formatTimestamp(row.created_at) },
            { key: 'action', label: t('adm.col.action'), mono: true },
            { key: 'actor_email', label: t('adm.col.actor'), render: (row) => row.actor_email ?? row.actor_type ?? '—' },
            { key: 'level', label: t('adm.col.level'), render: (row) => <AdminBadge tone="muted">{row.level ?? 'INFO'}</AdminBadge> },
            { key: 'ip', label: t('adm.col.ip'), mono: true, render: (row) => row.ip ?? '—' },
          ]}
        />
      </AdminCard>

      {dbms.data && (
        <AdminCard title={t('adm.dbms.engines')} subtitle={t('adm.dbms.runs') + `: ${formatNumber(dbms.data.converterRuns)}`}>
          <AdminTable<Record<string, unknown>>
            rows={dbms.data.engines as unknown as Array<Record<string, unknown>>}
            rowKey={(row) => String(row.id)}
            columns={[
              { key: 'name', label: t('adm.col.dbms') },
              { key: 'family', label: t('adm.col.family') },
            ]}
          />
        </AdminCard>
      )}

      {storage.data && (
        <AdminCard title={t('adm.storage.d1Projects')}>
          <div className="adm-toolbar">
            <span className="adm-note">
              {t('adm.storage.bytes', { bytes: formatBytes(storage.data.d1.projectBytes) })} · {formatNumber(storage.data.d1.projects)}
            </span>
            <span className="adm-note">
              {t('adm.storage.library')}: {formatBytes(storage.data.library.contentBytes)} · {formatNumber(storage.data.library.files)}
            </span>
            {storage.data.library.legacy > 0 && (
              <span className="adm-note">{t('adm.storage.legacy', { count: formatNumber(storage.data.library.legacy) })}</span>
            )}
          </div>
        </AdminCard>
      )}
    </>
  )
}
