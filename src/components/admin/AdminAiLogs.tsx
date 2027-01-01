import { useState } from 'react'
import { Download } from 'lucide-react'
import { useI18n, type TranslationKey } from '../../i18n'
import { formatTimestamp } from '../../lib/api'
import {
  AdminBadge,
  AdminCard,
  AdminLoading,
  AdminModal,
  AdminNote,
  AdminPageHead,
  AdminRefresh,
  AdminTable,
  formatDuration,
  formatMicros,
  formatNumber,
  useAdminData,
} from './adminUi'

type LogRow = {
  id: number
  createdAt: number
  userEmail: string | null
  providerSlug: string | null
  modelKey: string | null
  feature: string
  status: 'success' | 'error'
  errorCode: string | null
  httpStatus: number | null
  promptTokens: number
  completionTokens: number
  totalTokens: number
  latencyMs: number
  estimatedCostMicros: number | null
  fallbackFrom: string | null
  requestId: string | null
}

const RANGES: Array<{ value: string; key: TranslationKey }> = [
  { value: '24h', key: 'adm.range.24h' },
  { value: '7d', key: 'adm.range.7d' },
  { value: '30d', key: 'adm.range.30d' },
  { value: '90d', key: 'adm.range.90d' },
]

export function AdminAiLogs() {
  const { t } = useI18n()
  const [range, setRange] = useState('7d')
  const [status, setStatus] = useState('')
  const [query, setQuery] = useState('')
  const [detail, setDetail] = useState<LogRow | null>(null)

  const params = new URLSearchParams({ range, limit: '200' })
  if (status) params.set('status', status)
  if (query.trim()) params.set('q', query.trim())
  const queryString = params.toString()
  const logs = useAdminData<{ logs: LogRow[]; total: number }>(`/api/admin/ai/logs?${queryString}`)

  return (
    <>
      <AdminPageHead
        title={t('adm.nav.aiLogs')}
        hint={t('adm.aiLogs.hint')}
        actions={
          <>
            <a className="adm-btn" href={`/api/admin/ai/logs.csv?${queryString}`} download>
              <Download size={13} />{t('adm.exportCsv')}
            </a>
            <AdminRefresh onClick={() => void logs.reload()} busy={logs.loading} />
          </>
        }
      />

      <div className="adm-toolbar">
        <select className="adm-select" value={range} aria-label={t('adm.filter.range')} onChange={(event) => setRange(event.target.value)}>
          {RANGES.map((option) => (
            <option key={option.value} value={option.value}>{t(option.key)}</option>
          ))}
        </select>
        <select className="adm-select" value={status} aria-label={t('adm.col.status')} onChange={(event) => setStatus(event.target.value)}>
          <option value="">{t('adm.filter.allStatus')}</option>
          <option value="success">{t('adm.status.success')}</option>
          <option value="error">{t('adm.status.error')}</option>
        </select>
        <input className="adm-input" value={query} placeholder={t('adm.aiLogs.search')} onChange={(event) => setQuery(event.target.value)} />
        <span className="adm-note">{t('adm.aiLogs.total', { count: formatNumber(logs.data?.total ?? 0) })}</span>
      </div>

      {logs.error ? (
        <AdminNote tone="danger">{logs.error}</AdminNote>
      ) : logs.loading && !logs.data ? (
        <AdminLoading />
      ) : (
        <AdminCard title={t('adm.aiLogs.title')}>
          <AdminTable<LogRow & Record<string, unknown>>
            rows={(logs.data?.logs ?? []) as Array<LogRow & Record<string, unknown>>}
            rowKey={(row) => String(row.id)}
            empty={t('adm.aiLogs.empty')}
            columns={[
              { key: 'createdAt', label: t('adm.col.time'), mono: true, render: (row) => formatTimestamp(row.createdAt) },
              { key: 'userEmail', label: t('adm.col.user'), render: (row) => row.userEmail ?? '—' },
              { key: 'providerSlug', label: t('adm.col.provider'), render: (row) => row.providerSlug ?? '—' },
              { key: 'modelKey', label: t('adm.col.model'), mono: true, render: (row) => row.modelKey ?? '—' },
              {
                key: 'status',
                label: t('adm.col.status'),
                render: (row) => (
                  <AdminBadge tone={row.status === 'success' ? 'ok' : 'danger'}>
                    {row.status === 'success' ? t('adm.status.success') : t('adm.status.error')}
                  </AdminBadge>
                ),
              },
              { key: 'totalTokens', label: t('adm.col.tokens'), align: 'right', render: (row) => formatNumber(row.totalTokens) },
              { key: 'latencyMs', label: t('adm.col.latency'), align: 'right', render: (row) => formatDuration(row.latencyMs) },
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
      <p className="adm-note">{t('adm.aiLogs.note')}</p>

      <AdminModal open={Boolean(detail)} title={t('adm.aiLogs.detailTitle')} onClose={() => setDetail(null)}>
        {detail && (
          <dl className="adm-kv">
            <dt>{t('adm.col.time')}</dt><dd>{formatTimestamp(detail.createdAt)}</dd>
            <dt>{t('adm.col.user')}</dt><dd>{detail.userEmail ?? '—'}</dd>
            <dt>{t('adm.col.provider')}</dt><dd>{detail.providerSlug ?? '—'}</dd>
            <dt>{t('adm.col.model')}</dt><dd>{detail.modelKey ?? '—'}</dd>
            <dt>{t('adm.col.feature')}</dt><dd>{detail.feature}</dd>
            <dt>{t('adm.col.errorCode')}</dt><dd>{detail.errorCode ?? '—'}</dd>
            <dt>{t('adm.aiLogs.promptTokens')}</dt><dd>{formatNumber(detail.promptTokens)}</dd>
            <dt>{t('adm.aiLogs.completionTokens')}</dt><dd>{formatNumber(detail.completionTokens)}</dd>
            <dt>{t('adm.aiLogs.cost')}</dt><dd>{formatMicros(detail.estimatedCostMicros)}</dd>
            <dt>{t('adm.aiLogs.fallbackFrom')}</dt><dd>{detail.fallbackFrom ?? '—'}</dd>
            <dt>{t('adm.aiLogs.requestId')}</dt><dd className="adm-mono">{detail.requestId ?? '—'}</dd>
          </dl>
        )}
      </AdminModal>
    </>
  )
}
