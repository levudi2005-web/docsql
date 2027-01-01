import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from 'react'
import type { Monaco } from '@monaco-editor/react'
import {
  ArrowDownRight,
  ArrowLeftRight,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Braces,
  Check,
  ChevronDown,
  CircleCheck,
  Clock3,
  Code2,
  Database,
  FileText,
  FlaskConical,
  Gauge,
  GitBranch,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Table2,
  Zap,
} from 'lucide-react'
import { useUserAuth } from '../auth/UserAuth'
import { useI18n } from '../i18n'
import { ApiError, api } from '../lib/api'
import { DBMS_INFO } from '../model/dbms'
import { getProjectCurrentVersion, getProjectModel, setActiveProject, useConversionStore } from '../model/projectStore'
import { slugifyFilename } from '../lib/export'
import type { PageId } from '../nav'
import { ExportMenu } from './ExportMenu'
import { SqlSourceBar } from './SqlSourceBar'

const Editor = lazy(() => import('@monaco-editor/react'))
export const defaultSqlQuery = "SELECT name, type\nFROM sqlite_schema\nWHERE type IN ('table', 'view')\nORDER BY name;"

/* Monaco paints syntax tokens with inline styles, so it cannot read `var(--token)`.
   The two editor themes therefore mirror the token palette as literals (see
   DESIGN_SYSTEM.md §13) — the built-in `vs` theme colours SQL operators #778899,
   which is only 3.64:1 on the editor surface at 13px. */
function defineEditorThemes(monaco: Monaco) {
  monaco.editor.defineTheme('docsql-light', {
    base: 'vs',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '6b6780', fontStyle: 'italic' },
      { token: 'keyword', foreground: '2a5aa8' },
      { token: 'operator', foreground: '5e5a78' },
      /* Monaco's built-in themes pin `operator.sql` to #778899 (3.56:1 at 13px),
         `predefined.sql` to #c700c7 and `string.sql` to #ff0000, and a rule with a
         language suffix beats the generic one — so all three are named explicitly. */
      { token: 'operator.sql', foreground: '5e5a78' },
      { token: 'delimiter', foreground: '5e5a78' },
      { token: 'string', foreground: '0f6a54' },
      { token: 'string.sql', foreground: '0f6a54' },
      { token: 'predefined.sql', foreground: '5a45b8' },
      { token: 'number', foreground: '9c6413' },
      { token: 'predefined', foreground: '5a45b8' },
      { token: 'type', foreground: '5a45b8' },
      { token: 'identifier', foreground: '242033' },
    ],
    colors: {
      'editor.background': '#fdfcff',
      'editor.foreground': '#242033',
      'editorLineNumber.foreground': '#6b6780',
      'editorLineNumber.activeForeground': '#242033',
      'editor.lineHighlightBackground': '#f8f5fe',
      'editor.selectionBackground': '#fbe9e3',
      'editor.inactiveSelectionBackground': '#f8f5fe',
      'editorCursor.foreground': '#b2452f',
      'editorIndentGuide.background1': '#e8e4f0',
      'editorGutter.background': '#fdfcff',
      'editorWidget.background': '#ffffff',
      'scrollbarSlider.background': '#e8e4f0',
    },
  })
  monaco.editor.defineTheme('docsql-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '9a94b2', fontStyle: 'italic' },
      { token: 'keyword', foreground: '86b6f0' },
      { token: 'operator', foreground: 'b9b3ce' },
      { token: 'operator.sql', foreground: 'b9b3ce' },
      { token: 'delimiter', foreground: 'b9b3ce' },
      { token: 'string', foreground: '7bd9c5' },
      { token: 'string.sql', foreground: '7bd9c5' },
      { token: 'predefined.sql', foreground: 'b4a6ff' },
      { token: 'number', foreground: 'f5bc6e' },
      { token: 'predefined', foreground: 'b4a6ff' },
      { token: 'type', foreground: 'b4a6ff' },
      { token: 'identifier', foreground: 'f3effc' },
    ],
    colors: {
      'editor.background': '#1b1626',
      'editor.foreground': '#f3effc',
      'editorLineNumber.foreground': '#9a94b2',
      'editorLineNumber.activeForeground': '#f3effc',
      'editor.lineHighlightBackground': '#241e33',
      'editor.selectionBackground': '#3a2d5c',
      'editor.inactiveSelectionBackground': '#2c2440',
      'editorCursor.foreground': '#ee927d',
      'editorIndentGuide.background1': '#322a46',
      'editorGutter.background': '#1b1626',
      'editorWidget.background': '#1f1a2b',
      'scrollbarSlider.background': '#322a46',
    },
  })
}

type WorkspacePageProps = {
  page: PageId
  dark: boolean
  onToast: (message: string) => void
  query: string
  onQueryChange: (value: string) => void
  /** The SQL library dialog lives in `App` so every page and the topbar share it. */
  onOpenLibrary: () => void
  /** Lets the overview hand off to another workspace page (shortcuts, recents). */
  onNavigate: (page: PageId) => void
  /** Mở form tạo dự án mới ở trang Dự án. */
  onCreateProject?: () => void
}

