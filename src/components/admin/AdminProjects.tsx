import { useState } from 'react'
import { Lock, Trash2, Unlock } from 'lucide-react'
import { authErrorKey } from '../../auth/messages'
import { useI18n } from '../../i18n'
import { api, formatTimestamp } from '../../lib/api'
import {
  AdminBadge,
  AdminField,
  AdminLoading,
  AdminModal,
  AdminNote,
  AdminPageHead,
  AdminRefresh,
  AdminTable,
  formatBytes,
  useAdminData,
} from './adminUi'

type ProjectRow = {
  id: string
  name: string
  dbms: string
  description: string | null
  tableCount: number
  dataBytes: number
  ownerEmail: string
  updatedAt: number
  locked: boolean
  lockReason: string | null
}

const DBMS_OPTIONS = ['', 'mysql', 'mariadb', 'postgresql', 'sqlserver', 'sqlite', 'oracle']

export function AdminProjects() {
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  const [dbms, setDbms] = useState('')
  const [state, setState] = useState('')
  const [lockTarget, setLockTarget] = useState<ProjectRow | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<ProjectRow | null>(null)
  const [reason, setReason] = useState('')
  const [confirmName, setConfirmName] = useState('')
  const [busy, setBusy] = useState('')
  const [failure, setFailure] = useState('')

  const params = new URLSearchParams()
  if (query) params.set('query', query)
  if (dbms) params.set('dbms', dbms)
  if (state) params.set('state', state)
  const list = useAdminData<{ projects: ProjectRow[]; total: number }>(`/api/admin/projects?${params.toString()}`)

  const run = async (label: string, action: () => Promise<void>) => {
    setBusy(label)
    setFailure('')
    try {
      await action()
      await list.reload()
    } catch (problem) {
      setFailure(t(authErrorKey(problem)))
    } finally {
      setBusy('')
    }
  }

  const submitLock = () =>
    run('lock', async () => {
      if (!lockTarget) return
      const locked = !lockTarget.locked
      await api.patch(`/api/admin/projects/${lockTarget.id}`, { locked, reason: reason.trim() || undefined }, 'admin')
      setLockTarget(null)
      setReason('')
    })

  const submitDelete = () =>
    run('delete', async () => {
      if (!deleteTarget) return
      await api.delete(`/api/admin/projects/${deleteTarget.id}?confirm=${encodeURIComponent(confirmName.trim())}`, 'admin')
      setDeleteTarget(null)
      setConfirmName('')
    })

  return (
    <>
      <AdminPageHead
        title={t('adm.nav.projects')}
        hint={t('adm.projects.hint')}
        actions={<AdminRefresh onClick={() => void list.reload()} busy={list.loading} />}
      />
      {failure && <AdminNote tone="danger">{failure}</AdminNote>}

      <div className="adm-toolbar">
        <input className="adm-input" value={query} placeholder={t('adm.projects.search')} onChange={(event) => setQuery(event.target.value)} />
        <select className="adm-select" value={dbms} aria-label={t('adm.col.dbms')} onChange={(event) => setDbms(event.target.value)}>
          {DBMS_OPTIONS.map((option) => (
            <option key={option} value={option}>{option || t('adm.projects.allDbms')}</option>
          ))}
        </select>
        <select className="adm-select" value={state} aria-label={t('adm.col.status')} onChange={(event) => setState(event.target.value)}>
          <option value="">{t('adm.projects.allStates')}</option>
          <option value="open">{t('adm.projects.isOpen')}</option>
          <option value="locked">{t('adm.projects.locked')}</option>
        </select>
        <span className="adm-note">{t('adm.projects.total', { count: list.data?.total ?? 0 })}</span>
      </div>

      {list.error ? (
        <AdminNote tone="danger">{list.error}</AdminNote>
      ) : list.loading && !list.data ? (
        <AdminLoading />
      ) : (
        <AdminTable<ProjectRow & Record<string, unknown>>
          rows={(list.data?.projects ?? []) as Array<ProjectRow & Record<string, unknown>>}
          rowKey={(row) => row.id}
          columns={[
            {
              key: 'name',
              label: t('adm.col.name'),
              render: (row) => (
                <div>
                  <strong>{row.name}</strong>
                  <div className="adm-note">{row.description ?? row.id}</div>
                </div>
              ),
            },
            { key: 'ownerEmail', label: t('adm.col.owner') },
            { key: 'dbms', label: t('adm.col.dbms'), render: (row) => <AdminBadge>{row.dbms}</AdminBadge> },
            { key: 'tableCount', label: t('adm.col.tables'), align: 'right' },
            { key: 'dataBytes', label: t('adm.col.size'), mono: true, align: 'right', render: (row) => formatBytes(row.dataBytes) },
            { key: 'updatedAt', label: t('adm.col.updated'), mono: true, render: (row) => formatTimestamp(row.updatedAt) },
            {
              key: 'locked',
              label: t('adm.col.status'),
              render: (row) =>
                row.locked ? <AdminBadge tone="warn">{t('adm.projects.locked')}</AdminBadge> : <AdminBadge tone="ok">{t('adm.projects.isOpen')}</AdminBadge>,
            },
            {
              key: 'actions',
              label: t('adm.col.actions'),
              render: (row) => (
                <div className="adm-rowactions">
                  <button type="button" className="adm-btn is-ghost is-sm" onClick={() => { setLockTarget(row); setReason(row.lockReason ?? '') }}>
                    {row.locked ? <Unlock size={13} /> : <Lock size={13} />}
                    {row.locked ? t('adm.projects.unlock') : t('adm.projects.lock')}
                  </button>
                  <button type="button" className="adm-btn is-ghost is-sm" onClick={() => { setDeleteTarget(row); setConfirmName('') }}>
                    <Trash2 size={13} />{t('adm.action.delete')}
                  </button>
                </div>
              ),
            },
          ]}
        />
      )}
      <p className="adm-note">{t('adm.projects.note')}</p>

      <AdminModal
        open={Boolean(lockTarget)}
        title={lockTarget?.locked ? t('adm.projects.unlockTitle') : t('adm.projects.lockTitle')}
        onClose={() => setLockTarget(null)}
        footer={
          <>
            <button type="button" className="adm-btn" onClick={() => setLockTarget(null)}>{t('adm.cancel')}</button>
            <button
              type="button"
              className="adm-btn is-primary"
              disabled={busy === 'lock' || (!lockTarget?.locked && !reason.trim())}
              onClick={() => void submitLock()}
            >
              {lockTarget?.locked ? t('adm.projects.unlock') : t('adm.projects.lock')}
            </button>
          </>
        }
      >
        <p className="adm-note">{lockTarget?.name}</p>
        {!lockTarget?.locked && (
          <AdminField label={t('adm.projects.lockReason')} hint={t('adm.projects.lockReasonHint')}>
            <input className="adm-input" value={reason} onChange={(event) => setReason(event.target.value)} />
          </AdminField>
        )}
      </AdminModal>

      <AdminModal
        open={Boolean(deleteTarget)}
        title={t('adm.projects.deleteTitle')}
        onClose={() => setDeleteTarget(null)}
        footer={
          <>
            <button type="button" className="adm-btn" onClick={() => setDeleteTarget(null)}>{t('adm.cancel')}</button>
            <button
              type="button"
              className="adm-btn is-danger"
              disabled={busy === 'delete' || confirmName.trim() !== (deleteTarget?.name ?? '')}
              onClick={() => void submitDelete()}
            >
              {t('adm.action.delete')}
            </button>
          </>
        }
      >
        <AdminNote tone="warn">{t('adm.projects.deleteWarning')}</AdminNote>
        <AdminField label={t('adm.projects.deleteConfirm', { name: deleteTarget?.name ?? '' })}>
          <input className="adm-input" value={confirmName} onChange={(event) => setConfirmName(event.target.value)} />
        </AdminField>
      </AdminModal>
    </>
  )
}
