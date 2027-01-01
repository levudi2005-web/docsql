import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, Database, Pencil, Plus, Search, Table2, Trash2, X } from 'lucide-react'
import { useI18n } from '../i18n'
import { DBMS_INFO, DBMS_ORDER, type DbmsId } from '../model/dbms'
import { modelFromDiagram } from '../model/bridge'
import {
  createProject,
  deleteProject,
  getProjectCurrentVersion,
  getProjectModel,
  renameProject,
  setActiveProject,
  useConversionStore,
} from '../model/projectStore'
import { initialEdges, initialNodes } from '../types'

type SortKey = 'updated' | 'name' | 'tables'

type ProjectsPageProps = {
  onToast: (message: string) => void
  /** Mở dự án vừa chọn trong Thiết kế CSDL. */
  onOpenProject: () => void
  /** `?view=projects&intent=new` — mở sẵn form tạo dự án. */
  createIntent: boolean
  onIntentHandled: () => void
}

/**
 * Trang Dự án: danh sách lược đồ lưu trên máy, có tìm kiếm, lọc theo hệ quản
 * trị, sắp xếp, tạo mới, đổi tên, xoá và mở trong Thiết kế CSDL. Mọi thao tác
 * ghi thẳng vào store thật (`projectStore`) — không có dữ liệu minh hoạ.
 */
