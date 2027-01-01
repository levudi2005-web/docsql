import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { AlertCircle, Database, FolderPlus, LogOut, ShieldCheck, Trash2 } from 'lucide-react'
import { ADMIN_BASE } from '../../admin/routes'
import { LinkedAccounts } from './LinkedAccounts'
import { useUserAuth } from '../../auth/UserAuth'
import { authErrorKey } from '../../auth/messages'
import { useI18n } from '../../i18n'
import { api } from '../../lib/api'
import { Link, useRouter } from '../../lib/router'

/** Cổng bảo vệ route người dùng: chưa có phiên thì chuyển hướng về `/login`. */
export function RequireUser({ children }: { children: ReactNode }) {
  const { t } = useI18n()
  const { status } = useUserAuth()
  const { navigate } = useRouter()

  useEffect(() => {
    if (status === 'anonymous' || status === 'unavailable') navigate('/login', { replace: true })
  }, [status, navigate])

  if (status !== 'authenticated') return <div className="adm-gate">{t('auth.gate.checking')}</div>
  return <>{children}</>
}

function UserBar() {
  const { t } = useI18n()
  const { user, logout } = useUserAuth()
  const { navigate } = useRouter()
  const isAdmin = user?.role === 'ADMIN' || user?.role === 'SUPER_ADMIN'

  return (
    <header className="adm-topbar">
      <Link to="/dashboard" className="adm-brand">
        <Database size={15} />
        <span>{t('auth.user.console')}</span>
      </Link>
      <div className="adm-actions">
        <span className="adm-note">{user?.email}</span>
        <span className={`adm-badge${isAdmin ? ' is-super' : ''}`}>{user?.role}</span>
        {isAdmin && (
          <Link to={ADMIN_BASE} className="adm-btn is-ghost is-sm">
            <ShieldCheck size={13} />{t('auth.user.adminConsole')}
          </Link>
        )}
        <Link to="/" className="adm-btn is-ghost is-sm">{t('auth.user.studio')}</Link>
        <button
          type="button"
          className="adm-btn is-sm"
          onClick={async () => {
            await logout()
            navigate('/login', { replace: true })
          }}
        >
          <LogOut size={13} />{t('auth.logout')}
        </button>
      </div>
    </header>
  )
}

/** `/dashboard` — tổng quan tài khoản người dùng. */
export function UserDashboardPage() {
  const { t } = useI18n()
  const { user, expiresAt } = useUserAuth()

  return (
    <div className="adm-shell">
      <UserBar />
      <main className="adm-content">
        <div className="adm-grid">
          <div className="adm-stat">
            <span className="adm-statlabel">{t('auth.user.role')}</span>
            <span className="adm-statvalue">{user?.role}</span>
            <span className="adm-stathint">{t('auth.user.roleHint')}</span>
          </div>
          <div className="adm-stat">
            <span className="adm-statlabel">{t('auth.user.session')}</span>
            <span className="adm-statvalue" style={{ fontSize: '1.05rem' }}>
              {expiresAt ? new Date(expiresAt * 1000).toLocaleString() : '—'}
            </span>
            <span className="adm-stathint">{t('auth.user.sessionHint')}</span>
          </div>
        </div>

        <div className="adm-grid">
          <Link className="adm-card" to="/projects">
            <Database size={18} />
            <h2>{t('auth.user.projects')}</h2>
            <p>{t('auth.user.projectsHint')}</p>
          </Link>
          <Link className="adm-card" to="/editor">
            <FolderPlus size={18} />
            <h2>{t('auth.user.editor')}</h2>
            <p>{t('auth.user.editorHint')}</p>
          </Link>
          {user?.role !== 'USER' && (
            <Link className="adm-card" to={ADMIN_BASE}>
              <ShieldCheck size={18} />
              <h2>{t('auth.user.adminConsole')}</h2>
              <p>{t('auth.user.adminHint')}</p>
            </Link>
          )}
        </div>

        <LinkedAccounts />
      </main>
    </div>
  )
}

