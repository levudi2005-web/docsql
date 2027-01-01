import { useState } from 'react'
import { Power } from 'lucide-react'
import { adminRoutes } from '../../admin/routes'
import { authErrorKey } from '../../auth/messages'
import { useI18n } from '../../i18n'
import { api, formatTimestamp } from '../../lib/api'
import { Link } from '../../lib/router'
import {
  AdminBadge,
  AdminBarChart,
  AdminCard,
  AdminEmpty,
  AdminField,
  AdminLoading,
  AdminModal,
  AdminNote,
  AdminPageHead,
  AdminRefresh,
  AdminStat,
  AdminTable,
  formatDuration,
  formatNumber,
  useAdminData,
} from './adminUi'

type AiOverview = {
  global: {
    enabled: boolean
    disabledReason: string
    updatedAt: number
    updatedBy: string | null
    ready: boolean
    activeProvider: { slug: string; name: string; model: string } | null
  }
  encryptionConfigured: boolean
  providers: Array<{
    id: string
    name: string
    kind: string
    enabled: boolean
    health: string
    healthMessage: string | null
    activeKeys: number
    enabledModels: number
    calls: number
    successCalls: number
    tokens: number
    avgLatencyMs: number | null
  }>
  totals: {
    today: { calls: number; success: number; errors: number; total_tokens: number }
    last24h: { calls: number; success: number; errors: number; avg_latency_ms: number }
  }
  series: Array<{ label: string; calls: number; success: number; errors: number }>
  recentErrors: Array<{ id: number; createdAt: number; userEmail: string | null; providerSlug: string | null; modelKey: string | null; errorCode: string | null; httpStatus: number | null }>
}