export function ProjectsPage({ onToast, onOpenProject, createIntent, onIntentHandled }: ProjectsPageProps) {
  const { t, lang } = useI18n()
  const store = useConversionStore()
  const [query, setQuery] = useState('')
  const [dbmsFilter, setDbmsFilter] = useState<DbmsId | 'all'>('all')
  const [sort, setSort] = useState<SortKey>('updated')
  const [dialogOpen, setDialogOpen] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [armed, setArmed] = useState<string | null>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  // `?view=projects&intent=new` mở thẳng form tạo dự án mà không cần effect.
  const creating = dialogOpen || createIntent

  const closeDialog = () => {
    setDialogOpen(false)
    if (createIntent) onIntentHandled()
  }

  useEffect(() => {
    if (renaming) nameRef.current?.focus()
  }, [renaming])

  const stampFormat = new Intl.DateTimeFormat(lang === 'vi' ? 'vi-VN' : 'en-GB', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
  const formatStamp = (iso: string) => {
    const date = new Date(iso)
    return Number.isNaN(date.getTime()) ? '—' : stampFormat.format(date)
  }

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const filtered = store.projects.filter((project) => {
      if (dbmsFilter !== 'all' && project.dbms !== dbmsFilter) return false
      if (!needle) return true
      return (
        project.name.toLowerCase().includes(needle) ||
        project.description.toLowerCase().includes(needle) ||
        DBMS_INFO[project.dbms].label.toLowerCase().includes(needle)
      )
    })
    const tableCount = (project: (typeof store.projects)[number]) => getProjectModel(project).tables.length
    return [...filtered].sort((a, b) => {
      if (sort === 'name') return a.name.localeCompare(b.name, lang === 'vi' ? 'vi' : 'en')
      if (sort === 'tables') return tableCount(b) - tableCount(a)
      return b.updatedAt.localeCompare(a.updatedAt)
    })
  }, [dbmsFilter, lang, query, sort, store.projects])

  const startRename = (id: string, name: string) => {
    setRenaming(id)
    setRenameValue(name)
    setArmed(null)
  }

  const commitRename = (id: string) => {
    const value = renameValue.trim()
    setRenaming(null)
    if (!value) return
    const updated = renameProject(id, value)
    if (updated) onToast(t('pr.renamed', { name: updated.name }))
  }

  const remove = (id: string, name: string) => {
    if (armed !== id) {
      setArmed(id)
      return
    }
    setArmed(null)
    if (deleteProject(id)) onToast(t('pr.deleted', { name }))
    else onToast(t('pr.lastProject'))
  }

  return (
    <div className="standard-page projects-page">
      <div className="page-bar">
        <div className="page-bar-title">
          <h1>{t('nav.projects')}</h1>
          <span className="page-bar-count">{t('pr.count', { count: rows.length })}</span>
        </div>
        <div className="page-bar-tools">
          <label className="filter-field">
            <Search size={14} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('pr.searchPlaceholder')}
              aria-label={t('pr.search')}
            />
            {query && (
              <button type="button" className="filter-clear" aria-label={t('pr.search')} onClick={() => setQuery('')}>
                <X size={13} />
              </button>
            )}
          </label>
          <div className="select-wrap">
            <select
              value={dbmsFilter}
              aria-label={t('pr.filter')}
              onChange={(event) => setDbmsFilter(event.target.value as DbmsId | 'all')}
            >
              <option value="all">{t('pr.all')}</option>
              {DBMS_ORDER.map((id) => (
                <option key={id} value={id}>{DBMS_INFO[id].label}</option>
              ))}
            </select>
            <ChevronDown size={13} />
          </div>
          <div className="select-wrap">
            <select value={sort} aria-label={t('pr.sort')} onChange={(event) => setSort(event.target.value as SortKey)}>
              <option value="updated">{t('pr.sortUpdated')}</option>
              <option value="name">{t('pr.sortName')}</option>
              <option value="tables">{t('pr.sortTables')}</option>
            </select>
            <ChevronDown size={13} />
          </div>
          <button type="button" className="button button-primary" onClick={() => setDialogOpen(true)}>
            <Plus size={15} /> {t('pr.new')}
          </button>
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="result-empty">
          <div className="result-empty-icon"><Database size={16} /></div>
          <strong>{store.projects.length === 0 ? t('pr.empty') : t('pr.noMatch')}</strong>
          <span>{store.projects.length === 0 ? t('pr.emptyHint') : t('pr.noMatchHint')}</span>
        </div>
      ) : (
        <div className="project-table-wrap">
          <table className="project-table">
            <thead>
              <tr>
                <th scope="col">{t('pr.col.name')}</th>
                <th scope="col">{t('pr.col.dbms')}</th>
                <th scope="col" className="num">{t('pr.col.tables')}</th>
                <th scope="col" className="num">{t('pr.col.versions')}</th>
                <th scope="col">{t('pr.col.updated')}</th>
                <th scope="col"><span className="sr-only">{t('pr.open')}</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((project) => {
                const version = getProjectCurrentVersion(project)
                const isActive = project.id === store.activeProjectId
                return (
                  <tr key={project.id} className={isActive ? 'is-active' : ''}>
                    <td>
                      <div className="project-cell">
                        <Database size={14} className="project-cell-icon" />
                        {renaming === project.id ? (
                          <input
                            ref={nameRef}
                            className="project-rename"
                            value={renameValue}
                            onChange={(event) => setRenameValue(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') commitRename(project.id)
                              if (event.key === 'Escape') setRenaming(null)
                            }}
                            onBlur={() => commitRename(project.id)}
                            aria-label={t('pr.rename')}
                          />
                        ) : (
                          <span className="project-cell-copy">
                            <strong>{project.name}</strong>
                            {project.description && <small>{project.description}</small>}
                          </span>
                        )}
                        {isActive && (
                          <span className="project-flag"><Check size={12} /> {t('pr.active')}</span>
                        )}
                      </div>
                    </td>
                    <td className="mono">{DBMS_INFO[project.dbms].label}</td>
                    <td className="num mono">{version.model.tables.length}</td>
                    <td className="num mono">{project.versions.length}</td>
                    <td className="mono">{formatStamp(project.updatedAt)}</td>
                    <td>
                      <div className="project-actions">
                        <button
                          type="button"
                          className="icon-button"
                          title={t('pr.open')}
                          aria-label={t('pr.open')}
                          onClick={() => {
                            setActiveProject(project.id)
                            onOpenProject()
                          }}
                        >
                          <Table2 size={15} />
                        </button>
                        {!isActive && (
                          <button
                            type="button"
                            className="icon-button"
                            title={t('pr.setActive')}
                            aria-label={t('pr.setActive')}
                            onClick={() => {
                              setActiveProject(project.id)
                              onToast(t('pr.activated', { name: project.name }))
                            }}
                          >
                            <Check size={15} />
                          </button>
                        )}
                        <button
                          type="button"
                          className="icon-button"
                          title={t('pr.rename')}
                          aria-label={t('pr.rename')}
                          onClick={() => startRename(project.id, project.name)}
                        >
                          <Pencil size={14} />
                        </button>
                        <button
                          type="button"
                          className={`icon-button icon-button-danger${armed === project.id ? ' icon-button-danger-armed' : ''}`}
                          title={armed === project.id ? t('pr.deleteArmed') : t('pr.delete')}
                          aria-label={armed === project.id ? t('pr.deleteArmed') : t('pr.delete')}
                          onClick={() => remove(project.id, project.name)}
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    </td>
                  </tr>
                )
              })}

            </tbody>
          </table>
        </div>
      )}

      {creating && (
        <CreateProjectDialog
          onClose={closeDialog}
          onCreated={(name) => {
            closeDialog()
            onToast(t('pr.created', { name }))
          }}
        />
      )}
    </div>
  )
}

