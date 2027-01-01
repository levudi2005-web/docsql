import { useState } from 'react'
import { ShieldAlert, UserCog } from 'lucide-react'
import { useAdminAuth } from '../../auth/AdminAuth'
import { authErrorKey } from '../../auth/messages'
import { useI18n } from '../../i18n'
import { api, formatTimestamp } from '../../lib/api'
import {
  AdminBadge,
  AdminCard,
  AdminLoading,
  AdminModal,
  AdminNote,
  AdminPageHead,
  AdminRefresh,
  AdminTable,
  formatNumber,
  useAdminData,
} from './adminUi'

type UserRow = {
  id: string
  email: string
  displayName: string
  status: string
  roles: string[]
  projectCount: number
  lastLoginAt: number | null
}

type UserDetail = {
  user: UserRow & { updatedAt: number }
  sessions: { userSessions: number; adminSessions: number }
  projects: Array<{ id: string; name: string; dbms: string; tableCount: number; updatedAt: number; locked: boolean }>
  aiUsage: { calls: number; tokens: number; windowDays: number }
  activity: Array<{ id: number; created_at: number; action: string; level?: string; category?: string }>
  canManage: boolean
}

const ROLES = ['USER', 'ADMIN', 'SUPER_ADMIN']

export function AdminUsers() {
  const { t } = useI18n()
  const { admin } = useAdminAuth()
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState('')
  const [failure, setFailure] = useState('')
  const [busy, setBusy] = useState('')

  const list = useAdminData<{ users: UserRow[]; total: number }>(`/api/admin/users?query=${encodeURIComponent(query)}`)
  const detail = useAdminData<UserDetail>(selected ? `/api/admin/users/${selected}` : null)

  const canManage = admin?.permissions.includes('users.manage') ?? false
  const canAssignRoles = admin?.permissions.includes('roles.assign') ?? false

  const run = async (label: string, action: () => Promise<void>) => {
    setBusy(label)
    setFailure('')
    try {
      await action()
    } catch (problem) {
      setFailure(t(authErrorKey(problem)))
    } finally {
      setBusy('')
    }
  }

  const toggleStatus = (user: UserRow) =>
    run('status', async () => {
      await api.patch(`/api/admin/users/${user.id}`, { status: user.status === 'active' ? 'suspended' : 'active' }, 'admin')
      await list.reload()
      if (selected === user.id) await detail.reload()
    })

  const setRole = (user: UserRow, role: string) =>
    run('role', async () => {
      await api.put(`/api/admin/users/${user.id}/roles`, { roles: [role] }, 'admin')
      await list.reload()
      if (selected === user.id) await detail.reload()
    })

  return (
    <>
      <AdminPageHead
        title={t('adm.nav.users')}
        hint={t('adm.users.hint')}
        actions={<AdminRefresh onClick={() => void list.reload()} busy={list.loading} />}
      />
      {failure && <AdminNote tone="danger">{failure}</AdminNote>}

      <div className="adm-toolbar">
        <input
          className="adm-input"
          value={query}
          placeholder={t('adm.users.search')}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void list.reload()
          }}
        />
        <button type="button" className="adm-btn" onClick={() => void list.reload()}>{t('adm.search')}</button>
      </div>

      {list.error ? (
        <AdminNote tone="danger">{list.error}</AdminNote>
      ) : list.loading && !list.data ? (
        <AdminLoading />
      ) : (
        <AdminTable<UserRow & Record<string, unknown>>
          rows={(list.data?.users ?? []) as Array<UserRow & Record<string, unknown>>}
          rowKey={(row) => row.id}
          columns={[
            {
              key: 'email',
              label: t('adm.col.email'),
              render: (row) => (
                <div>
                  <strong>{row.email}</strong>
                  <div className="adm-note">{row.displayName} · {formatTimestamp(row.lastLoginAt)}</div>
                </div>
              ),
            },
            {
              key: 'roles',
              label: t('adm.col.role'),
              render: (row) =>
                canAssignRoles && row.roles.length ? (
                  <select
                    className="adm-select"
                    value={row.roles[row.roles.length - 1]}
                    aria-label={t('adm.col.role')}
                    disabled={busy === 'role'}
                    onChange={(event) => void setRole(row, event.target.value)}
                  >
                    {ROLES.map((role) => (
                      <option key={role} value={role}>{role}</option>
                    ))}
                  </select>
                ) : (
                  row.roles.map((role) => <AdminBadge key={role}>{role}</AdminBadge>)
                ),
            },
            {
              key: 'status',
              label: t('adm.col.status'),
              render: (row) => <AdminBadge tone={row.status === 'active' ? 'ok' : 'danger'}>{row.status}</AdminBadge>,
            },
            { key: 'projectCount', label: t('adm.col.projects'), align: 'right' },
            {
              key: 'actions',
              label: t('adm.col.actions'),
              render: (row) => (
                <div className="adm-rowactions">
                  <button type="button" className="adm-btn is-ghost is-sm" onClick={() => setSelected(row.id)}>
                    <UserCog size={13} />{t('adm.users.detail')}
                  </button>
                  {canManage && (
                    <button type="button" className="adm-btn is-ghost is-sm" disabled={busy === 'status'} onClick={() => void toggleStatus(row)}>
                      {row.status === 'active' ? t('adm.action.suspend') : t('adm.action.reactivate')}
                    </button>
                  )}
                </div>
              ),
            },
          ]}
        />
      )}
      <p className="adm-note">{t('adm.users.note')}</p>

      <AdminModal open={Boolean(selected)} title={t('adm.users.detailTitle')} onClose={() => setSelected('')}>
        {detail.error && <AdminNote tone="danger">{detail.error}</AdminNote>}
        {detail.loading && !detail.data ? (
          <AdminLoading />
        ) : detail.data ? (
          <>
            <div className="adm-grid">
              <div className="adm-stat">
                <span className="adm-statlabel">{t('adm.col.status')}</span>
                <span className="adm-statvalue">{detail.data.user.status}</span>
              </div>
              <div className="adm-stat">
                <span className="adm-statlabel">{t('adm.users.sessions')}</span>
                <span className="adm-statvalue">{formatNumber(detail.data.sessions.userSessions)}</span>
                <span className="adm-stathint">{t('adm.users.adminSessions', { count: detail.data.sessions.adminSessions })}</span>
              </div>
              <div className="adm-stat">
                <span className="adm-statlabel">{t('adm.users.aiUsage')}</span>
                <span className="adm-statvalue">{formatNumber(detail.data.aiUsage.calls)}</span>
                <span className="adm-stathint">{t('adm.users.aiTokens', { count: formatNumber(detail.data.aiUsage.tokens) })}</span>
              </div>
            </div>

            <AdminCard title={t('adm.users.projects')}>
              <AdminTable<Record<string, unknown>>
                rows={detail.data.projects as unknown as Array<Record<string, unknown>>}
                rowKey={(row) => String(row.id)}
                columns={[
                  { key: 'name', label: t('adm.col.name') },
                  { key: 'dbms', label: t('adm.col.dbms') },
                  { key: 'tableCount', label: t('adm.col.tables'), align: 'right' },
                  {
                    key: 'locked',
                    label: t('adm.col.status'),
                    render: (row) =>
                      row.locked ? (
                        <AdminBadge tone="warn">{t('adm.projects.locked')}</AdminBadge>
                      ) : (
                        <AdminBadge tone="ok">{t('adm.projects.isOpen')}</AdminBadge>
                      ),
                  },
                ]}
              />
            </AdminCard>

            <AdminCard title={t('adm.users.activity')}>
              <AdminTable<Record<string, unknown>>
                rows={detail.data.activity as unknown as Array<Record<string, unknown>>}
                rowKey={(row) => String(row.id)}
                columns={[
                  { key: 'created_at', label: t('adm.col.time'), mono: true, render: (row) => formatTimestamp(Number(row.created_at)) },
                  { key: 'action', label: t('adm.col.action'), mono: true },
                  { key: 'level', label: t('adm.col.level'), render: (row) => <AdminBadge tone="muted">{String(row.level ?? 'INFO')}</AdminBadge> },
                ]}
              />
            </AdminCard>

            {detail.data.canManage && (
              <div className="adm-toolbar">
                <button
                  type="button"
                  className="adm-btn is-danger"
                  disabled={busy === 'sessions'}
                  onClick={() => void run('sessions', async () => {
                    await api.post(`/api/admin/users/${selected}/sessions/revoke`, {}, 'admin')
                    await detail.reload()
                  })}
                >
                  <ShieldAlert size={13} />{t('adm.users.revokeSessions')}
                </button>
              </div>
            )}
          </>
        ) : null}
      </AdminModal>
    </>
  )
}
