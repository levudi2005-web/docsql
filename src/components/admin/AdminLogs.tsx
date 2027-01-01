import { useState } from 'react'
import { Download } from 'lucide-react'
import { useI18n } from '../../i18n'
import { formatTimestamp } from '../../lib/api'
import type { AuditRow } from './AdminDashboard'
import {
  AdminBadge,
  AdminCard,
  AdminLoading,
  AdminModal,
  AdminNote,
  AdminPageHead,
  AdminRefresh,
  AdminTable,
  useAdminData,
} from './adminUi'

const LEVELS = ['', 'INFO', 'WARNING', 'ERROR', 'CRITICAL', 'SECURITY']
const CATEGORIES = ['', 'auth', 'security', 'admin', 'project', 'converter', 'ai', 'storage', 'system']

export function AdminLogs() {
  const { t } = useI18n()
  const [level, setLevel] = useState('')
  const [category, setCategory] = useState('')
  const [actor, setActor] = useState('')
  const [status, setStatus] = useState('')
  const [detail, setDetail] = useState<AuditRow | null>(null)

  const params = new URLSearchParams({ limit: '200' })
  if (level) params.set('level', level)
  if (category) params.set('category', category)
  if (actor.trim()) params.set('actor', actor.trim())
  if (status) params.set('status', status)
  const queryString = params.toString()
  const logs = useAdminData<{ logs: AuditRow[]; levels: string[] }>(`/api/admin/logs?${queryString}`)

  const tone = (value?: string) =>
    value === 'CRITICAL' || value === 'SECURITY' || value === 'ERROR' ? 'danger' : value === 'WARNING' ? 'warn' : 'muted'

  return (
    <>
      <AdminPageHead
        title={t('adm.nav.logs')}
        hint={t('adm.logs.hint')}
        actions={
          <>
            <a className="adm-btn" href={`/api/admin/logs.csv?${queryString}`} download>
              <Download size={13} />{t('adm.exportCsv')}
            </a>
            <AdminRefresh onClick={() => void logs.reload()} busy={logs.loading} />
          </>
        }
      />

      <div className="adm-toolbar">
        <select className="adm-select" value={level} aria-label={t('adm.col.level')} onChange={(event) => setLevel(event.target.value)}>
          {LEVELS.map((option) => (
            <option key={option} value={option}>{option || t('adm.logs.allLevels')}</option>
          ))}
        </select>
        <select className="adm-select" value={category} aria-label={t('adm.col.category')} onChange={(event) => setCategory(event.target.value)}>
          {CATEGORIES.map((option) => (
            <option key={option} value={option}>{option || t('adm.logs.all')}</option>
          ))}
        </select>
        <select className="adm-select" value={status} aria-label={t('adm.col.status')} onChange={(event) => setStatus(event.target.value)}>
          <option value="">{t('adm.filter.allStatus')}</option>
          <option value="ok">{t('adm.status.ok')}</option>
          <option value="failed">{t('adm.status.failed')}</option>
        </select>
        <input className="adm-input" value={actor} placeholder={t('adm.logs.actorPlaceholder')} onChange={(event) => setActor(event.target.value)} />
      </div>

      {logs.error ? (
        <AdminNote tone="danger">{logs.error}</AdminNote>
      ) : logs.loading && !logs.data ? (
        <AdminLoading />
      ) : (
        <AdminCard title={t('adm.logs.title')}>
          <AdminTable<AuditRow & Record<string, unknown>>
            rows={(logs.data?.logs ?? []) as Array<AuditRow & Record<string, unknown>>}
            rowKey={(row) => String(row.id)}
            columns={[
              { key: 'created_at', label: t('adm.col.time'), mono: true, render: (row) => formatTimestamp(row.created_at) },
              { key: 'level', label: t('adm.col.level'), render: (row) => <AdminBadge tone={tone(row.level)}>{row.level ?? 'INFO'}</AdminBadge> },
              { key: 'category', label: t('adm.col.category') },
              { key: 'action', label: t('adm.col.action'), mono: true },
              {
                key: 'status',
                label: t('adm.col.status'),
                render: (row) =>
                  row.status === 'failed' ? (
                    <AdminBadge tone="danger">{t('adm.status.failed')}</AdminBadge>
                  ) : (
                    <AdminBadge tone="ok">{t('adm.status.ok')}</AdminBadge>
                  ),
              },
              { key: 'actor_email', label: t('adm.col.actor'), render: (row) => row.actor_email ?? row.actor_type ?? '—' },
              {
                key: 'actions',
                label: t('adm.col.actions'),
                render: (row) => (
                  <button type="button" className="adm-btn is-ghost is-sm" onClick={() => setDetail(row)}>
                    {t('adm.detail')}
                  </button>
                ),
              },
            ]}
          />
        </AdminCard>
      )}
      <p className="adm-note">{t('adm.logs.note')}</p>

      <AdminModal open={Boolean(detail)} title={t('adm.logs.detailTitle')} onClose={() => setDetail(null)}>
        {detail && (
          <dl className="adm-kv">
            <dt>{t('adm.col.time')}</dt><dd>{formatTimestamp(detail.created_at)}</dd>
            <dt>{t('adm.col.level')}</dt><dd>{detail.level ?? 'INFO'}</dd>
            <dt>{t('adm.col.category')}</dt><dd>{detail.category ?? '—'}</dd>
            <dt>{t('adm.col.action')}</dt><dd className="adm-mono">{detail.action}</dd>
            <dt>{t('adm.col.actor')}</dt><dd>{detail.actor_email ?? detail.actor_type ?? '—'}</dd>
            <dt>{t('adm.col.role')}</dt><dd>{detail.actor_role ?? '—'}</dd>
            <dt>{t('adm.col.ip')}</dt><dd className="adm-mono">{detail.ip ?? '—'}</dd>
            <dt>{t('adm.col.metadata')}</dt><dd className="adm-mono">{detail.metadata ? JSON.stringify(detail.metadata) : '—'}</dd>
          </dl>
        )}
      </AdminModal>
    </>
  )
}
