import { useState } from 'react'
import { FlaskConical, Pencil, Plus, Trash2 } from 'lucide-react'
import { authErrorKey } from '../../auth/messages'
import { useI18n } from '../../i18n'
import { api } from '../../lib/api'
import {
  AdminBadge,
  AdminCard,
  AdminField,
  AdminLoading,
  AdminModal,
  AdminNote,
  AdminPageHead,
  AdminRefresh,
  AdminTable,
  AdminToggle,
  formatDuration,
  formatMicros,
  formatNumber,
  useAdminData,
} from './adminUi'

type Provider = {
  id: string
  name: string
  kind: string
  baseUrl: string
  defaultModel: string | null
  enabled: boolean
  health: string
  healthMessage: string | null
  priority: number
  activeKeys: number
  enabledModels: number
  calls: number
  tokens: number
  avgLatencyMs: number | null
}

type Model = {
  id: string
  providerId: string
  modelKey: string
  displayName: string
  enabled: boolean
  isDefault: boolean
  inputCostMicros: number | null
  outputCostMicros: number | null
  dailyCallLimit: number
}

type ProvidersResponse = {
  kinds: Array<{ kind: string; label: string; baseUrl: string; defaultModel: string }>
  providers: Provider[]
  models: Model[]
  encryptionConfigured: boolean
}

type ProviderDraft = { id: string; name: string; kind: string; baseUrl: string; defaultModel: string; priority: string }
type ModelDraft = {
  id: string
  providerId: string
  modelKey: string
  displayName: string
  inputCostMicros: string
  outputCostMicros: string
  dailyCallLimit: string
}

const EMPTY_PROVIDER: ProviderDraft = { id: '', name: '', kind: 'openai', baseUrl: '', defaultModel: '', priority: '100' }
const EMPTY_MODEL: ModelDraft = {
  id: '',
  providerId: '',
  modelKey: '',
  displayName: '',
  inputCostMicros: '',
  outputCostMicros: '',
  dailyCallLimit: '0',
}

