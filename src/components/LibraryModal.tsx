import { useEffect, useMemo, useState } from 'react'
import { LibraryBig, LogIn, LogOut, Save, Search, Trash2, X } from 'lucide-react'
import { useUserAuth } from '../auth/UserAuth'
import { ApiError, api } from '../lib/api'
import { useI18n } from '../i18n'

type SavedQuery = {
  id: string
  title: string
  sql: string
  created_at: number
  updated_at: number
}

type LibraryModalProps = {
  sql: string
  onClose: () => void
  onLoad: (sql: string, name: string) => void
  onToast: (message: string) => void
  onSignIn: () => void
}

export function LibraryModal({ sql, onClose, onLoad, onToast, onSignIn }: LibraryModalProps) {
  const { t } = useI18n()
  const { status, user, logout } = useUserAuth()
  const [queries, setQueries] = useState<SavedQuery[]>([])
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [title, setTitle] = useState('')
  const [search, setSearch] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [onClose])

  useEffect(() => {
    if (status !== 'authenticated') {
      setQueries([])
      return
    }
    let active = true
    setLoading(true)
    setError('')
    api.get<{ queries: SavedQuery[] }>('/api/sql/saved-queries')
      .then((response) => {
        if (active) setQueries(response.queries)
      })
      .catch((failure: unknown) => {
        if (active) setError(failure instanceof ApiError ? failure.message : 'saved_queries_load_failed')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => { active = false }
  }, [status])

  const visibleQueries = useMemo(() => {
    const term = search.trim().toLocaleLowerCase()
    return term ? queries.filter((item) => item.title.toLocaleLowerCase().includes(term)) : queries
  }, [queries, search])

  const save = async () => {
    if (busy) return
    if (!title.trim() || !sql.trim()) {
      setError(t('lib.saveRequired'))
      return
    }
    setBusy(true)
    setError('')
    try {
      const response = await api.post<{ query: SavedQuery }>(
        '/api/sql/saved-queries',
        { title: title.trim(), sql },
        'user',
      )
      setQueries((current) => [response.query, ...current.filter((item) => item.id !== response.query.id)])
      setTitle('')
      onToast(t('lib.saved', { name: response.query.title }))
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : 'saved_query_save_failed')
    } finally {
      setBusy(false)
    }
  }

  const remove = async (item: SavedQuery) => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await api.delete(`/api/sql/saved-queries/${encodeURIComponent(item.id)}`, 'user')
      setQueries((current) => current.filter((query) => query.id !== item.id))
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : 'saved_query_delete_failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section className="sql-modal library-modal" role="dialog" aria-modal="true" aria-labelledby="library-modal-title">
        <div className="modal-heading">
          <div>
            <span className="eyebrow">{t('auth.eyebrow')}</span>
            <h2 id="library-modal-title">{t('lib.title')}</h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label={t('auth.close')} title={t('auth.close')}>
            <X size={17} />
          </button>
        </div>

        {status === 'loading' ? (
          <p className="library-state" role="status">{t('pg.loading')}</p>
        ) : status === 'unavailable' ? (
          <p className="library-state" role="alert">{t('lib.serverUnavailable')}</p>
        ) : status === 'anonymous' || !user ? (
          <div className="library-state">
            <LibraryBig size={24} />
            <strong>{t('lib.signInRequired')}</strong>
            <span>{t('lib.serverStorageHint')}</span>
            <button type="button" className="button button-primary" onClick={onSignIn}>
              <LogIn size={15} /> {t('top.signIn')}
            </button>
          </div>
        ) : (
          <>
            <div className="library-server-account">
              <span><strong>{user.displayName}</strong><small>{user.email}</small></span>
              <button type="button" className="button button-quiet" onClick={() => { void logout() }}>
                <LogOut size={14} /> {t('lib.signOut')}
              </button>
            </div>
            <div className="library-save-row">
              <input
                value={title}
                maxLength={120}
                placeholder={t('lib.queryTitle')}
                aria-label={t('lib.queryTitle')}
                onChange={(event) => setTitle(event.target.value)}
              />
              <button type="button" className="button button-primary" disabled={busy || !sql.trim()} onClick={() => { void save() }}>
                <Save size={14} /> {t('lib.saveCurrent')}
              </button>
            </div>
            <label className="library-search">
              <Search size={14} />
              <input value={search} placeholder={t('lib.search')} onChange={(event) => setSearch(event.target.value)} />
            </label>
            {error && <p className="library-error" role="alert">{error}</p>}
            {loading ? (
              <p className="library-state" role="status">{t('lib.loading')}</p>
            ) : visibleQueries.length === 0 ? (
              <p className="library-state">{queries.length ? t('lib.noMatch') : t('lib.emptyServer')}</p>
            ) : (
              <div className="library-list">
                {visibleQueries.map((item) => (
                  <article className="library-item" key={item.id}>
                    <div className="library-item-main">
                      <strong>{item.title}</strong>
                      <span>{new Date(item.updated_at * 1000).toLocaleString()}</span>
                      <code>{item.sql.slice(0, 180)}</code>
                    </div>
                    <div className="library-item-actions">
                      <button type="button" className="button button-secondary" onClick={() => onLoad(item.sql, item.title)}>
                        <LibraryBig size={14} /> {t('lib.load')}
                      </button>
                      <button type="button" className="icon-button" disabled={busy} onClick={() => { void remove(item) }} aria-label={t('lib.delete')} title={t('lib.delete')}>
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </>
        )}
      </section>
    </div>
  )
}