export function WorkspacePage({ page, dark, onToast, query, onQueryChange, onOpenLibrary, onNavigate, onCreateProject }: WorkspacePageProps) {
  if (page === 'dashboard') return <Dashboard onNavigate={onNavigate} onCreateProject={onCreateProject} />
  if (page === 'playground') {
    return <SqlPlayground dark={dark} onToast={onToast} query={query} onQueryChange={onQueryChange} onOpenLibrary={onOpenLibrary} />
  }
  if (page === 'simulator') return <DataSimulator onToast={onToast} />
  if (page === 'analyzer') return <Analyzer onToast={onToast} />
  return <Documentation onToast={onToast} />
}

/** Initials for a project avatar, e.g. "E-commerce Database" → "ED". */
function projectInitials(name: string): string {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  if (words.length === 0) return '—'
  return words.slice(0, 2).map((word) => word[0]!.toUpperCase()).join('')
}

/** Writes a probe key: false means this browser cannot persist the workspace. */
function probeLocalStorage(): boolean {
  try {
    const probe = 'docsql.probe'
    window.localStorage.setItem(probe, '1')
    window.localStorage.removeItem(probe)
    return true
  } catch {
    return false
  }
}

function Dashboard({ onNavigate, onCreateProject }: { onNavigate: (page: PageId) => void; onCreateProject?: () => void }) {
  const { t, lang } = useI18n()
  const store = useConversionStore()
  const { status, user } = useUserAuth()

  // Every figure reads the real workspace store — nothing here is invented.
  const projects = [...store.projects].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  const activeProject = projects.find((project) => project.id === store.activeProjectId) ?? projects[0]
  const tableCount = projects.reduce(
    (total, project) => total + getProjectCurrentVersion(project).model.tables.length,
    0,
  )
  const versionCount = projects.reduce((total, project) => total + project.versions.length, 0)
  const localReady = probeLocalStorage()

  const stampFormat = new Intl.DateTimeFormat(lang === 'vi' ? 'vi-VN' : 'en-GB', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
  const formatStamp = (iso: string) => {
    const date = new Date(iso)
    return Number.isNaN(date.getTime()) ? '—' : stampFormat.format(date)
  }

  const metrics = [
    {
      title: t('db.m1'),
      value: String(projects.length),
      note: t('db.m1d', { active: activeProject ? activeProject.name : '—' }),
      icon: Database,
      tone: 'mint',
    },
    { title: t('db.m2'), value: String(tableCount), note: t('db.m2d'), icon: Table2, tone: 'blue' },
    { title: t('db.m3'), value: String(versionCount), note: t('db.m3d'), icon: Zap, tone: 'amber' },
    { title: t('db.m4'), value: String(store.conversions.length), note: t('db.m4d'), icon: Sparkles, tone: 'violet' },
  ]

  const activity = [
    ...projects.map((project) => {
      const version = getProjectCurrentVersion(project)
      return {
        key: `version-${project.id}-${version.id}`,
        icon: <GitBranch size={14} />,
        title: t('db.actVersion', { number: version.number, name: project.name }),
        detail: DBMS_INFO[version.dbms].label,
        at: version.createdAt,
      }
    }),
    ...store.conversions.map((conversion) => ({
      key: `conversion-${conversion.id}`,
      icon: <ArrowLeftRight size={14} />,
      title: t('db.actConversion', { source: conversion.sourceName, target: conversion.targetName }),
      detail: `${DBMS_INFO[conversion.sourceDbms].label} → ${DBMS_INFO[conversion.targetDbms].label}`,
      at: conversion.createdAt,
    })),
  ]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 5)

  const accountLine =
    status === 'authenticated' && user ? t('db.connSignedIn', { name: user.displayName }) : t('db.connSignedOut')
  const serverLine =
    status === 'loading'
      ? t('db.connServerLoading')
      : status === 'unavailable'
        ? t('db.connServerOff')
        : t('db.connServerOk')

  return (
    <div className="standard-page dashboard-page">
      <PageBar title={user ? t('db.greeting', { name: user.displayName }) : t('db.greetingAnon')}>
        <button type="button" className="button button-primary" onClick={() => (onCreateProject ? onCreateProject() : onNavigate('projects'))}>
          <Plus size={15} /> {t('db.newProject')}
        </button>
      </PageBar>
      <div className="stat-strip">
        {metrics.map(({ title, value, note, icon: Icon, tone }) => (
          <section className="stat-cell" key={title}>
            <span className={`stat-icon metric-${tone}`}><Icon size={15} /></span>
            <span className="stat-label">{title}</span>
            <strong className="stat-value">{value}</strong>
            <span className="stat-note">{note}</span>
          </section>
        ))}
      </div>
      <div className="dashboard-columns">
        <section className="surface-card projects-card">
          <div className="section-heading">
            <div><h2>{t('db.recent')}</h2></div>
            <button type="button" className="text-button" onClick={() => onNavigate('projects')}>
              {t('db.viewAll')} <ArrowRight size={14} />
            </button>
          </div>
          {projects.length === 0 ? (
            <div className="result-empty">
              <div className="result-empty-icon"><Table2 size={16} /></div>
              <strong>{t('db.noProjects')}</strong>
              <span>{t('db.noProjectsHint')}</span>
            </div>
          ) : (
            <div className="project-list">
              {projects.slice(0, 4).map((project, index) => (
                <button
                  type="button"
                  className="project-list-row"
                  key={project.id}
                  aria-label={t('db.openProject', { name: project.name })}
                  onClick={() => {
                    setActiveProject(project.id)
                    onNavigate('designer')
                  }}
                >
                  <span className={`project-avatar project-avatar-${index % 3}`}>
                    {projectInitials(project.name)}
                  </span>
                  <span className="project-row-copy">
                    <strong>{project.name}</strong>
                    <span>
                      {t('db.projectMeta', {
                        versions: project.versions.length,
                        dbms: DBMS_INFO[project.dbms].label,
                      })}
                    </span>
                  </span>
                  <span className="project-row-time">{formatStamp(project.updatedAt)}</span>
                  <ArrowRight size={15} className="row-arrow" />
                </button>
              ))}
            </div>
          )}
        </section>
        <div className="dashboard-side">
          <section className="surface-card activity-card">
            <div className="section-heading">
              <div><h2>{t('db.activity')}</h2><p>{t('db.activitySub')}</p></div>
            </div>
            {activity.length === 0 ? (
              <div className="result-empty">
                <div className="result-empty-icon"><Clock3 size={16} /></div>
                <strong>{t('db.noActivity')}</strong>
                <span>{t('db.noProjectsHint')}</span>
              </div>
            ) : (
              <div className="activity-list">
                {activity.map((item) => (
                  <ActivityItem
                    key={item.key}
                    icon={item.icon}
                    title={item.title}
                    detail={item.detail}
                    time={formatStamp(item.at)}
                  />
                ))}
              </div>
            )}
          </section>
          <section className="surface-card connection-card">
            <div className="section-heading">
              <div><h2>{t('db.connection')}</h2></div>
            </div>
            <div className="connection-list">
              <ConnectionRow
                tone={localReady ? 'on' : 'off'}
                label={t('db.connLocal')}
                value={localReady ? t('db.connLocalOk') : t('db.connLocalOff')}
              />
              <ConnectionRow
                tone={status === 'authenticated' ? 'on' : 'off'}
                label={t('db.connAccount')}
                value={accountLine}
              />
              <ConnectionRow
                tone={status === 'loading' ? 'idle' : status === 'unavailable' ? 'off' : 'on'}
                label={t('db.connServer')}
                value={serverLine}
              />
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}

function ConnectionRow({ tone, label, value }: { tone: 'on' | 'off' | 'idle'; label: string; value: string }) {
  // Trạng thái luôn có chữ đi kèm; màu chỉ là lớp nhắc thêm (WCAG 1.4.1).
  return (
    <div className="connection-row">
      <span className={`connection-dot connection-${tone}`} aria-hidden="true" />
      <span className="connection-label">{label}</span>
      <strong className="connection-value">{value}</strong>
    </div>
  )
}

function ActivityItem({ icon, title, detail, time }: { icon: React.ReactNode; title: string; detail: string; time: string }) {
  return <div className="activity-item"><div className="activity-icon">{icon}</div><div className="activity-copy"><strong>{title}</strong><span>{detail}</span></div><time>{time}</time></div>
}

type SqlWorkspaceView = { id: string; projectId: string; name: string; engine: 'sqlite'; locked: boolean }
type SqlResultCell = string | number | boolean | null
type SqlStatementResult = { columns: string[]; rows: Array<Record<string, SqlResultCell>>; rowsWritten: number; truncated: boolean }
type SqlExecution = {
  ok: true
  engine: 'SQLite'
  statementCount: number
  results: SqlStatementResult[]
  rowCount: number
  truncated: boolean
  durationMs: number
  databaseSizeBytes: number
  databaseLimitBytes: number
  historyRecorded: boolean
}
type SqlHistoryEntry = {
  id: string
  sql: string
  status: 'success' | 'error'
  duration_ms: number
  row_count: number
  truncated: number
  error_message: string | null
  executed_at: number
}
type SqlColumn = { name: string; type: string; notnull: number; pk: number }
type SqlTablesResponse = {
  engine: 'SQLite'
  databaseSizeBytes: number
  databaseLimitBytes: number
  tables: Array<{ name: string; type: string }>
}

function SqlPlayground({ dark, onToast, query, onQueryChange, onOpenLibrary }: { dark: boolean; onToast: (message: string) => void; query: string; onQueryChange: (value: string) => void; onOpenLibrary: () => void }) {
  const { t } = useI18n()
  const { status, user } = useUserAuth()
  const [tab, setTab] = useState<'results' | 'messages'>('results')
  const [workspaces, setWorkspaces] = useState<SqlWorkspaceView[]>([])
  const [workspaceId, setWorkspaceId] = useState('')
  const [newWorkspaceName, setNewWorkspaceName] = useState('')
  const [tables, setTables] = useState<SqlTablesResponse['tables']>([])
  const [databaseSizeBytes, setDatabaseSizeBytes] = useState(0)
  const [databaseLimitBytes, setDatabaseLimitBytes] = useState(1024 * 1024)
  const [connectionState, setConnectionState] = useState<'idle' | 'connecting' | 'connected' | 'failed'>('idle')
  const [connectionError, setConnectionError] = useState('')
  const [execution, setExecution] = useState<SqlExecution | null>(null)
  const [executionError, setExecutionError] = useState('')
  const [running, setRunning] = useState(false)
  const [history, setHistory] = useState<SqlHistoryEntry[]>([])
  const [expandedTables, setExpandedTables] = useState<string[]>([])
  const [schemas, setSchemas] = useState<Record<string, SqlColumn[]>>({})
  const [schemaErrors, setSchemaErrors] = useState<Record<string, string>>({})
  const editorRef = useRef<HTMLDivElement>(null)
  const selectedWorkspace = workspaces.find((item) => item.id === workspaceId)
  const connected = status === 'authenticated' && connectionState === 'connected' && Boolean(selectedWorkspace)

  useEffect(() => {
    if (status !== 'authenticated') {
      setWorkspaces([])
      setWorkspaceId('')
      setConnectionState(status === 'loading' ? 'connecting' : 'idle')
      return
    }
    let active = true
    setConnectionState('connecting')
    setConnectionError('')
    api.get<{ workspaces: SqlWorkspaceView[] }>('/api/sql/workspaces')
      .then(({ workspaces: rows }) => {
        if (!active) return
        setWorkspaces(rows)
        setWorkspaceId((current) => rows.some((item) => item.id === current) ? current : (rows[0]?.id ?? ''))
      })
      .catch((failure: unknown) => {
        if (!active) return
        setConnectionState('failed')
        setConnectionError(failure instanceof ApiError ? failure.message : 'workspace_list_failed')
      })
    return () => { active = false }
  }, [status])

  useEffect(() => {
    if (status !== 'authenticated' || !workspaceId) {
      setTables([])
      setHistory([])
      setSchemas({})
      setExpandedTables([])
      setConnectionState(status === 'loading' ? 'connecting' : 'idle')
      return
    }
    let active = true
    setConnectionState('connecting')
    setConnectionError('')
    setExecution(null)
    setExecutionError('')
    setHistory([])
    setSchemas({})
    setExpandedTables([])
    api.get<SqlTablesResponse>(`/api/sql/workspaces/${encodeURIComponent(workspaceId)}/tables`)
      .then((response) => {
        if (!active) return
        setTables(response.tables)
        setConnectionState('connected')
        setDatabaseSizeBytes(response.databaseSizeBytes)
        setDatabaseLimitBytes(response.databaseLimitBytes)
        return api.get<{ history: SqlHistoryEntry[] }>(`/api/sql/workspaces/${encodeURIComponent(workspaceId)}/history`)
          .then((historyResponse) => {
            if (active) setHistory(historyResponse.history)
          })
          .catch((failure: unknown) => {
            if (active) setConnectionError(failure instanceof ApiError ? failure.message : 'history_load_failed')
          })
      })
      .catch((failure: unknown) => {
        if (!active) return
        setConnectionState('failed')
        setConnectionError(failure instanceof ApiError ? failure.message : 'workspace_connection_failed')
        setTables([])
      })
    return () => { active = false }
  }, [status, workspaceId, workspaces])

  const createWorkspace = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const name = newWorkspaceName.trim()
    if (!name || running) return
    setRunning(true)
    setConnectionError('')
    try {
      const response = await api.post<{ workspace: SqlWorkspaceView }>('/api/sql/workspaces', { name }, 'user')
      setWorkspaces((current) => [response.workspace, ...current])
      setWorkspaceId(response.workspace.id)
      setNewWorkspaceName('')
      onToast(t('pg.workspaceCreated', { name: response.workspace.name }))
    } catch (failure) {
      setConnectionError(failure instanceof ApiError ? failure.message : 'workspace_create_failed')
      setConnectionState('failed')
    } finally {
      setRunning(false)
    }
  }

  const execute = async () => {
    if (!connected || running || !query.trim()) return
    setRunning(true)
    setExecution(null)
    setExecutionError('')
    setTab('results')
    try {
      const response = await api.post<SqlExecution>(
        `/api/sql/workspaces/${encodeURIComponent(workspaceId)}/execute`,
        { sql: query },
        'user',
      )
      setExecution(response)
      setDatabaseSizeBytes(response.databaseSizeBytes)
      setDatabaseLimitBytes(response.databaseLimitBytes)
      if (!response.historyRecorded) setExecutionError(t('pg.historyNotSaved'))
      const historyResponse = await api.get<{ history: SqlHistoryEntry[] }>(
        `/api/sql/workspaces/${encodeURIComponent(workspaceId)}/history`,
      )
      setHistory(historyResponse.history)
    } catch (failure) {
      setExecutionError(failure instanceof ApiError ? failure.message : 'sql_execution_failed')
      setTab('messages')
      const historyResponse = await api.get<{ history: SqlHistoryEntry[] }>(
        `/api/sql/workspaces/${encodeURIComponent(workspaceId)}/history`,
      ).catch(() => null)
      if (historyResponse) setHistory(historyResponse.history)
    } finally {
      setRunning(false)
    }
  }

  const toggleSchema = async (table: string) => {
    if (expandedTables.includes(table)) {
      setExpandedTables((current) => current.filter((name) => name !== table))
      return
    }
    setExpandedTables((current) => [...current, table])
    if (schemas[table]) return
    try {
      const response = await api.get<{ columns: SqlColumn[] }>(
        `/api/sql/workspaces/${encodeURIComponent(workspaceId)}/schema?table=${encodeURIComponent(table)}`,
      )
      setSchemas((current) => ({ ...current, [table]: response.columns }))
      setSchemaErrors((current) => ({ ...current, [table]: '' }))
    } catch (failure) {
      setSchemaErrors((current) => ({
        ...current,
        [table]: failure instanceof ApiError ? failure.message : 'schema_load_failed',
      }))
    }
  }

  const connectionLabel = status === 'loading' || connectionState === 'connecting'
    ? t('pg.connecting')
    : status !== 'authenticated'
      ? t(status === 'unavailable' ? 'pg.serverUnavailable' : 'pg.signInRequired')
      : connectionState === 'connected'
        ? t('pg.connected')
        : connectionState === 'failed'
          ? t('pg.connectionFailed')
          : t('pg.noDb')
  const exportName = selectedWorkspace?.name ?? t('pg.title')

  return (
    <div className="standard-page playground-page">
      <PageBar title={t('pg.title')}>
        <span className={`connection-badge ${connected ? 'is-connected' : connectionState === 'failed' ? 'is-failed' : ''}`}><i /> {connectionLabel}</span>
      </PageBar>
      <div className="playground-layout">
        <section className="playground-main surface-card" ref={editorRef}>
          <div className="query-toolbar">
            <label className="query-database" aria-label={t('pg.workspace')}>
              <Database size={15} />
              <select value={workspaceId} onChange={(event) => setWorkspaceId(event.target.value)} disabled={workspaces.length === 0}>
                {workspaces.length === 0
                  ? <option value="">{t('pg.noWorkspace')}</option>
                  : workspaces.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
              <ChevronDown size={14} />
            </label>
            <span className="sql-engine-badge">SQLite</span>
            <div className="toolbar-spacer" />
            <ExportMenu
              onToast={onToast}
              getSource={() => ({
                title: `${exportName} · ${t('pg.title')}`,
                filename: `${slugifyFilename(exportName)}-query`,
                element: editorRef.current,
              })}
            />
            <button type="button" className="button button-quiet" onClick={() => onQueryChange('')}><RefreshCw size={14} /> {t('pg.clear')}</button>
            <button type="button" className="button button-quiet" onClick={() => onQueryChange(query.trim())}><Braces size={14} /> {t('pg.format')}</button>
            <button type="button" className="button button-primary" disabled={!connected || running || !query.trim()} onClick={() => { void execute() }}>
              <Play size={14} fill="currentColor" /> {running ? t('pg.running') : t('pg.run')}
            </button>
          </div>
          {status === 'authenticated' && workspaces.length === 0 && (
            <form className="sql-workspace-create" onSubmit={(event) => { void createWorkspace(event) }}>
              <input
                value={newWorkspaceName}
                maxLength={120}
                placeholder={t('pg.workspaceName')}
                aria-label={t('pg.workspaceName')}
                onChange={(event) => setNewWorkspaceName(event.target.value)}
              />
              <button type="submit" className="button button-secondary" disabled={!newWorkspaceName.trim() || running}>
                <Plus size={14} /> {t('pg.createWorkspace')}
              </button>
            </form>
          )}
          {status === 'authenticated' && workspaces.length > 0 && (
            <form className="sql-workspace-create" onSubmit={(event) => { void createWorkspace(event) }}>
              <input
                value={newWorkspaceName}
                maxLength={120}
                placeholder={t('pg.workspaceName')}
                aria-label={t('pg.workspaceName')}
                onChange={(event) => setNewWorkspaceName(event.target.value)}
              />
              <button type="submit" className="button button-quiet" disabled={!newWorkspaceName.trim() || running}>
                <Plus size={14} /> {t('pg.createWorkspace')}
              </button>
            </form>
          )}
          <SqlSourceBar
            sql={query}
            signedInAs={user?.displayName ?? null}
            onQueryChange={onQueryChange}
            onToast={onToast}
            onOpenLibrary={onOpenLibrary}
          />
          <div className="monaco-wrap">
            <Suspense fallback={<div className="editor-loading">{t('pg.loading')}</div>}>
              <Editor
                height="100%"
                language="sql"
                theme={dark ? 'docsql-dark' : 'docsql-light'}
                beforeMount={defineEditorThemes}
                value={query}
                onChange={(value) => onQueryChange(value ?? '')}
                options={{ minimap: { enabled: false }, fontSize: 13, fontFamily: 'JetBrains Mono, Consolas, monospace', lineNumbers: 'on', scrollBeyondLastLine: false, wordWrap: 'on', padding: { top: 16 }, automaticLayout: true, renderLineHighlight: 'gutter' }}
              />
            </Suspense>
          </div>
          <div className="results-panel">
            <div className="result-tabs">
              <button type="button" className={`result-tab ${tab === 'results' ? 'active' : ''}`} onClick={() => setTab('results')}>{t('pg.results')}</button>
              <button type="button" className={`result-tab ${tab === 'messages' ? 'active' : ''}`} onClick={() => setTab('messages')}>{t('pg.messages')}</button>
              <span className="results-empty-label">
                {execution
                  ? t('pg.resultSummary', { rows: execution.rowCount, ms: execution.durationMs })
                  : executionError || (connectionError ? connectionError : t('pg.noQuery'))}
              </span>
            </div>
            {tab === 'results' && execution ? (
              <div className="sql-result-content">
                {execution.results.filter((item) => item.columns.length > 0).map((item, index) => (
                  <div className="sql-result-table-wrap" key={`${index}-${item.columns.join('|')}`}>
                    <table className="sql-result-table">
                      <thead><tr>{item.columns.map((column) => <th key={column}>{column}</th>)}</tr></thead>
                      <tbody>
                        {item.rows.map((row, rowIndex) => (
                          <tr key={rowIndex}>{item.columns.map((column) => <td key={column}>{row[column] === null ? 'NULL' : String(row[column] ?? '')}</td>)}</tr>
                        ))}
                      </tbody>
                    </table>
                    {item.truncated && <p className="sql-result-note">{t('pg.resultsTruncated')}</p>}
                  </div>
                ))}
                {execution.results.every((item) => item.columns.length === 0) && (
                  <div className="result-empty"><strong>{t('pg.statementComplete')}</strong><span>{t('pg.rowsWritten', { count: execution.results.reduce((total, item) => total + item.rowsWritten, 0) })}</span></div>
                )}
                {execution.truncated && <p className="sql-result-note">{t('pg.resultsTruncated')}</p>}
                {executionError && <p className="sql-result-warning" role="status">{executionError}</p>}
              </div>
            ) : tab === 'messages' ? (
              <div className="sql-messages">
                {executionError && <p className="sql-result-error" role="alert">{executionError}</p>}
                {connectionError && <p className="sql-result-error" role="alert">{connectionError}</p>}
                {execution && <p>{t('pg.executionMessage', { statements: execution.statementCount, ms: execution.durationMs })}</p>}
                <h3>{t('pg.history')}</h3>
                {history.length === 0 ? <p>{t('pg.historyEmpty')}</p> : history.map((item) => (
                  <button type="button" className="sql-history-item" key={item.id} onClick={() => { onQueryChange(item.sql); setTab('results') }}>
                    <span className={`sql-history-status ${item.status}`}>{item.status === 'success' ? t('pg.success') : t('pg.failed')}</span>
                    <code>{item.sql.slice(0, 100)}</code>
                    <small>{new Date(item.executed_at * 1000).toLocaleString()} · {item.duration_ms} ms</small>
                  </button>
                ))}
              </div>
            ) : execution ? null : (
              <div className="result-empty">
                <div className="result-empty-icon"><Play size={16} /></div>
                <strong>{connectionState === 'failed' ? t('pg.connectionFailed') : t('pg.emptyTitle')}</strong>
                <span>{connectionError || executionError || t(connected ? 'pg.emptyHint' : 'pg.signInOrCreate')}</span>
              </div>
            )}
          </div>
        </section>
        <aside className="explorer-card surface-card">
          <div className="explorer-head">
            <div><h2>{t('pg.explorer')}</h2><span>{t('pg.explorerSub')}</span></div>
            <button type="button" className="icon-button" aria-label={t('pg.searchSchema')} title={t('pg.searchSchema')}><Search size={16} /></button>
          </div>
          <div className="explorer-db"><Database size={15} /><strong>{selectedWorkspace?.name ?? t('pg.noWorkspace')}</strong><ChevronDown size={14} /></div>
          <div className="explorer-tree">
            {tables.map((table) => (
              <div key={table.name}>
                <button
                  type="button"
                  className="tree-item"
                  onClick={() => {
                    onQueryChange(`SELECT *\nFROM "${table.name.replace(/"/g, '""')}"\nLIMIT 100;`)
                    void toggleSchema(table.name)
                  }}
                  title={`SELECT * FROM ${table.name}`}
                >
                  <ChevronDown size={13} /><Table2 size={14} /><span>{table.name}</span>
                </button>
                {expandedTables.includes(table.name) && (
                  <div className="sql-table-columns">
                    {schemaErrors[table.name] && <span className="sql-schema-error">{schemaErrors[table.name]}</span>}
                    {(schemas[table.name] ?? []).map((column) => (
                      <span key={column.name}><code>{column.name}</code><small>{column.type || '—'}{column.pk ? ' · PK' : ''}</small></span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
          <div className="explorer-hint"><Database size={16} /><span>{connected ? t('pg.databaseSize', { used: Math.ceil(databaseSizeBytes / 1024), limit: Math.ceil(databaseLimitBytes / 1024) }) : t('pg.explorerHint')}</span></div>
        </aside>
      </div>
    </div>
  )
}
function DataSimulator({ onToast }: { onToast: (message: string) => void }) {
  const { t } = useI18n()
  const [rows, setRows] = useState('100')
  const store = useConversionStore()
  const activeProject = store.projects.find((project) => project.id === store.activeProjectId) ?? store.projects[0]
  const tables = getProjectModel(activeProject).tables
  return (
    <div className="standard-page">
      <PageBar title={t('sim.title')}>
        <span className="connection-badge"><i /> {t('sim.localPreview')}</span>
      </PageBar>
      <div className="simulator-layout">
        <section className="surface-card simulator-form">
          <div className="section-heading">
            <div><h2>{t('sim.setup')}</h2><p>{t('sim.setupSub')}</p></div>
            <div className="step-count">01 <span>/ 03</span></div>
          </div>
          <label className="form-field"><span>{t('sim.project')}</span><div className="select-wrap"><Database size={15} /><select value={activeProject.id} onChange={(event) => setActiveProject(event.target.value)}>{store.projects.map((project) => (<option key={project.id} value={project.id}>{project.name}</option>))}</select><ChevronDown size={14} /></div></label>
          <label className="form-field"><span>{t('sim.targetTable')}</span><div className="select-wrap"><Table2 size={15} /><select defaultValue={tables[0]?.name}>{tables.map((table) => (<option key={table.id} value={table.name}>{table.name}</option>))}</select><ChevronDown size={14} /></div></label>
          <label className="form-field"><span>{t('sim.records')}</span><div className="input-wrap"><input type="number" min="1" max="10000" value={rows} onChange={(event) => setRows(event.target.value)} /><span>{t('sim.rows')}</span></div><small>{t('sim.rowsHint')}</small></label>
          <div className="form-field">
            <span>{t('sim.method')}</span>
            <div className="method-choice">
              <button type="button" className="method-option selected"><Sparkles size={16} /><span><strong>{t('sim.ai')}</strong><small>{t('sim.aiSub')}</small></span><i /></button>
              <button type="button" className="method-option"><Braces size={16} /><span><strong>{t('sim.rule')}</strong><small>{t('sim.ruleSub')}</small></span><i /></button>
            </div>
          </div>
          <button type="button" className="button button-primary simulator-run" onClick={() => onToast(t('sim.runToast'))}><Play size={15} fill="currentColor" /> {t('sim.run')}</button>
        </section>
        <div className="simulator-side">
          <section className="surface-card scenario-card">
            <div className="section-heading">
              <div><h2>{t('sim.scenarios')}</h2><p>{t('sim.scenariosSub')}</p></div>
              <button type="button" className="icon-button" aria-label={t('sim.addScenario')}><Plus size={16} /></button>
            </div>
            <Scenario icon={<FlaskConical size={15} />} name={t('sim.sc1')} meta={t('sim.sc1meta')} />
            <Scenario icon={<ShieldCheck size={15} />} name={t('sim.sc2')} meta={t('sim.sc2meta')} />
            <button type="button" className="text-button scenario-create"><Plus size={14} /> {t('sim.create')}</button>
          </section>
          <section className="surface-card validation-card">
            <div className="section-heading">
              <div><h2>{t('sim.validation')}</h2><p>{t('sim.validationSub')}</p></div>
              <span className="validation-status"><CircleCheck size={14} /> {t('sim.ready')}</span>
            </div>
            <div className="validation-row"><Check size={14} /><span>{t('sim.v1')}</span><strong>5/5 {t('sim.tables')}</strong></div>
            <div className="validation-row"><Check size={14} /><span>{t('sim.v2')}</span><strong>5/5 {t('sim.tables')}</strong></div>
            <div className="validation-row"><ArrowDownRight size={14} /><span>{t('sim.v3')}</span><strong>{t('sim.previewOnly')}</strong></div>
          </section>
        </div>
      </div>
    </div>
  )
}

function Scenario({ icon, name, meta }: { icon: React.ReactNode; name: string; meta: string }) {
  return <button type="button" className="scenario-row"><span className="scenario-icon">{icon}</span><span><strong>{name}</strong><small>{meta}</small></span><ArrowRight size={14} /></button>
}
function Analyzer({ onToast }: { onToast: (message: string) => void }) {
  const { t } = useI18n()
  return (
    <div className="standard-page">
      <PageBar title={t('an.title')}>
        <button type="button" className="button button-primary" onClick={() => onToast(t('an.analyzeToast'))}><Sparkles size={15} /> {t('an.analyze')}</button>
      </PageBar>
      <div className="analysis-overview">
        <section className="health-card surface-card">
          <div className="health-ring"><strong>86</strong><span>/ 100</span></div>
          <div className="health-copy">
            <span className="eyebrow">{t('an.health')}</span>
            <h2>{t('an.lookingGood')}</h2>
            <p>{t('an.healthText')}</p>
            <span className="health-foot"><ArrowUpRight size={14} /> {t('an.healthFoot')}</span>
          </div>
        </section>
        <section className="surface-card analysis-summary">
          <div className="section-heading">
            <div><h2>{t('an.overview')}</h2><p>{t('an.overviewSub')}</p></div>
            <span className="report-date">{t('an.today')}</span>
          </div>
          <div className="analysis-stats">
            <Stat label={t('an.stat1')} value="5" icon={<Table2 size={15} />} />
            <Stat label={t('an.stat2')} value="4" icon={<GitBranch size={15} />} />
            <Stat label={t('an.stat3')} value="3" icon={<Sparkles size={15} />} />
          </div>
          <div className="analysis-bar"><span style={{ width: '86%' }} /></div>
          <div className="analysis-bar-label"><span>{t('an.quality')}</span><strong>86%</strong></div>
        </section>
      </div>
      <div className="analysis-columns">
        <section className="surface-card analysis-section">
          <div className="section-heading">
            <div><h2>{t('an.normalization')}</h2><p>{t('an.normSub')}</p></div>
            <span className="status-pill status-good"><Check size={13} /> {t('an.healthy')}</span>
          </div>
          <AnalysisRow title={t('an.nf1')} detail={t('an.nf1d')} />
          <AnalysisRow title={t('an.nf2')} detail={t('an.nf2d')} />
          <AnalysisRow title={t('an.nf3')} detail={t('an.nf3d')} warning />
        </section>
        <section className="surface-card analysis-section">
          <div className="section-heading">
            <div><h2>{t('an.perf')}</h2><p>{t('an.perfSub')}</p></div>
            <span className="count-badge">2</span>
          </div>
          <div className="suggestion-row"><span className="suggestion-rank">01</span><div><strong>{t('an.s1')}</strong><p>{t('an.s1d')}</p></div><span className="impact-tag">{t('an.medium')}</span></div>
          <div className="suggestion-row"><span className="suggestion-rank">02</span><div><strong>{t('an.s2')}</strong><p>{t('an.s2d')}</p></div><span className="impact-tag impact-low">{t('an.low')}</span></div>
          <button type="button" className="button button-secondary preview-sql" onClick={() => onToast(t('an.previewToast'))}><Code2 size={14} /> {t('an.previewSql')}</button>
        </section>
      </div>
      <div className="demo-note"><span className="info-dot" /> {t('an.demoNote')}</div>
    </div>
  )
}

function Stat({ label, value, icon }: { label: string; value: string; icon: React.ReactNode }) {
  return <div className="analysis-stat"><span className="analysis-stat-icon">{icon}</span><span>{label}</span><strong>{value}</strong></div>
}

function AnalysisRow({ title, detail, warning = false }: { title: string; detail: string; warning?: boolean }) {
  return <div className="analysis-row"><span className={`analysis-check ${warning ? 'analysis-warning' : ''}`}>{warning ? <ArrowUpRight size={13} /> : <Check size={13} />}</span><div><strong>{title}</strong><span>{detail}</span></div></div>
}
function Documentation({ onToast }: { onToast: (message: string) => void }) {
  const { t } = useI18n()
  const store = useConversionStore()
  const activeProject = store.projects.find((project) => project.id === store.activeProjectId) ?? store.projects[0]
  const model = getProjectModel(activeProject)
  const contentRef = useRef<HTMLDivElement>(null)
  const tables = model.tables
  const relations = model.tables.flatMap((table) =>
    table.foreignKeys.map((fk) => `${fk.refTable} → ${table.name} (${fk.columns.join(', ')})`),
  )
  return (
    <div className="standard-page">
      <PageBar title={t('docs.title')}>
        <ExportMenu
          variant="solid"
          onToast={onToast}
          getSource={() => ({
            title: `${activeProject.name} · ${t('docs.title')}`,
            filename: `${slugifyFilename(activeProject.name)}-docs`,
            element: contentRef.current,
          })}
        />
      </PageBar>
      <div className="docs-layout">
        <nav className="docs-nav surface-card">
          <span className="eyebrow">{t('docs.onThisPage')}</span>
          <a className="docs-link docs-link-active" href="#overview"><BookOpen size={15} /> {t('docs.lOverview')}</a>
          <a className="docs-link" href="#tables"><Table2 size={15} /> {t('docs.lTables')} <span>{tables.length}</span></a>
          <a className="docs-link" href="#relationships"><GitBranch size={15} /> {t('docs.lRelationships')} <span>{relations.length}</span></a>
          <a className="docs-link" href="#analysis"><Sparkles size={15} /> {t('docs.lAnalysis')}</a>
          <a className="docs-link" href="#tests"><CircleCheck size={15} /> {t('docs.lTests')}</a>
        </nav>
        <div className="docs-content surface-card" ref={contentRef}>
          <div className="docs-titlebar">
            <div className="docs-file-icon"><FileText size={17} /></div>
            <div><h2>{activeProject.name}</h2><span>{DBMS_INFO[activeProject.dbms].label} · {t('dz.version')} v{getProjectCurrentVersion(activeProject).number}</span></div>
          </div>
          <section id="overview" className="docs-section">
            <span className="eyebrow">{t('docs.overviewEyebrow')}</span>
            <h3>{t('docs.about')}</h3>
            <p>{activeProject.description || t('pr.createDescriptionPlaceholder')}</p>
            <div className="docs-callout"><Gauge size={16} /><span><strong>{t('db.m2')}</strong><br />{t('dz.summary', { tables: tables.length, relations: relations.length })}</span></div>
          </section>
          <section id="tables" className="docs-section">
            <span className="eyebrow">{t('docs.tablesEyebrow')}</span>
            <h3>{t('docs.tablesTitle')}</h3>
            <div className="docs-table">
              {tables.map((table) => (
                <div className="docs-table-row" key={table.id}>
                  <Table2 size={14} /><strong>{table.name}</strong><span>{table.description || table.columns.map((column) => column.name).join(', ')}</span><small>{t('docs.cols', { count: table.columns.length })}</small>
                </div>
              ))}
            </div>
          </section>
          <section id="relationships" className="docs-section">
            <span className="eyebrow">{t('docs.relEyebrow')}</span>
            <h3>{t('docs.relTitle')}</h3>
            {relations.length === 0 ? (
              <p>{t('docs.relText')}</p>
            ) : (
              <ul className="docs-rel-list">
                {relations.map((line) => (
                  <li key={line}><GitBranch size={13} /> <code>{line}</code></li>
                ))}
              </ul>
            )}
          </section>
          <section id="analysis" className="docs-section">
            <span className="eyebrow">{t('docs.aiEyebrow')}</span>
            <h3>{t('docs.aiTitle')}</h3>
            <p>{t('docs.aiText')}</p>
          </section>
          <section id="tests" className="docs-section docs-section-last">
            <span className="eyebrow">{t('docs.testsEyebrow')}</span>
            <h3>{t('docs.testsTitle')}</h3>
            <p><Check size={14} /> {t('docs.testsText')}</p>
          </section>
        </div>
      </div>
    </div>
  )
}

/** Thanh tiêu đề trang gọn: tên chức năng + công cụ. Không khẩu hiệu, không mô tả dài. */
function PageBar({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="page-bar">
      <div className="page-bar-title">
        <h1>{title}</h1>
      </div>
      {children && <div className="page-bar-tools">{children}</div>}
    </div>
  )
}
