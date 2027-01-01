import { useState } from 'react'
import { KeyRound, Plus, ShieldCheck, Trash2 } from 'lucide-react'
import { authErrorKey } from '../../auth/messages'
import { useI18n } from '../../i18n'
import { api, formatTimestamp } from '../../lib/api'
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
  useAdminData,
} from './adminUi'

type Credential = {
  id: string
  provider_id: string
  name: string
  key_masked: string
  key_fingerprint: string
  status: 'active' | 'disabled' | 'revoked'
  created_at: number
  created_by: string | null
  expires_at: number | null
  last_used_at: number | null
  use_count: number
  last_verified_at: number | null
  last_verify_message: string | null
  revoked_at: number | null
  revoke_reason: string | null
}

type KeysResponse = { keys: Credential[]; encryptionConfigured: boolean }
type NewKeyDraft = { providerId: string; name: string; key: string; expiresAt: string }

export function AdminAiKeys() {
  const { t } = useI18n()
  const keys = useAdminData<KeysResponse>('/api/admin/ai/keys')
  const providers = useAdminData<{ providers: Array<{ id: string; name: string }> }>('/api/admin/ai/providers')
  const [draft, setDraft] = useState<NewKeyDraft | null>(null)
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const [failure, setFailure] = useState('')

  const run = async (label: string, action: () => Promise<string>) => {
    setBusy(label)
    setFailure('')
    setNotice('')
    try {
      setNotice(await action())
      await keys.reload()
    } catch (problem) {
      setFailure(t(authErrorKey(problem)))
    } finally {
      setBusy('')
    }
  }

  const createKey = () =>
    run('create', async () => {
      if (!draft) return ''
      const expiresAt = draft.expiresAt ? Math.floor(new Date(draft.expiresAt).getTime() / 1000) : undefined
      const created = await api.post<{ key: Credential }>(
        '/api/admin/ai/keys',
        { providerId: draft.providerId, name: draft.name.trim() || 'default', key: draft.key.trim(), expiresAt },
        'admin',
      )
      setDraft(null)
      return t('adm.keys.created', { masked: created.key.key_masked })
    })

  if (keys.error) return <AdminNote tone="danger">{keys.error}</AdminNote>
  if (keys.loading && !keys.data) return <AdminLoading />
  if (!keys.data) return <AdminLoading />

  const providerList = providers.data?.providers ?? []
  const providerName = (id: string) => providerList.find((item) => item.id === id)?.name ?? id
  const action = (label: string, id: string, work: () => Promise<string>) =>
    void run(`${label}-${id}`, work)

  return (
    <>
      <AdminPageHead
        title={t('adm.nav.keys')}
        hint={t('adm.keys.hint')}
        actions={
          <>
            <AdminRefresh onClick={() => void keys.reload()} busy={keys.loading} />
            <button
              type="button"
              className="adm-btn is-primary"
              disabled={!providerList.length}
              onClick={() => setDraft({ providerId: providerList[0]?.id ?? '', name: 'default', key: '', expiresAt: '' })}
            >
              <Plus size={13} />{t('adm.keys.add')}
            </button>
          </>
        }
      />
      {failure && <AdminNote tone="danger">{failure}</AdminNote>}
      {notice && <AdminNote tone="ok">{notice}</AdminNote>}
      {!keys.data.encryptionConfigured && <AdminNote tone="warn">{t('adm.ai.encryptionMissing')}</AdminNote>}
      {!providerList.length && <AdminNote tone="warn">{t('adm.keys.needsProvider')}</AdminNote>}

      <AdminCard title={t('adm.keys.title')} subtitle={t('adm.keys.subtitle')}>
        <AdminTable<Credential & Record<string, unknown>>
          rows={keys.data.keys as Array<Credential & Record<string, unknown>>}
          rowKey={(row) => row.id}
          empty={t('adm.keys.empty')}
          columns={[
            {
              key: 'name',
              label: t('adm.col.key'),
              render: (row) => (
                <div>
                  <strong>{row.key_masked}</strong>
                  <div className="adm-note">{row.name} · {row.key_fingerprint}</div>
                </div>
              ),
            },
            { key: 'provider_id', label: t('adm.col.provider'), render: (row) => providerName(row.provider_id) },
            {
              key: 'status',
              label: t('adm.col.status'),
              render: (row) => (
                <AdminBadge tone={row.status === 'active' ? 'ok' : row.status === 'revoked' ? 'danger' : 'warn'}>{row.status}</AdminBadge>
              ),
            },
            { key: 'created_at', label: t('adm.col.created'), mono: true, render: (row) => formatTimestamp(row.created_at) },
            {
              key: 'expires_at',
              label: t('adm.col.expires'),
              mono: true,
              render: (row) => (row.expires_at ? formatTimestamp(row.expires_at) : '—'),
            },
            { key: 'use_count', label: t('adm.col.uses'), align: 'right' },
            { key: 'last_used_at', label: t('adm.col.lastUsed'), mono: true, render: (row) => formatTimestamp(row.last_used_at) },
            {
              key: 'actions',
              label: t('adm.col.actions'),
              render: (row) => (
                <div className="adm-rowactions">
                  {row.status !== 'revoked' && (
                    <>
                      <AdminToggle
                        checked={row.status === 'active'}
                        disabled={busy === `toggle-${row.id}`}
                        label={t('adm.keys.toggle', { name: row.name })}
                        onChange={() => action('toggle', row.id, async () => {
                          await api.post(`/api/admin/ai/keys/${row.id}/toggle`, {}, 'admin')
                          return t('adm.keys.updated')
                        })}
                      />
                      <button
                        type="button"
                        className="adm-btn is-ghost is-sm"
                        disabled={busy === `verify-${row.id}`}
                        onClick={() => action('verify', row.id, async () => {
                          const result = await api.post<{ ok: boolean; latencyMs: number; message: string }>(
                            `/api/admin/ai/keys/${row.id}/verify`, {}, 'admin',
                          )
                          return result.ok ? t('adm.keys.verifyOk', { ms: result.latencyMs }) : t('adm.keys.verifyFailed', { message: result.message })
                        })}
                      >
                        <ShieldCheck size={13} />{t('adm.keys.verify')}
                      </button>
                      <button
                        type="button"
                        className="adm-btn is-ghost is-sm"
                        disabled={busy === `revoke-${row.id}`}
                        onClick={() => action('revoke', row.id, async () => {
                          await api.post(`/api/admin/ai/keys/${row.id}/revoke`, { reason: 'revoked_by_admin' }, 'admin')
                          return t('adm.keys.revoked')
                        })}
                      >
                        <KeyRound size={13} />{t('adm.keys.revoke')}
                      </button>
                    </>
                  )}
                  {row.status !== 'active' && (
                    <button
                      type="button"
                      className="adm-btn is-ghost is-sm"
                      disabled={busy === `delete-${row.id}`}
                      onClick={() => action('delete', row.id, async () => {
                        await api.delete(`/api/admin/ai/keys/${row.id}`, 'admin')
                        return t('adm.keys.deleted')
                      })}
                    >
                      <Trash2 size={13} />{t('adm.action.delete')}
                    </button>
                  )}
                </div>
              ),
            },
          ]}
        />
        <p className="adm-note">{t('adm.keys.note')}</p>
      </AdminCard>

      <AdminModal
        open={Boolean(draft)}
        title={t('adm.keys.addTitle')}
        onClose={() => setDraft(null)}
        footer={
          <>
            <button type="button" className="adm-btn" onClick={() => setDraft(null)}>{t('adm.cancel')}</button>
            <button
              type="button"
              className="adm-btn is-primary"
              disabled={busy === 'create' || !draft?.key.trim() || !draft?.providerId}
              onClick={() => void createKey()}
            >
              {t('adm.save')}
            </button>
          </>
        }
      >
        {draft && (
          <>
            <AdminNote tone="warn">{t('adm.keys.secretWarning')}</AdminNote>
            <AdminField label={t('adm.col.provider')}>
              <select
                className="adm-select"
                value={draft.providerId}
                onChange={(event) => setDraft({ ...draft, providerId: event.target.value })}
              >
                {providerList.map((provider) => (
                  <option key={provider.id} value={provider.id}>{provider.name}</option>
                ))}
              </select>
            </AdminField>
            <AdminField label={t('adm.keys.name')}>
              <input className="adm-input" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
            </AdminField>
            <AdminField label={t('adm.keys.value')} hint={t('adm.keys.valueHint')}>
              <input
                className="adm-input"
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={draft.key}
                placeholder="sk-..."
                onChange={(event) => setDraft({ ...draft, key: event.target.value })}
              />
            </AdminField>
            <AdminField label={t('adm.keys.expires')} hint={t('adm.keys.expiresHint')}>
              <input
                className="adm-input"
                type="date"
                value={draft.expiresAt}
                onChange={(event) => setDraft({ ...draft, expiresAt: event.target.value })}
              />
            </AdminField>
          </>
        )}
      </AdminModal>
    </>
  )
}