export function AdminAiProviders() {
  const { t } = useI18n()
  const { data, loading, error, reload } = useAdminData<ProvidersResponse>('/api/admin/ai/providers')
  const [providerDraft, setProviderDraft] = useState<ProviderDraft | null>(null)
  const [modelDraft, setModelDraft] = useState<ModelDraft | null>(null)
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const [failure, setFailure] = useState('')

  const run = async (label: string, action: () => Promise<string>) => {
    setBusy(label)
    setFailure('')
    setNotice('')
    try {
      setNotice(await action())
      await reload()
    } catch (problem) {
      setFailure(t(authErrorKey(problem)))
    } finally {
      setBusy('')
    }
  }

  const openProvider = (provider?: Provider) =>
    setProviderDraft(
      provider
        ? {
            id: provider.id,
            name: provider.name,
            kind: provider.kind,
            baseUrl: provider.baseUrl,
            defaultModel: provider.defaultModel ?? '',
            priority: String(provider.priority),
          }
        : EMPTY_PROVIDER,
    )

  const openModel = (providerId: string, model?: Model) =>
    setModelDraft(
      model
        ? {
            id: model.id,
            providerId: model.providerId,
            modelKey: model.modelKey,
            displayName: model.displayName,
            inputCostMicros: model.inputCostMicros === null ? '' : String(model.inputCostMicros),
            outputCostMicros: model.outputCostMicros === null ? '' : String(model.outputCostMicros),
            dailyCallLimit: String(model.dailyCallLimit),
          }
        : { ...EMPTY_MODEL, providerId },
    )

  const saveProvider = () =>
    run('provider', async () => {
      if (!providerDraft) return ''
      const payload = {
        name: providerDraft.name.trim(),
        kind: providerDraft.kind,
        baseUrl: providerDraft.baseUrl.trim(),
        defaultModel: providerDraft.defaultModel.trim(),
        priority: Number(providerDraft.priority) || 100,
      }
      if (providerDraft.id) {
        await api.patch(`/api/admin/ai/providers/${providerDraft.id}`, payload, 'admin')
        setProviderDraft(null)
        return t('adm.providers.saved')
      }
      await api.post('/api/admin/ai/providers', payload, 'admin')
      setProviderDraft(null)
      return t('adm.providers.created')
    })

  const saveModel = () =>
    run('model', async () => {
      if (!modelDraft) return ''
      const payload = {
        providerId: modelDraft.providerId,
        modelKey: modelDraft.modelKey.trim(),
        displayName: modelDraft.displayName.trim() || modelDraft.modelKey.trim(),
        inputCostMicros: modelDraft.inputCostMicros ? Number(modelDraft.inputCostMicros) : null,
        outputCostMicros: modelDraft.outputCostMicros ? Number(modelDraft.outputCostMicros) : null,
        dailyCallLimit: Number(modelDraft.dailyCallLimit) || 0,
      }
      if (modelDraft.id) {
        await api.patch(`/api/admin/ai/models/${modelDraft.id}`, payload, 'admin')
        setModelDraft(null)
        return t('adm.models.saved')
      }
      await api.post('/api/admin/ai/models', payload, 'admin')
      setModelDraft(null)
      return t('adm.models.created')
    })

  if (error) return <AdminNote tone="danger">{error}</AdminNote>
  if (loading && !data) return <AdminLoading />
  if (!data) return <AdminLoading />

  return (
    <>
      <AdminPageHead
        title={t('adm.nav.providers')}
        hint={t('adm.providers.hint')}
        actions={
          <>
            <AdminRefresh onClick={() => void reload()} busy={loading} />
            <button type="button" className="adm-btn is-primary" onClick={() => openProvider()}>
              <Plus size={13} />{t('adm.providers.add')}
            </button>
          </>
        }
      />
      {failure && <AdminNote tone="danger">{failure}</AdminNote>}
      {notice && <AdminNote tone="ok">{notice}</AdminNote>}
      {!data.encryptionConfigured && <AdminNote tone="warn">{t('adm.ai.encryptionMissing')}</AdminNote>}

      <AdminCard title={t('adm.ai.providersTitle')} subtitle={t('adm.providers.subtitle')}>
        <AdminTable<Provider & Record<string, unknown>>
          rows={data.providers as Array<Provider & Record<string, unknown>>}
          rowKey={(row) => row.id}
          empty={t('adm.ai.noProviders')}
          columns={[
            {
              key: 'name',
              label: t('adm.col.provider'),
              render: (row) => (
                <div>
                  <strong>{row.name}</strong>
                  <div className="adm-note">{row.baseUrl}</div>
                </div>
              ),
            },
            { key: 'kind', label: t('adm.col.kind'), render: (row) => <AdminBadge>{row.kind}</AdminBadge> },
            {
              key: 'enabled',
              label: t('adm.col.status'),
              render: (row) => (
                <AdminToggle
                  checked={row.enabled}
                  disabled={busy === `toggle-${row.id}`}
                  label={t('adm.providers.toggle', { name: row.name })}
                  onChange={() => void run(`toggle-${row.id}`, async () => {
                    await api.post(`/api/admin/ai/providers/${row.id}/toggle`, {}, 'admin')
                    return row.enabled ? t('adm.providers.disabled', { name: row.name }) : t('adm.providers.enabled', { name: row.name })
                  })}
                />
              ),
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
            { key: 'activeKeys', label: t('adm.col.keys'), align: 'right' },
            { key: 'enabledModels', label: t('adm.col.models'), align: 'right' },
            { key: 'calls', label: t('adm.col.calls'), align: 'right', render: (row) => formatNumber(row.calls) },
            { key: 'tokens', label: t('adm.col.tokens'), align: 'right', render: (row) => formatNumber(row.tokens) },
            { key: 'avgLatencyMs', label: t('adm.col.latency'), align: 'right', render: (row) => formatDuration(row.avgLatencyMs) },
            {
              key: 'actions',
              label: t('adm.col.actions'),
              render: (row) => (
                <div className="adm-rowactions">
                  <button
                    type="button"
                    className="adm-btn is-ghost is-sm"
                    disabled={busy === `test-${row.id}`}
                    onClick={() => void run(`test-${row.id}`, async () => {
                      const result = await api.post<{ ok: boolean; latencyMs: number; message: string }>(
                        `/api/admin/ai/providers/${row.id}/test`, {}, 'admin',
                      )
                      return result.ok
                        ? t('adm.providers.testOk', { ms: result.latencyMs })
                        : t('adm.providers.testFailed', { message: result.message })
                    })}
                  >
                    <FlaskConical size={13} />{t('adm.providers.test')}
                  </button>
                  <button type="button" className="adm-btn is-ghost is-sm" onClick={() => openProvider(row)}>
                    <Pencil size={13} />{t('adm.edit')}
                  </button>
                  <button
                    type="button"
                    className="adm-btn is-ghost is-sm"
                    disabled={row.enabled || busy === `delete-${row.id}`}
                    onClick={() => void run(`delete-${row.id}`, async () => {
                      await api.delete(`/api/admin/ai/providers/${row.id}`, 'admin')
                      return t('adm.providers.deleted', { name: row.name })
                    })}
                  >
                    <Trash2 size={13} />{t('adm.action.delete')}
                  </button>
                </div>
              ),
            },
          ]}
        />
      </AdminCard>

      <AdminCard title={t('adm.models.title')} subtitle={t('adm.models.subtitle')}>
        <AdminTable<Model & Record<string, unknown>>
          rows={data.models as Array<Model & Record<string, unknown>>}
          rowKey={(row) => row.id}
          empty={t('adm.models.empty')}
          columns={[
            {
              key: 'displayName',
              label: t('adm.col.model'),
              render: (row) => (
                <div>
                  <strong>{row.displayName}</strong>
                  <div className="adm-note">{row.modelKey}</div>
                </div>
              ),
            },
            {
              key: 'providerId',
              label: t('adm.col.provider'),
              render: (row) => data.providers.find((provider) => provider.id === row.providerId)?.name ?? row.providerId,
            },
            {
              key: 'isDefault',
              label: t('adm.col.default'),
              render: (row) => (row.isDefault ? <AdminBadge tone="accent">{t('adm.models.default')}</AdminBadge> : <span className="adm-note">—</span>),
            },
            {
              key: 'enabled',
              label: t('adm.col.status'),
              render: (row) => (
                <AdminToggle
                  checked={row.enabled}
                  disabled={busy === `mtoggle-${row.id}`}
                  label={t('adm.models.toggle', { name: row.displayName })}
                  onChange={() => void run(`mtoggle-${row.id}`, async () => {
                    await api.post(`/api/admin/ai/models/${row.id}/toggle`, {}, 'admin')
                    return t('adm.models.updated')
                  })}
                />
              ),
            },
            { key: 'inputCostMicros', label: t('adm.col.priceIn'), align: 'right', render: (row) => formatMicros(row.inputCostMicros) },
            { key: 'outputCostMicros', label: t('adm.col.priceOut'), align: 'right', render: (row) => formatMicros(row.outputCostMicros) },
            { key: 'dailyCallLimit', label: t('adm.col.dailyLimit'), align: 'right', render: (row) => formatNumber(row.dailyCallLimit) },
            {
              key: 'actions',
              label: t('adm.col.actions'),
              render: (row) => (
                <div className="adm-rowactions">
                  <button
                    type="button"
                    className="adm-btn is-ghost is-sm"
                    disabled={row.isDefault || busy === `mdefault-${row.id}`}
                    onClick={() => void run(`mdefault-${row.id}`, async () => {
                      await api.post(`/api/admin/ai/models/${row.id}/default`, {}, 'admin')
                      return t('adm.models.defaultSet', { name: row.displayName })
                    })}
                  >
                    {t('adm.models.setDefault')}
                  </button>
                  <button type="button" className="adm-btn is-ghost is-sm" onClick={() => openModel(row.providerId, row)}>
                    <Pencil size={13} />{t('adm.edit')}
                  </button>
                  <button
                    type="button"
                    className="adm-btn is-ghost is-sm"
                    disabled={busy === `mdelete-${row.id}`}
                    onClick={() => void run(`mdelete-${row.id}`, async () => {
                      await api.delete(`/api/admin/ai/models/${row.id}`, 'admin')
                      return t('adm.models.deleted')
                    })}
                  >
                    <Trash2 size={13} />{t('adm.action.delete')}
                  </button>
                </div>
              ),
            },
          ]}
        />
        <div className="adm-toolbar">
          {!data.providers.length && <span className="adm-note">{t('adm.models.needsProvider')}</span>}
          <button
            type="button"
            className="adm-btn is-primary"
            disabled={!data.providers.length}
            onClick={() => openModel(data.providers[0]?.id ?? '')}
          >
            <Plus size={13} />{t('adm.models.add')}
          </button>
        </div>
      </AdminCard>

      <AdminModal
        open={Boolean(providerDraft)}
        title={providerDraft?.id ? t('adm.providers.editTitle') : t('adm.providers.addTitle')}
        onClose={() => setProviderDraft(null)}
        footer={
          <>
            <button type="button" className="adm-btn" onClick={() => setProviderDraft(null)}>{t('adm.cancel')}</button>
            <button
              type="button"
              className="adm-btn is-primary"
              disabled={busy === 'provider' || !providerDraft?.name.trim() || !providerDraft?.baseUrl.trim()}
              onClick={() => void saveProvider()}
            >
              {t('adm.save')}
            </button>
          </>
        }
      >
        {providerDraft && (
          <>
            <AdminField label={t('adm.providers.name')}>
              <input
                className="adm-input"
                value={providerDraft.name}
                onChange={(event) => setProviderDraft({ ...providerDraft, name: event.target.value })}
              />
            </AdminField>
            <AdminField label={t('adm.providers.kind')} hint={t('adm.providers.kindHint')}>
              <select
                className="adm-select"
                value={providerDraft.kind}
                disabled={Boolean(providerDraft.id)}
                onChange={(event) => {
                  const kind = data.kinds.find((item) => item.kind === event.target.value)
                  setProviderDraft({
                    ...providerDraft,
                    kind: event.target.value,
                    baseUrl: providerDraft.baseUrl || kind?.baseUrl || '',
                    defaultModel: providerDraft.defaultModel || kind?.defaultModel || '',
                  })
                }}
              >
                {data.kinds.map((item) => (
                  <option key={item.kind} value={item.kind}>{item.label}</option>
                ))}
              </select>
            </AdminField>
            <AdminField label={t('adm.providers.baseUrl')} hint={t('adm.providers.baseUrlHint')}>
              <input
                className="adm-input"
                value={providerDraft.baseUrl}
                onChange={(event) => setProviderDraft({ ...providerDraft, baseUrl: event.target.value })}
              />
            </AdminField>
            <AdminField label={t('adm.providers.defaultModel')}>
              <input
                className="adm-input"
                value={providerDraft.defaultModel}
                onChange={(event) => setProviderDraft({ ...providerDraft, defaultModel: event.target.value })}
              />
            </AdminField>
            <AdminField label={t('adm.providers.priority')} hint={t('adm.providers.priorityHint')}>
              <input
                className="adm-input"
                type="number"
                value={providerDraft.priority}
                onChange={(event) => setProviderDraft({ ...providerDraft, priority: event.target.value })}
              />
            </AdminField>
          </>
        )}
      </AdminModal>

      <AdminModal
        open={Boolean(modelDraft)}
        title={modelDraft?.id ? t('adm.models.editTitle') : t('adm.models.addTitle')}
        onClose={() => setModelDraft(null)}
        footer={
          <>
            <button type="button" className="adm-btn" onClick={() => setModelDraft(null)}>{t('adm.cancel')}</button>
            <button
              type="button"
              className="adm-btn is-primary"
              disabled={busy === 'model' || !modelDraft?.modelKey.trim()}
              onClick={() => void saveModel()}
            >
              {t('adm.save')}
            </button>
          </>
        }
      >
        {modelDraft && (
          <>
            <AdminField label={t('adm.col.provider')}>
              <select
                className="adm-select"
                value={modelDraft.providerId}
                disabled={Boolean(modelDraft.id)}
                onChange={(event) => setModelDraft({ ...modelDraft, providerId: event.target.value })}
              >
                {data.providers.map((provider) => (
                  <option key={provider.id} value={provider.id}>{provider.name}</option>
                ))}
              </select>
            </AdminField>
            <AdminField label={t('adm.models.key')} hint={t('adm.models.keyHint')}>
              <input
                className="adm-input"
                value={modelDraft.modelKey}
                onChange={(event) => setModelDraft({ ...modelDraft, modelKey: event.target.value })}
              />
            </AdminField>
            <AdminField label={t('adm.models.name')}>
              <input
                className="adm-input"
                value={modelDraft.displayName}
                onChange={(event) => setModelDraft({ ...modelDraft, displayName: event.target.value })}
              />
            </AdminField>
            <div className="adm-formgrid">
              <AdminField label={t('adm.models.priceIn')} hint={t('adm.models.priceHint')}>
                <input
                  className="adm-input"
                  type="number"
                  value={modelDraft.inputCostMicros}
                  onChange={(event) => setModelDraft({ ...modelDraft, inputCostMicros: event.target.value })}
                />
              </AdminField>
              <AdminField label={t('adm.models.priceOut')} hint={t('adm.models.priceHint')}>
                <input
                  className="adm-input"
                  type="number"
                  value={modelDraft.outputCostMicros}
                  onChange={(event) => setModelDraft({ ...modelDraft, outputCostMicros: event.target.value })}
                />
              </AdminField>
              <AdminField label={t('adm.models.dailyLimit')} hint={t('adm.models.limitHint')}>
                <input
                  className="adm-input"
                  type="number"
                  value={modelDraft.dailyCallLimit}
                  onChange={(event) => setModelDraft({ ...modelDraft, dailyCallLimit: event.target.value })}
                />
              </AdminField>
            </div>
          </>
        )}
      </AdminModal>
    </>
  )
}
