import { useState } from 'react'
import { useI18n, type TranslationKey } from '../../i18n'
import {
  AdminBarChart,
  AdminCard,
  AdminLoading,
  AdminNote,
  AdminPageHead,
  AdminRefresh,
  AdminStat,
  AdminTable,
  formatDuration,
  formatMicros,
  formatNumber,
  useAdminData,
} from './adminUi'

type Group = { key: string; label: string; calls: number; success: number; errors: number; tokens: number; avg_latency_ms: number }

type UsageResponse = {
  range: { label: string; from: number; to: number; bucket: string }
  totals: {
    calls: number
    success: number
    errors: number
    prompt_tokens: number
    completion_tokens: number
    total_tokens: number
    avg_latency_ms: number
    estimated_cost_micros: number
    priced_calls: number
  }
  cost: { currency: string; estimatedMicros: number; pricedCalls: number; unpricedCalls: number; billable: boolean }
  byProvider: Group[]
  byModel: Group[]
  byUser: Group[]
  series: Array<{ label: string; calls: number; success: number; errors: number; tokens: number }>
}

const RANGES: Array<{ value: string; key: TranslationKey }> = [
  { value: '24h', key: 'adm.range.24h' },
  { value: '7d', key: 'adm.range.7d' },
  { value: '30d', key: 'adm.range.30d' },
  { value: '90d', key: 'adm.range.90d' },
]

export function AdminAiUsage() {
  const { t } = useI18n()
  const [range, setRange] = useState('30d')
  const { data, loading, error, reload } = useAdminData<UsageResponse>(`/api/admin/ai/usage?range=${range}`)

  const groupColumns = (labelKey: TranslationKey) => [
    { key: 'label', label: t(labelKey) },
    { key: 'calls', label: t('adm.col.calls'), align: 'right' as const, render: (row: Group) => formatNumber(row.calls) },
    {
      key: 'success',
      label: t('adm.col.successRate'),
      align: 'right' as const,
      render: (row: Group) => (row.calls > 0 ? `${((row.success / row.calls) * 100).toFixed(1)}%` : '—'),
    },
    { key: 'errors', label: t('adm.col.errors'), align: 'right' as const, render: (row: Group) => formatNumber(row.errors) },
    { key: 'tokens', label: t('adm.col.tokens'), align: 'right' as const, render: (row: Group) => formatNumber(row.tokens) },
    { key: 'avg_latency_ms', label: t('adm.col.latency'), align: 'right' as const, render: (row: Group) => formatDuration(row.avg_latency_ms) },
  ]

  return (
    <>
      <AdminPageHead
        title={t('adm.nav.usage')}
        hint={t('adm.usage.hint')}
        actions={<AdminRefresh onClick={() => void reload()} busy={loading} />}
      />

      <div className="adm-toolbar">
        <select className="adm-select" value={range} aria-label={t('adm.filter.range')} onChange={(event) => setRange(event.target.value)}>
          {RANGES.map((option) => (
            <option key={option.value} value={option.value}>{t(option.key)}</option>
          ))}
        </select>
      </div>

      {error ? (
        <AdminNote tone="danger">{error}</AdminNote>
      ) : loading && !data ? (
        <AdminLoading />
      ) : data ? (
        <>
          <div className="adm-grid">
            <AdminStat label={t('adm.col.calls')} value={formatNumber(data.totals.calls)} hint={t('adm.col.errors') + `: ${formatNumber(data.totals.errors)}`} />
            <AdminStat label={t('adm.aiLogs.promptTokens')} value={formatNumber(data.totals.prompt_tokens)} />
            <AdminStat label={t('adm.aiLogs.completionTokens')} value={formatNumber(data.totals.completion_tokens)} />
            <AdminStat label={t('adm.col.tokens')} value={formatNumber(data.totals.total_tokens)} />
            <AdminStat label={t('adm.ai.avgLatency')} value={formatDuration(data.totals.avg_latency_ms)} />
            <AdminStat
              label={t('adm.aiLogs.cost')}
              value={formatMicros(data.totals.estimated_cost_micros)}
              hint={t('adm.usage.pricedCalls', { priced: formatNumber(data.cost.pricedCalls), unpriced: formatNumber(data.cost.unpricedCalls) })}
            />
          </div>

          <AdminCard title={t('adm.usage.chartTitle')} subtitle={t('adm.usage.chartHint')}>
            <AdminBarChart points={data.series.map((point) => ({ label: point.label, value: point.success, danger: point.errors }))} />
          </AdminCard>

          <AdminCard title={t('adm.usage.byProvider')}>
            <AdminTable<Group & Record<string, unknown>>
              rows={data.byProvider as Array<Group & Record<string, unknown>>}
              rowKey={(row) => row.key}
              columns={groupColumns('adm.col.provider')}
            />
          </AdminCard>

          <AdminCard title={t('adm.usage.byModel')}>
            <AdminTable<Group & Record<string, unknown>>
              rows={data.byModel as Array<Group & Record<string, unknown>>}
              rowKey={(row) => row.key}
              columns={groupColumns('adm.col.model')}
            />
          </AdminCard>

          <AdminCard title={t('adm.usage.byUser')}>
            <AdminTable<Group & Record<string, unknown>>
              rows={data.byUser as Array<Group & Record<string, unknown>>}
              rowKey={(row) => row.key}
              columns={groupColumns('adm.col.user')}
            />
          </AdminCard>

          <p className="adm-note">{t('adm.usage.costNote')}</p>
        </>
      ) : null}
    </>
  )
}