/** Hộp thoại tạo dự án: tên, mô tả, hệ quản trị đích và lược đồ khởi đầu. */
function CreateProjectDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void
  onCreated: (name: string) => void
}) {
  const { t } = useI18n()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [dbms, setDbms] = useState<DbmsId>('mysql')
  const [template, setTemplate] = useState<'empty' | 'sample'>('empty')
  const [error, setError] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [onClose])

  const submit = () => {
    const trimmed = name.trim()
    if (!trimmed) {
      setError(t('pr.needName'))
      return
    }
    const nodes = template === 'sample' ? initialNodes : []
    const edges = template === 'sample' ? initialEdges : []
    const model = modelFromDiagram(nodes, edges, dbms, trimmed)
    const created = createProject({ name: trimmed, description: description.trim(), dbms, model, origin: 'manual' })
    onCreated(created.project.name)
  }

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div
        className="sql-modal project-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t('pr.createTitle')}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-heading">
          <div>
            <span className="eyebrow">{t('nav.group.projects')}</span>
            <h2>{t('pr.createTitle')}</h2>
          </div>
          <button type="button" className="icon-button" aria-label={t('dz.cancel')} onClick={onClose}>
            <X size={15} />
          </button>
        </div>
        <div className="project-dialog-body">
          <label className="form-field">
            <span>{t('pr.createName')}</span>
            <div className="input-wrap">
              <input
                ref={inputRef}
                value={name}
                onChange={(event) => {
                  setName(event.target.value)
                  setError('')
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') submit()
                }}
                placeholder={t('pr.createNamePlaceholder')}
              />
            </div>
            {error && <small className="field-error">{error}</small>}
          </label>
          <label className="form-field">
            <span>{t('pr.createDescription')}</span>
            <div className="input-wrap">
              <input
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder={t('pr.createDescriptionPlaceholder')}
              />
            </div>
          </label>
          <div className="project-dialog-row">
            <label className="form-field">
              <span>{t('pr.createDbms')}</span>
              <div className="select-wrap">
                <select value={dbms} onChange={(event) => setDbms(event.target.value as DbmsId)}>
                  {DBMS_ORDER.map((id) => (
                    <option key={id} value={id}>{DBMS_INFO[id].label}</option>
                  ))}
                </select>
                <ChevronDown size={13} />
              </div>
            </label>
            <label className="form-field">
              <span>{t('pr.createTemplate')}</span>
              <div className="select-wrap">
                <select
                  value={template}
                  onChange={(event) => setTemplate(event.target.value as 'empty' | 'sample')}
                >
                  <option value="empty">{t('pr.templateEmpty')}</option>
                  <option value="sample">{t('pr.templateSample')}</option>
                </select>
                <ChevronDown size={13} />
              </div>
            </label>
          </div>
        </div>
        <div className="project-dialog-foot">
          <button type="button" className="button button-secondary" onClick={onClose}>
            {t('dz.cancel')}
          </button>
          <button type="button" className="button button-primary" onClick={submit}>
            <Plus size={15} /> {t('pr.createSubmit')}
          </button>
        </div>
      </div>
    </div>
  )
}