type ProjectSummary = {
  id: string
  name: string
  dbms: string
  description: string | null
  tableCount: number
  dataBytes: number
  updatedAt: number
  locked: boolean
  lockReason: string | null
}

/** `/projects` — quản lý dự án cá nhân (lưu trong D1 theo từng chủ sở hữu). */
export function UserProjectsPage() {
  const { t } = useI18n()
  const [projects, setProjects] = useState<ProjectSummary[]>([])
  const [name, setName] = useState('')
  const [dbms, setDbms] = useState('mysql')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)

  const load = useCallback(async () => {
    try {
      const data = await api.get<{ projects: ProjectSummary[] }>('/api/projects')
      setProjects(data.projects)
      setLoaded(true)
    } catch (failure) {
      setError(t(authErrorKey(failure)))
    }
  }, [t])

  useEffect(() => {
    void load()
  }, [load])

  const create = async () => {
    if (!name.trim()) return
    setBusy(true)
    setError('')
    try {
      await api.post('/api/projects', { name: name.trim(), dbms, data: '{"tables":[]}', tableCount: 0 }, 'user')
      setName('')
      await load()
    } catch (failure) {
      setError(t(authErrorKey(failure)))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (id: string) => {
    try {
      await api.delete(`/api/projects/${id}`, 'user')
      await load()
    } catch (failure) {
      setError(t(authErrorKey(failure)))
    }
  }

  return (
    <div className="adm-shell">
      <UserBar />
      <main className="adm-content">
          {error && <p className="auth-alert auth-alert-error"><AlertCircle size={16} /><span>{error}</span></p>}

          <div className="adm-toolbar">
            <input className="adm-input" value={name} placeholder={t('auth.user.projectName')} onChange={(event) => setName(event.target.value)} />
            <select className="adm-select" value={dbms} onChange={(event) => setDbms(event.target.value)} aria-label={t('auth.user.projectDbms')}>
              <option value="mysql">MySQL</option>
              <option value="postgresql">PostgreSQL</option>
              <option value="sqlserver">SQL Server</option>
              <option value="sqlite">SQLite</option>
            </select>
            <button type="button" className="adm-btn is-primary" onClick={create} disabled={busy || !name.trim()}>
              <FolderPlus size={13} />{t('auth.user.createProject')}
            </button>
          </div>

          {loaded && projects.length === 0 ? (
            <p className="adm-empty">{t('auth.user.noProjects')}</p>
          ) : (
            <div className="adm-table-wrap">
              <table className="adm-table">
                <thead>
                  <tr>
                    <th>{t('adm.col.name')}</th>
                    <th>{t('adm.col.dbms')}</th>
                    <th>{t('adm.col.tables')}</th>
                    <th>{t('adm.col.status')}</th>
                    <th>{t('adm.col.updated')}</th>
                    <th>{t('adm.col.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {projects.map((project) => (
                    <tr key={project.id}>
                      <td>
                        {project.name}
                        {project.locked && project.lockReason && <div className="adm-note">{project.lockReason}</div>}
                      </td>
                      <td><span className="adm-badge">{project.dbms}</span></td>
                      <td>{project.tableCount}</td>
                      <td>
                        {project.locked
                          ? <span className="adm-badge is-warn">{t('adm.projects.locked')}</span>
                          : <span className="adm-badge is-ok">{t('adm.projects.isOpen')}</span>}
                      </td>
                      <td>{new Date(project.updatedAt * 1000).toLocaleString()}</td>
                      <td>
                        <button
                          type="button"
                          className="adm-btn is-ghost is-sm"
                          disabled={project.locked}
                          title={project.locked ? t('auth.user.projectLocked') : undefined}
                          onClick={() => remove(project.id)}
                        >
                          <Trash2 size={13} />{t('adm.action.delete')}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </main>
    </div>
  )
}