export function AdminAi() {
  const { t } = useI18n()
  const { data, loading, error, reload } = useAdminData<AiOverview>('/api/admin/ai')
  const [disableOpen, setDisableOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')

  const setGlobal = async (enabled: boolean, why: string) => {
    setBusy(true)
    setFailure('')
    try {
      await api.post('/api/admin/ai/global', { enabled, reason: why }, 'admin')
      setDisableOpen(false)
      setReason('')
      await reload()
    } catch (problem) {
      setFailure(t(authErrorKey(problem)))
    } finally {
      setBusy(false)
    }
  }

  if (error) return <AdminNote tone="danger">{error}</AdminNote>
  if (loading && !data) return <AdminLoading />
  if (!data) return <AdminLoading />

  const enabled = data.global.enabled
  const calls24h = data.totals.last24h.calls
  const rate = calls24h > 0 ? `${((data.totals.last24h.success / calls24h) * 100).toFixed(1)}%` : t('adm.dashboard.noData')

  return (
    <>
      <AdminPageHead
        title={t('adm.nav.aiOverview')}
        hint={t('adm.ai.hint')}
        actions={<AdminRefresh onClick={() => void reload()} busy={loading} />}
      />
      {failure && <AdminNote tone="danger">{failure}</AdminNote>}

      <AdminCard tone={enabled ? undefined : 'warning'} title={t('adm.ai.globalTitle')} subtitle={t('adm.ai.globalHint')}>
        <div className="adm-toolbar">
          <AdminBadge tone={enabled ? 'ok' : 'muted'}>{t('adm.ai.switch')}: {enabled ? 'ON' : 'OFF'}</AdminBadge>
          {data.global.activeProvider ? (
            <AdminBadge tone="accent">{data.global.activeProvider.name} · {data.global.activeProvider.model}</AdminBadge>
          ) : (
            <AdminBadge tone="warn">{t('adm.ai.notReady')}</AdminBadge>
          )}
          {!data.encryptionConfigured && <AdminBadge tone="danger">{t('adm.ai.encryptionMissing')}</AdminBadge>}
          <button
            type="button"
            className={`adm-btn ${enabled ? 'is-danger' : 'is-primary'}`}
            disabled={busy}
            onClick={() => (enabled ? setDisableOpen(true) : void setGlobal(true, ''))}
          >
            <Power size={13} />
            {enabled ? t('adm.ai.turnOff') : t('adm.ai.turnOn')}
          </button>
        </div>
        <p className="adm-note">
          {enabled
            ? t('adm.ai.onNote')
            : data.global.disabledReason
              ? t('adm.ai.disabledReason', { reason: data.global.disabledReason })
              : t('adm.ai.offNote')}
        </p>
        {data.global.updatedAt > 0 && <p className="adm-note">{t('adm.ai.updatedAt', { time: formatTimestamp(data.global.updatedAt) })}</p>}
      </AdminCard>

      <AdminModal
        open={disableOpen}
        title={t('adm.ai.turnOffTitle')}
        onClose={() => setDisableOpen(false)}
        footer={
          <>
            <button type="button" className="adm-btn" onClick={() => setDisableOpen(false)}>{t('adm.cancel')}</button>
            <button
              type="button"
              className="adm-btn is-danger"
              disabled={busy || !reason.trim()}
              onClick={() => void setGlobal(false, reason.trim())}
            >
              {t('adm.ai.turnOff')}
            </button>
          </>
        }
      >
        <AdminNote tone="warn">{t('adm.ai.turnOffWarning')}</AdminNote>
        <AdminField label={t('adm.ai.reasonLabel')}>
          <input className="adm-input" value={reason} onChange={(event) => setReason(event.target.value)} />
        </AdminField>
      </AdminModal>

      <div className="adm-grid">
        <AdminStat label={t('adm.ai.callsToday')} value={formatNumber(data.totals.today.calls)} hint={t('adm.ai.tokensToday', { count: formatNumber(data.totals.today.total_tokens) })} />
        <AdminStat label={t('adm.ai.calls24h')} value={formatNumber(calls24h)} hint={t('adm.ai.errors24h', { count: formatNumber(data.totals.last24h.errors) })} />
        <AdminStat label={t('adm.dashboard.successRate')} value={rate} />
        <AdminStat label={t('adm.ai.avgLatency')} value={formatDuration(data.totals.last24h.avg_latency_ms)} />
      </div>

      <AdminCard
        title={t('adm.ai.chartTitle')}
        subtitle={t('adm.ai.chartHint')}
        actions={
          <Link to={adminRoutes.aiProviders} className="adm-btn is-ghost">
            {t('adm.ai.manageProviders')}
          </Link>
        }
      >
        {data.series.length ? (
          <AdminBarChart points={data.series.map((point) => ({ label: point.label, value: point.success, danger: point.errors }))} />
        ) : (
          <AdminEmpty hint={t('adm.dashboard.noAiData')} />
        )}
      </AdminCard>

      <AdminCard title={t('adm.ai.providersTitle')} subtitle={t('adm.ai.providersHint')}>
        {data.providers.length ? (
          <AdminTable<AiOverview['providers'][number] & Record<string, unknown>>
            rows={data.providers as Array<AiOverview['providers'][number] & Record<string, unknown>>}
            rowKey={(row) => row.id}
            columns={[
              {
                key: 'name',
                label: t('adm.col.provider'),
                render: (row) => (
                  <div>
                    <strong>{row.name}</strong>
                    <div className="adm-note">{row.kind}</div>
                  </div>
                ),
              },
              {
                key: 'enabled',
                label: t('adm.col.status'),
                render: (row) => <AdminBadge tone={row.enabled ? 'ok' : 'muted'}>{row.enabled ? 'ON' : 'OFF'}</AdminBadge>,
              },
              {
                key: 'health',
                label: t('adm.col.health'),
                render: (row) => (
                  <AdminBadge tone={row.health === 'ok' ? 'ok' : row.health === 'error' ? 'danger' : 'muted'}>{row.health}</AdminBadge>
                ),
              },
              { key: 'activeKeys', label: t('adm.col.keys'), align: 'right' },
              { key: 'enabledModels', label: t('adm.col.models'), align: 'right' },
              { key: 'calls', label: t('adm.col.calls'), align: 'right', render: (row) => formatNumber(row.calls) },
              { key: 'tokens', label: t('adm.col.tokens'), align: 'right', render: (row) => formatNumber(row.tokens) },
              { key: 'avgLatencyMs', label: t('adm.col.latency'), align: 'right', render: (row) => formatDuration(row.avgLatencyMs) },
            ]}
          />
        ) : (
          <AdminEmpty hint={t('adm.ai.noProviders')} />
        )}
      </AdminCard>

      <AdminCard title={t('adm.dashboard.errorsTitle')}>
        <AdminTable<AiOverview['recentErrors'][number] & Record<string, unknown>>
          rows={data.recentErrors as Array<AiOverview['recentErrors'][number] & Record<string, unknown>>}
          rowKey={(row) => String(row.id)}
          columns={[
            { key: 'createdAt', label: t('adm.col.time'), mono: true, render: (row) => formatTimestamp(row.createdAt) },
            { key: 'userEmail', label: t('adm.col.user'), render: (row) => row.userEmail ?? '—' },
            { key: 'providerSlug', label: t('adm.col.provider'), render: (row) => row.providerSlug ?? '—' },
            { key: 'modelKey', label: t('adm.col.model'), mono: true, render: (row) => row.modelKey ?? '—' },
            { key: 'errorCode', label: t('adm.col.errorCode'), mono: true, render: (row) => row.errorCode ?? '—' },
            { key: 'httpStatus', label: t('adm.col.http'), mono: true, render: (row) => row.httpStatus ?? '—' },
          ]}
        />
        <p className="adm-note">{t('adm.ai.note')}</p>
      </AdminCard>
    </>
  )
}
