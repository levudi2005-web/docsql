import { useCallback, useMemo, useState, type FormEvent } from 'react'
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  Clock3,
  Code2,
  Copy,
  Database,
  Eye,
  FileCode2,
  FileUp,
  History,
  Info,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react'
import { AdvisorPanel } from './AdvisorPanel'
import { MiniDiagram } from './MiniDiagram'
import { useI18n, type TranslationKey } from '../i18n'
import { api } from '../lib/api'
import { DBMS_INFO, DBMS_ORDER, type DbmsId } from '../model/dbms'
import { finalizeModel, normalizeParsedModel } from '../model/normalizer'
import { detectDbms, parseSql } from '../model/parser'
import {
  createProject,
  getProjectCurrentVersion,
  recordConversion,
  restoreProjectVersion,
  setActiveProject,
  useConversionStore,
  type DbProject,
  type ProjectVersion,
  type StoredConversion,
} from '../model/projectStore'
import { convertModel } from '../model/transformer'
import { parseCanonical } from '../model/typeMapper'
import {
  CLASSIFICATION_ORDER,
  type Classification,
  type ComparisonSummary,
  type ConversionResult,
  type ConversionScope,
  type ReportItem,
  type UnifiedDatabaseModel,
} from '../model/types'
import { cloneModel } from '../model/utils'

type ConverterPageProps = {
  onToast: (message: string) => void
  onOpenDesigner: (projectId: string) => void
}

type PreviewTab = 'overview' | 'diagrams' | 'changes' | 'sql' | 'ai'
type FilterClass = Classification | 'all'
type ScopeInfo = { label: TranslationKey; desc: TranslationKey }

const SCOPES: ConversionScope[] = ['sql', 'schema', 'model', 'project']
const SCOPE_KEYS: Record<ConversionScope, ScopeInfo> = {
  sql: { label: 'conv.scope.sql', desc: 'conv.scope.sql.desc' },
  schema: { label: 'conv.scope.schema', desc: 'conv.scope.schema.desc' },
  model: { label: 'conv.scope.model', desc: 'conv.scope.model.desc' },
  project: { label: 'conv.scope.project', desc: 'conv.scope.project.desc' },
}
const CLASS_KEYS: Record<Classification, TranslationKey> = {
  compatible: 'conv.class.compatible',
  auto: 'conv.class.auto',
  modified: 'conv.class.modified',
  unsupported: 'conv.class.unsupported',
  manual: 'conv.class.manual',
}
const TABS: Array<{ id: PreviewTab; key: TranslationKey }> = [
  { id: 'overview', key: 'conv.tab.overview' },
  { id: 'diagrams', key: 'conv.tab.diagrams' },
  { id: 'changes', key: 'conv.tab.changes' },
  { id: 'sql', key: 'conv.tab.sql' },
  { id: 'ai', key: 'conv.tab.ai' },
]

function formatDate(iso: string, lang: 'vi' | 'en'): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString(lang === 'vi' ? 'vi-VN' : 'en-US', { dateStyle: 'short', timeStyle: 'short' })
}

function prepareSourceModel(version: ProjectVersion, sourceDbms: DbmsId): UnifiedDatabaseModel {
  const model = cloneModel(version.model)
  model.dbms = sourceDbms
  if (sourceDbms !== version.dbms) {
    model.tables = model.tables.map((table) => ({
      ...table,
      columns: table.columns.map((column) => ({
        ...column,
        canonicalType: parseCanonical(column.originalType ?? column.dataType, sourceDbms),
      })),
    }))
    return finalizeModel(model, { derive: true, preserveBusinessRules: true })
  }
  return model
}

export function ConverterPage({ onToast, onOpenDesigner }: ConverterPageProps) {
  const { t, lang } = useI18n()
  const store = useConversionStore()
  const projects = store.projects
  const fallbackProject = projects.find((project) => project.id === store.activeProjectId) ?? projects[0]

  const [sourceProjectId, setSourceProjectId] = useState(fallbackProject.id)
  const [sourceVersionId, setSourceVersionId] = useState(getProjectCurrentVersion(fallbackProject).id)
  const [sourceDbms, setSourceDbms] = useState<DbmsId>(fallbackProject.dbms)
  const [targetDbms, setTargetDbms] = useState<DbmsId>(fallbackProject.dbms === 'mysql' ? 'postgresql' : 'mysql')
  const [scope, setScope] = useState<ConversionScope>('model')
  const [targetName, setTargetName] = useState('')
  const [targetNameTouched, setTargetNameTouched] = useState(false)
  const [preview, setPreview] = useState<ConversionResult | null>(null)
  const [previewTab, setPreviewTab] = useState<PreviewTab>('overview')
  const [classFilter, setClassFilter] = useState<FilterClass>('all')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [created, setCreated] = useState<{ projectId: string; versionId: string } | null>(null)
  const [versionProjectId, setVersionProjectId] = useState(fallbackProject.id)

  const sourceProject = projects.find((project) => project.id === sourceProjectId) ?? fallbackProject
  const sourceVersion = sourceProject.versions.find((version) => version.id === sourceVersionId)
    ?? getProjectCurrentVersion(sourceProject)
  const sourceModel = useMemo(
    () => prepareSourceModel(sourceVersion, sourceDbms),
    [sourceVersion, sourceDbms],
  )
  const effectiveTargetName = targetNameTouched
    ? targetName
    : `${sourceProject.name} → ${DBMS_INFO[targetDbms].label}`
  const versionProject = projects.find((project) => project.id === versionProjectId) ?? sourceProject

  const clearPreview = useCallback(() => {
    setPreview(null)
    setCreated(null)
    setPreviewTab('overview')
    setClassFilter('all')
  }, [])

  const handleSourceProjectChange = (projectId: string) => {
    const next = projects.find((project) => project.id === projectId)
    if (!next) return
    setSourceProjectId(next.id)
    setSourceVersionId(getProjectCurrentVersion(next).id)
    setSourceDbms(next.dbms)
    setVersionProjectId(next.id)
    setTargetName('')
    setTargetNameTouched(false)
    clearPreview()
  }

  const handleSourceVersionChange = (versionId: string) => {
    const version = sourceProject.versions.find((item) => item.id === versionId)
    setSourceVersionId(versionId)
    if (version) setSourceDbms(version.dbms)
    clearPreview()
  }

  const handleSourceDbmsChange = (dbms: DbmsId) => {
    setSourceDbms(dbms)
    clearPreview()
  }

  const handleTargetDbmsChange = (dbms: DbmsId) => {
    setTargetDbms(dbms)
    clearPreview()
  }

  const handleSwap = () => {
    setSourceDbms(targetDbms)
    setTargetDbms(sourceDbms)
    clearPreview()
  }

  const handleTargetNameChange = (value: string) => {
    setTargetName(value)
    setTargetNameTouched(true)
    clearPreview()
  }

  const handleScopeChange = (value: ConversionScope) => {
    setScope(value)
    clearPreview()
  }

  const handleReset = () => {
    setScope('model')
    setTargetName('')
    setTargetNameTouched(false)
    clearPreview()
  }

  const handleImported = (project: DbProject, count: number) => {
    setSourceProjectId(project.id)
    setSourceVersionId(getProjectCurrentVersion(project).id)
    setSourceDbms(project.dbms)
    setVersionProjectId(project.id)
    setTargetName('')
    setTargetNameTouched(false)
    clearPreview()
    setImportOpen(false)
    onToast(t('conv.importSuccess', { name: project.name, count }))
  }

  const runPreview = () => {
    const name = effectiveTargetName.trim()
    if (!name) {
      onToast(t('conv.targetRequired'))
      return
    }
    try {
      const result = convertModel(sourceModel, targetDbms, {
        lang,
        scope,
        targetName: name,
        sourceProjectId: sourceProject.id,
        sourceVersionId: sourceVersion.id,
      })
      setPreview(result)
      setCreated(null)
      setPreviewTab('overview')
      setClassFilter('all')
      // Đếm lượt chuyển đổi cho trang quản trị DBMS — chỉ ghi khi đã đăng nhập,
      // lỗi mạng bị bỏ qua để không ảnh hưởng tới luồng chuyển đổi cục bộ.
      void api.post('/api/telemetry/conversion', { from: sourceProject.dbms, to: targetDbms }, 'user').catch(() => {})
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error))
    }
  }

  const confirmCreate = () => {
    if (!preview || created) return
    try {
      const result = preview
      const createdResult = createProject({
        name: result.targetName,
        dbms: result.targetDbms,
        model: result.targetModel,
        origin: 'conversion',
        label: `Converted from ${result.sourceModel.name} (${DBMS_INFO[result.sourceDbms].label})`,
        note: `Converted to ${DBMS_INFO[result.targetDbms].label} · scope: ${scopeKeyLabel(result.scope, lang)}`,
        sourceProjectId: result.sourceProjectId,
        sourceVersionId: result.sourceVersionId,
        conversionId: result.id,
        activate: false,
      })
      recordConversion({
        id: result.id,
        createdAt: result.createdAt,
        sourceProjectId: result.sourceProjectId,
        sourceVersionId: result.sourceVersionId,
        sourceName: result.sourceModel.name,
        sourceDbms: result.sourceDbms,
        targetProjectId: createdResult.project.id,
        targetVersionId: createdResult.version.id,
        targetDbms: result.targetDbms,
        targetName: createdResult.project.name,
        scope: result.scope,
        counts: result.counts,
        validationValid: result.validation.valid,
        summary: result.aiSummary,
        sourceModel: result.sourceModel,
        targetModel: createdResult.version.model,
        sourceSql: result.sourceSql,
        targetSql: createdResult.version.sql,
      })
      setConfirmOpen(false)
      setCreated({ projectId: createdResult.project.id, versionId: createdResult.version.id })
      setVersionProjectId(createdResult.project.id)
      onToast(t('conv.createdText', {
        name: createdResult.project.name,
        dbms: DBMS_INFO[result.targetDbms].label,
      }))
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error))
    }
  }

  const openProjectInDesigner = (projectId: string) => {
    setActiveProject(projectId)
    onOpenDesigner(projectId)
  }

  const reopenConversion = (record: StoredConversion) => {
    try {
      const result = convertModel(record.sourceModel, record.targetDbms, {
        lang,
        scope: record.scope,
        targetName: record.targetName,
        sourceProjectId: record.sourceProjectId,
        sourceVersionId: record.sourceVersionId,
        createdAt: record.createdAt,
      })
      setPreview(result)
      setPreviewTab('overview')
      setClassFilter('all')
      setCreated(null)
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error))
    }
  }

  const handleRestoreVersion = (project: DbProject, version: ProjectVersion) => {
    const restored = restoreProjectVersion(project.id, version.id)
    if (!restored) return
    if (project.id === sourceProject.id) setSourceVersionId(restored.id)
    clearPreview()
    onToast(t('conv.versionRestored', { number: version.number }))
  }

  const handleUseVersionAsSource = (project: DbProject, version: ProjectVersion) => {
    setSourceProjectId(project.id)
    setSourceVersionId(version.id)
    setSourceDbms(version.dbms)
    setVersionProjectId(project.id)
    setTargetName('')
    setTargetNameTouched(false)
    clearPreview()
  }

  const scopeLabel = t(SCOPE_KEYS[preview?.scope ?? scope].label)

  return (
    <div className="standard-page converter-page">
      <div className="converter-hero">
        <div>
          <span className="eyebrow">{t('conv.eyebrow')}</span>
          <h1>{t('conv.title')}</h1>
          <p>{t('conv.subtitle')}</p>
        </div>
        <div className="converter-hero-actions">
          <button type="button" className="button button-secondary" onClick={() => setImportOpen(true)}>
            <FileUp size={15} /> {t('conv.importSql')}
          </button>
        </div>
      </div>

      <div className="converter-layout">
        <section className="converter-config-card">
          <div className="converter-card-head">
            <div>
              <span className="eyebrow">{t('conv.config')}</span>
              <h2>{t('conv.sourceProject')} → {t('conv.targetDbms')}</h2>
            </div>
            <button type="button" className="text-button" onClick={handleReset}>
              <RefreshCw size={13} /> {t('conv.reset')}
            </button>
          </div>

          <div className="converter-form-grid">
            <label className="form-field">
              <span>{t('conv.sourceProject')}</span>
              <div className="select-wrap">
                <Database size={15} />
                <select value={sourceProject.id} onChange={(event) => handleSourceProjectChange(event.target.value)}>
                  {projects.map((project) => (
                    <option key={project.id} value={project.id}>{project.name}</option>
                  ))}
                </select>
                <ChevronDown size={14} />
              </div>
            </label>
            <label className="form-field">
              <span>{t('conv.sourceVersion')}</span>
              <div className="select-wrap">
                <History size={15} />
                <select value={sourceVersion.id} onChange={(event) => handleSourceVersionChange(event.target.value)}>
                  {[...sourceProject.versions].reverse().map((version) => (
                    <option key={version.id} value={version.id}>
                      v{version.number} · {version.label}{version.id === getProjectCurrentVersion(sourceProject).id ? ` (${t('conv.versionCurrent')})` : ''}
                    </option>
                  ))}
                </select>
                <ChevronDown size={14} />
              </div>
            </label>
          </div>

          <div className="converter-source-meta">
            <span>{t('conv.projectMeta', {
              dbms: DBMS_INFO[sourceDbms].label,
              tables: sourceModel.tables.length,
              version: sourceVersion.number,
            })}</span>
            <span>{sourceProject.versions.length} · {t('conv.versions')}</span>
          </div>

          <div className="dbms-switch-row">
            <div className="dbms-pick-card">
              <label htmlFor="conv-source-dbms">{t('conv.sourceDbms')}</label>
              <div className="select-wrap">
                <span className={`dbms-dot dbms-dot-${sourceDbms}`} />
                <select id="conv-source-dbms" value={sourceDbms} onChange={(event) => handleSourceDbmsChange(event.target.value as DbmsId)}>
                  {DBMS_ORDER.map((id) => <option key={id} value={id}>{DBMS_INFO[id].label}</option>)}
                </select>
                <ChevronDown size={14} />
              </div>
              <small>{DBMS_INFO[sourceDbms].notes[lang]}</small>
            </div>
            <button type="button" className="swap-button" onClick={handleSwap} title={t('conv.swap')} aria-label={t('conv.swap')}>
              <ArrowLeftRight size={17} />
            </button>
            <div className="dbms-pick-card dbms-pick-target">
              <label htmlFor="conv-target-dbms">{t('conv.targetDbms')}</label>
              <div className="select-wrap">
                <span className={`dbms-dot dbms-dot-${targetDbms}`} />
                <select id="conv-target-dbms" value={targetDbms} onChange={(event) => handleTargetDbmsChange(event.target.value as DbmsId)}>
                  {DBMS_ORDER.map((id) => <option key={id} value={id}>{DBMS_INFO[id].label}</option>)}
                </select>
                <ChevronDown size={14} />
              </div>
              <small>{DBMS_INFO[targetDbms].notes[lang]}</small>
            </div>
          </div>

          {sourceDbms === targetDbms && (
            <div className="inline-notice"><Info size={14} /> {t('conv.sameDbms')}</div>
          )}

          <label className="form-field">
            <span>{t('conv.targetName')}</span>
            <div className="input-wrap">
              <FileCode2 size={15} />
              <input
                value={effectiveTargetName}
                placeholder={t('conv.targetNamePlaceholder')}
                onChange={(event) => handleTargetNameChange(event.target.value)}
              />
            </div>
          </label>

          <div className="scope-block">
            <span className="field-label">{t('conv.scope')}</span>
            <div className="scope-grid">
              {SCOPES.map((item) => (
                <button
                  key={item}
                  type="button"
                  className={`scope-option ${scope === item ? 'scope-option-active' : ''}`}
                  onClick={() => handleScopeChange(item)}
                >
                  <span className="scope-radio"><i /></span>
                  <span className="scope-copy">
                    <strong>{t(SCOPE_KEYS[item].label)}{item === 'model' && <em> · default</em>}</strong>
                    <small>{t(SCOPE_KEYS[item].desc)}</small>
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div className="converter-config-actions">
            <button type="button" className="button button-primary button-wide" onClick={runPreview}>
              <Sparkles size={15} /> {t('conv.preview')}
            </button>
            <span className="converter-config-hint">
              <ShieldCheck size={13} /> {t('conv.previewHint')}
            </span>
          </div>
        </section>

        <aside className="converter-side">
          <VersionsPanel
            projects={projects}
            project={versionProject}
            sourceProjectId={sourceProject.id}
            sourceVersionId={sourceVersion.id}
            onProjectChange={setVersionProjectId}
            onRestore={handleRestoreVersion}
            onUseAsSource={handleUseVersionAsSource}
          />
          <HistoryPanel
            conversions={store.conversions}
            onReopen={reopenConversion}
            onOpenTarget={openProjectInDesigner}
          />
        </aside>
      </div>

      {!preview && (
        <section className="converter-empty-preview">
          <div className="converter-empty-icon"><Sparkles size={20} /></div>
          <div>
            <h3>{t('conv.previewTitle')}</h3>
            <p>{t('conv.emptyPreview')}</p>
          </div>
        </section>
      )}

      {preview && (
        <section className="converter-preview" aria-label={t('conv.previewTitle')}>
          {created && (
            <div className="converter-created-banner">
              <span className="created-icon"><Check size={16} /></span>
              <div className="created-copy">
                <strong>{t('conv.createdTitle')}</strong>
                <p>{t('conv.createdText', {
                  name: projects.find((project) => project.id === created.projectId)?.name ?? preview.targetName,
                  dbms: DBMS_INFO[preview.targetDbms].label,
                })}</p>
              </div>
              <div className="created-actions">
                <button type="button" className="button button-primary" onClick={() => openProjectInDesigner(created.projectId)}>
                  <ArrowUpRight size={15} /> {t('conv.openTarget')}
                </button>
              </div>
            </div>
          )}

          <div className="preview-heading">
            <div>
              <span className="eyebrow">{t('conv.previewTitle')}</span>
              <h2>{t('conv.previewContext', {
                source: DBMS_INFO[preview.sourceDbms].label,
                target: DBMS_INFO[preview.targetDbms].label,
                scope: scopeLabel,
              })}</h2>
              <p className="preview-target-name">{preview.targetName}</p>
            </div>
            <div className="preview-heading-actions">
              {created ? (
                <button type="button" className="button button-secondary" onClick={() => openProjectInDesigner(created.projectId)}>
                  <ArrowUpRight size={15} /> {t('conv.openTarget')}
                </button>
              ) : (
                <button type="button" className="button button-primary" onClick={() => setConfirmOpen(true)}>
                  <Save size={15} /> {t('conv.confirmCreate')}
                </button>
              )}
            </div>
          </div>
          <div className="preview-hint"><Info size={14} /> {t('conv.previewHint')}</div>

          <div className="preview-tabs" role="tablist" aria-label={t('conv.previewTitle')}>
            {TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={previewTab === tab.id}
                className={`preview-tab ${previewTab === tab.id ? 'preview-tab-active' : ''}`}
                onClick={() => setPreviewTab(tab.id)}
              >
                {t(tab.key)}
                {tab.id === 'changes' && <span className="tab-count">{preview.items.length}</span>}
                {tab.id === 'sql' && (
                  <span className={`tab-dot ${preview.validation.valid ? 'tab-dot-ok' : 'tab-dot-error'}`} />
                )}
              </button>
            ))}
          </div>

          {previewTab === 'overview' && <OverviewTab result={preview} />}
          {previewTab === 'diagrams' && <DiagramsTab result={preview} />}
          {previewTab === 'changes' && (
            <ChangesTab
              result={preview}
              filter={classFilter}
              onFilterChange={setClassFilter}
            />
          )}
          {previewTab === 'sql' && <SqlTab result={preview} onToast={onToast} />}
          {previewTab === 'ai' && <AdvisorPanel result={preview} />}
        </section>
      )}

      {confirmOpen && preview && !created && (
        <ConfirmDialog
          result={preview}
          onCancel={() => setConfirmOpen(false)}
          onConfirm={confirmCreate}
        />
      )}
      {importOpen && (
        <ImportSqlModal
          onClose={() => setImportOpen(false)}
          onCreated={handleImported}
          onToast={onToast}
        />
      )}
    </div>
  )
}

function scopeKeyLabel(scope: ConversionScope, lang: 'vi' | 'en'): string {
  if (lang === 'vi') {
    if (scope === 'sql') return 'Chỉ SQL'
    if (scope === 'schema') return 'Chỉ lược đồ'
    if (scope === 'model') return 'Toàn bộ mô hình CSDL'
    return 'Toàn bộ dự án'
  }
  if (scope === 'sql') return 'SQL only'
  if (scope === 'schema') return 'Schema only'
  if (scope === 'model') return 'Complete database model'
  return 'Complete project'
}

function ClassificationBadge({ value }: { value: Classification }) {
  const { t } = useI18n()
  return <span className={`classification-badge class-${value}`}>{t(CLASS_KEYS[value])}</span>
}

function ReportItemCard({ item, compact = false }: { item: ReportItem; compact?: boolean }) {
  const { t } = useI18n()
  return (
    <article className={`report-item report-item-${item.classification} ${compact ? 'report-item-compact' : ''}`}>
      <div className="report-item-head">
        <ClassificationBadge value={item.classification} />
        <strong>{item.title}</strong>
        {item.location && <code className="report-location">{item.location}</code>}
      </div>
      <p>{item.detail}</p>
      {(item.before || item.after) && (
        <div className="report-before-after">
          {item.before && <div><span>{t('conv.source')}</span><code>{item.before}</code></div>}
          {item.after && <div><span>{t('conv.target')}</span><code>{item.after}</code></div>}
        </div>
      )}
      {item.suggestion && (
        <p className="report-suggestion"><Sparkles size={12} /> {item.suggestion}</p>
      )}
    </article>
  )
}

function OverviewTab({ result }: { result: ConversionResult }) {
  const { t, lang } = useI18n()
  return (
    <div className="conv-overview">
      <div className="conv-class-grid">
        {CLASSIFICATION_ORDER.map((classification) => (
          <div className={`conv-class-card class-card-${classification}`} key={classification}>
            <span className="conv-class-dot" />
            <strong>{result.counts[classification]}</strong>
            <span>{t(CLASS_KEYS[classification])}</span>
          </div>
        ))}
      </div>

      <div className="conv-dbms-compare">
        {([['source', result.sourceDbms], ['target', result.targetDbms]] as const).map(([side, dbms]) => (
          <div className={`conv-dbms-card conv-dbms-${side}`} key={side}>
            <span className="conv-dbms-side">{side === 'source' ? t('conv.source') : t('conv.target')}</span>
            <div className="conv-dbms-title">
              <span className={`dbms-dot dbms-dot-${dbms}`} />
              <strong>{DBMS_INFO[dbms].label}</strong>
            </div>
            <p>{DBMS_INFO[dbms].notes[lang]}</p>
          </div>
        ))}
      </div>

      <div className="conv-panel">
        <h3><Sparkles size={15} /> {t('conv.aiSummary')}</h3>
        <ul className="ai-summary-list">
          {result.aiSummary.map((line, index) => <li key={index}>{line}</li>)}
        </ul>
      </div>

      <div className="conv-panel">
        <h3>
          <AlertTriangle size={15} /> {t('conv.unsupportedFeatures')}
          <span className="count-badge">{result.unsupportedFeatures.length}</span>
        </h3>
        {result.unsupportedFeatures.length > 0 ? (
          <div className="report-list">
            {result.unsupportedFeatures.map((item) => <ReportItemCard item={item} compact key={item.id} />)}
          </div>
        ) : (
          <p className="muted-copy">{t('conv.noCategoryItems')}</p>
        )}
      </div>
    </div>
  )
}

function DiagramsTab({ result }: { result: ConversionResult }) {
  const { t } = useI18n()
  const blocks: Array<{
    key: string
    title: TranslationKey
    view: 'mcd' | 'mld' | 'mpd'
    summary: ComparisonSummary
    included: boolean
  }> = [
    { key: 'mcd', title: 'conv.mcdSummary', view: 'mcd', summary: result.mcd, included: result.engineScope.includesMcd },
    { key: 'mld', title: 'conv.mldSummary', view: 'mld', summary: result.mld, included: result.engineScope.includesMld },
    { key: 'mpd', title: 'conv.mpdSummary', view: 'mpd', summary: result.mpd, included: result.engineScope.includesMpd },
  ]
  return (
    <div className="conv-diagrams">
      {blocks.map((block) => (
        <section className="diagram-compare-block" key={block.key}>
          <div className="diagram-compare-head">
            <div>
              <h3>{t(block.title)}</h3>
              <span className="diagram-compare-sub">
                {block.summary.unchanged.length} · {t('conv.changeCount', { count: block.summary.changes.length })}
              </span>
            </div>
            {!block.included && <span className="excluded-pill">{t('conv.sectionExcluded')}</span>}
          </div>
          {!block.included ? (
            <p className="muted-copy">{t('conv.sectionExcluded')}</p>
          ) : (
            <>
              <div className="diagram-compare-grid">
                <div className="diagram-column">
                  <div className="diagram-column-label">
                    <span className="side-dot side-dot-source" /> {t('conv.source')} · {DBMS_INFO[result.sourceDbms].label}
                  </div>
                  <MiniDiagram model={result.sourceModel} view={block.view} />
                </div>
                <div className="diagram-column">
                  <div className="diagram-column-label">
                    <span className="side-dot side-dot-target" /> {t('conv.target')} · {DBMS_INFO[result.targetDbms].label}
                  </div>
                  <MiniDiagram model={result.targetModel} view={block.view} />
                </div>
              </div>
              <div className="compare-notes">
                {block.summary.unchanged.map((line, index) => (
                  <span className="compare-note compare-note-ok" key={`${block.key}_ok_${index}`}>
                    <Check size={12} /> {line}
                  </span>
                ))}
                {block.summary.changes.map((item) => <ReportItemCard item={item} compact key={item.id} />)}
              </div>
            </>
          )}
        </section>
      ))}
    </div>
  )
}

function ChangesTab({ result, filter, onFilterChange }: {
  result: ConversionResult
  filter: FilterClass
  onFilterChange: (value: FilterClass) => void
}) {
  const { t } = useI18n()
  const matches = (classification: Classification) => filter === 'all' || filter === classification
  const items = result.items.filter((item) => matches(item.classification))
  const mappings = result.datatypeMappings.filter((mapping) => matches(mapping.classification))
  const relationships = result.relationshipChanges.filter((change) => matches(change.classification))

  return (
    <div className="conv-changes">
      <div className="filter-chips">
        <button
          type="button"
          className={`filter-chip ${filter === 'all' ? 'filter-chip-active' : ''}`}
          onClick={() => onFilterChange('all')}
        >
          {t('conv.filterAll')} <span>{result.items.length}</span>
        </button>
        {CLASSIFICATION_ORDER.map((classification) => (
          <button
            key={classification}
            type="button"
            className={`filter-chip filter-chip-${classification} ${filter === classification ? 'filter-chip-active' : ''}`}
            onClick={() => onFilterChange(classification)}
          >
            <i /> {t(CLASS_KEYS[classification])} <span>{result.counts[classification]}</span>
          </button>
        ))}
      </div>

      <section className="conv-panel">
        <h3>
          <Database size={15} /> {t('conv.datatypeMappings')}
          <span className="count-badge">{mappings.length}</span>
        </h3>
        {mappings.length > 0 ? (
          <div className="mapping-table-wrap">
            <table className="mapping-table">
              <thead>
                <tr>
                  <th>{t('conv.mapping.table')}</th>
                  <th>{t('conv.mapping.column')}</th>
                  <th>{t('conv.mapping.source')}</th>
                  <th>{t('conv.mapping.target')}</th>
                  <th>{t('conv.summary')}</th>
                  <th>{t('conv.mapping.note')}</th>
                </tr>
              </thead>
              <tbody>
                {mappings.map((mapping) => (
                  <tr key={mapping.id}>
                    <td><code>{mapping.table}</code></td>
                    <td><strong>{mapping.column}</strong></td>
                    <td><code className="type-before">{mapping.sourceType}</code></td>
                    <td><code className="type-after">{mapping.targetType}</code></td>
                    <td><ClassificationBadge value={mapping.classification} /></td>
                    <td className="mapping-note">{mapping.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted-copy">{t('conv.noCategoryItems')}</p>
        )}
      </section>

      <section className="conv-panel">
        <h3>
          <ArrowLeftRight size={15} /> {t('conv.relationshipChanges')}
          <span className="count-badge">{relationships.length}</span>
        </h3>
        {relationships.length > 0 ? (
          <div className="relationship-change-list">
            {relationships.map((change) => (
              <article className="relationship-change" key={change.id}>
                <div className="relationship-change-head">
                  <ClassificationBadge value={change.classification} />
                  <strong>{change.name}</strong>
                  <span className="cardinality-badge">{change.cardinality}</span>
                </div>
                <div className="rel-before-after">
                  <div><span>{t('conv.rel.before')}</span><code>{change.before}</code></div>
                  <ArrowRight size={14} />
                  <div><span>{t('conv.rel.after')}</span><code>{change.after}</code></div>
                </div>
                <p>{change.note}</p>
              </article>
            ))}
          </div>
        ) : (
          <p className="muted-copy">{t('conv.noCategoryItems')}</p>
        )}
      </section>

      <section className="conv-panel">
        <h3>
          <Code2 size={15} /> {t('conv.reportItems')}
          <span className="count-badge">{items.length}</span>
        </h3>
        {items.length > 0 ? (
          <div className="report-list">
            {items.map((item) => <ReportItemCard item={item} key={item.id} />)}
          </div>
        ) : (
          <p className="muted-copy">{t('conv.noCategoryItems')}</p>
        )}
      </section>
    </div>
  )
}

function SqlTab({ result, onToast }: { result: ConversionResult; onToast: (message: string) => void }) {
  const { t } = useI18n()
  const copyText = async (text: string, message: string) => {
    try {
      if (!navigator.clipboard) throw new Error(t('toast.clipboardUnavailable'))
      await navigator.clipboard.writeText(text)
      onToast(message)
    } catch (error) {
      onToast(error instanceof Error ? error.message : t('toast.couldNotCopy'))
    }
  }
  const changedLines = result.sqlDiff.filter((line) => line.type !== 'same').length
  return (
    <div className="conv-sql">
      <div className={`validation-banner ${result.validation.valid ? 'is-valid' : 'is-invalid'}`}>
        <div className="validation-banner-head">
          <span className="validation-banner-icon">
            {result.validation.valid ? <ShieldCheck size={18} /> : <AlertTriangle size={18} />}
          </span>
          <div>
            <strong>{result.validation.valid ? t('conv.validationValid') : t('conv.validationInvalid')}</strong>
            <span>
              {t('conv.validationTables', {
                tables: result.validation.parsedTables,
                statements: result.validation.checkedStatements,
              })} · {t('conv.validation')} · {result.validation.dialect}
            </span>
          </div>
        </div>
        {result.validation.errors.length > 0 && (
          <ul className="validation-list validation-list-errors">
            {result.validation.errors.map((issue, index) => (
              <li key={`${issue.code}_${index}`}><AlertTriangle size={12} /> {issue.message}</li>
            ))}
          </ul>
        )}
        {result.validation.warnings.length > 0 && (
          <ul className="validation-list validation-list-warnings">
            {result.validation.warnings.map((issue, index) => (
              <li key={`${issue.code}_w_${index}`}><Info size={12} /> {issue.message}</li>
            ))}
          </ul>
        )}
        {result.validation.valid && result.validation.errors.length === 0 && (
          <p className="validation-ok-copy"><Check size={13} /> {t('conv.noErrors')}</p>
        )}
      </div>

      <section className="conv-panel sql-diff-panel">
        <div className="panel-title-row">
          <h3><Code2 size={15} /> {t('conv.sqlDiff')} <span className="count-badge">{changedLines} Δ</span></h3>
        </div>
        <pre className="sql-diff-block">
          {result.sqlDiff.map((line, index) => (
            <div className={`diff-line diff-${line.type}`} key={`${index}_${line.type}`}>
              <span className="diff-marker">{line.type === 'add' ? '+' : line.type === 'remove' ? '−' : ' '}</span>
              <code>{line.text || ' '}</code>
            </div>
          ))}
        </pre>
      </section>

      <div className="sql-side-by-side">
        <section className="conv-panel sql-code-panel">
          <div className="panel-title-row">
            <h3>{t('conv.sqlSource')} · {DBMS_INFO[result.sourceDbms].label}</h3>
            <button type="button" className="text-button" onClick={() => { void copyText(result.sourceSql, t('toast.sqlCopied')) }}>
              <Copy size={13} /> {t('conv.copySource')}
            </button>
          </div>
          <pre className="sql-code"><code>{result.sourceSql}</code></pre>
        </section>
        <section className="conv-panel sql-code-panel">
          <div className="panel-title-row">
            <h3>{t('conv.sqlTarget')} · {DBMS_INFO[result.targetDbms].label}</h3>
            <button type="button" className="text-button" onClick={() => { void copyText(result.targetSql, t('toast.sqlCopied')) }}>
              <Copy size={13} /> {t('conv.copyTarget')}
            </button>
          </div>
          <pre className="sql-code"><code>{result.targetSql}</code></pre>
        </section>
      </div>
    </div>
  )
}

function VersionsPanel({
  projects,
  project,
  sourceProjectId,
  sourceVersionId,
  onProjectChange,
  onRestore,
  onUseAsSource,
}: {
  projects: DbProject[]
  project: DbProject
  sourceProjectId: string
  sourceVersionId: string
  onProjectChange: (projectId: string) => void
  onRestore: (project: DbProject, version: ProjectVersion) => void
  onUseAsSource: (project: DbProject, version: ProjectVersion) => void
}) {
  const { t, lang } = useI18n()
  const versions = [...project.versions].reverse()
  return (
    <section className="converter-side-card">
      <div className="side-card-head">
        <div>
          <span className="eyebrow">{t('conv.versions')}</span>
          <h3>{t('conv.versionsFor', { name: project.name })}</h3>
        </div>
        <div className="select-wrap compact-select">
          <select value={project.id} aria-label={t('conv.versions')} onChange={(event) => onProjectChange(event.target.value)}>
            {projects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
          <ChevronDown size={13} />
        </div>
      </div>
      {versions.length === 0 ? (
        <p className="muted-copy">{t('conv.versionsEmpty')}</p>
      ) : (
        <div className="version-list">
          {versions.map((version) => {
            const isCurrent = version.id === project.currentVersionId
            const isSource = project.id === sourceProjectId && version.id === sourceVersionId
            const originName = version.sourceProjectId
              ? projects.find((item) => item.id === version.sourceProjectId)?.name ?? version.sourceProjectId
              : undefined
            return (
              <article className={`version-row ${isCurrent ? 'version-row-current' : ''}`} key={version.id}>
                <div className="version-row-head">
                  <span className="version-number">v{version.number}</span>
                  <strong>{version.label}</strong>
                  {isCurrent && <span className="current-pill">{t('conv.versionCurrent')}</span>}
                </div>
                <div className="version-row-meta">
                  <span>{DBMS_INFO[version.dbms].label}</span>
                  <span><Clock3 size={11} /> {formatDate(version.createdAt, lang)}</span>
                </div>
                {version.note && <p className="version-note">{version.note}</p>}
                {originName && <p className="version-origin">{t('conv.versionOrigin', { source: originName })}</p>}
                <div className="version-actions">
                  {!isCurrent && (
                    <button type="button" className="mini-button" onClick={() => onRestore(project, version)}>
                      <RotateCcw size={12} /> {t('conv.versionRestore')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="mini-button"
                    disabled={isSource}
                    onClick={() => onUseAsSource(project, version)}
                  >
                    <Database size={12} /> {t('conv.versionUse')}
                  </button>
                </div>
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}

function HistoryPanel({
  conversions,
  onReopen,
  onOpenTarget,
}: {
  conversions: StoredConversion[]
  onReopen: (record: StoredConversion) => void
  onOpenTarget: (projectId: string) => void
}) {
  const { t, lang } = useI18n()
  return (
    <section className="converter-side-card">
      <div className="side-card-head">
        <div>
          <span className="eyebrow">{t('conv.history')}</span>
          <h3>{t('conv.history')} <span className="count-badge">{conversions.length}</span></h3>
        </div>
      </div>
      {conversions.length === 0 ? (
        <p className="muted-copy">{t('conv.historyEmpty')}</p>
      ) : (
        <div className="history-list">
          {conversions.map((record) => (
            <article className="history-card" key={record.id}>
              <div className="history-card-head">
                <span className="history-route">
                  {DBMS_INFO[record.sourceDbms].label} <ArrowRight size={12} /> {DBMS_INFO[record.targetDbms].label}
                </span>
                <span className="history-date"><Clock3 size={11} /> {formatDate(record.createdAt, lang)}</span>
              </div>
              <strong className="history-name">
                {t('conv.historyMeta', {
                  source: record.sourceName,
                  sdbms: DBMS_INFO[record.sourceDbms].label,
                  target: record.targetName,
                  tdbms: DBMS_INFO[record.targetDbms].label,
                })}
              </strong>
              <div className="history-meta">
                <span>{t(SCOPE_KEYS[record.scope].label)}</span>
                <span>{t('conv.historyCounts', {
                  auto: record.counts.auto,
                  modified: record.counts.modified,
                  manual: record.counts.manual + record.counts.unsupported,
                })}</span>
                {record.validationValid
                  ? <span className="history-valid"><ShieldCheck size={11} /> {t('conv.validationValid')}</span>
                  : <span className="history-invalid"><AlertTriangle size={11} /> {t('conv.validationInvalid')}</span>}
              </div>
              <div className="history-actions">
                <button type="button" className="mini-button" onClick={() => onReopen(record)}>
                  <Eye size={12} /> {t('conv.historyOpen')}
                </button>
                <button type="button" className="mini-button" onClick={() => onOpenTarget(record.targetProjectId)}>
                  <ArrowUpRight size={12} /> {t('conv.historyOpenTarget')}
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  )
}

function ConfirmDialog({
  result,
  onCancel,
  onConfirm,
}: {
  result: ConversionResult
  onCancel: () => void
  onConfirm: () => void
}) {
  const { t } = useI18n()
  const manualCount = result.manualActions.length
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onCancel() }}>
      <section className="sql-modal conv-confirm-modal" role="dialog" aria-modal="true" aria-labelledby="conv-confirm-title">
        <div className="modal-heading">
          <div>
            <span className="eyebrow">{t('conv.previewTitle')}</span>
            <h2 id="conv-confirm-title">{t('conv.confirmTitle')}</h2>
          </div>
          <button type="button" className="icon-button" onClick={onCancel} aria-label={t('conv.cancel')}><X size={17} /></button>
        </div>
        <p className="confirm-copy">{t('conv.confirmText')}</p>
        <div className="confirm-summary">
          <div className="confirm-route">
            <span className={`dbms-dot dbms-dot-${result.sourceDbms}`} /> {DBMS_INFO[result.sourceDbms].label}
            <ArrowRight size={15} />
            <span className={`dbms-dot dbms-dot-${result.targetDbms}`} /> {DBMS_INFO[result.targetDbms].label}
          </div>
          <strong>{result.targetName}</strong>
          <span>{t('conv.confirmScope', { scope: t(SCOPE_KEYS[result.scope].label) })}</span>
        </div>
        <div className="confirm-counts">
          {CLASSIFICATION_ORDER.map((classification) => (
            <div className={`confirm-count class-count-${classification}`} key={classification}>
              <strong>{result.counts[classification]}</strong>
              <span>{t(CLASS_KEYS[classification])}</span>
            </div>
          ))}
        </div>
        {manualCount > 0 && (
          <div className="confirm-warning">
            <AlertTriangle size={15} />
            <span>{t('conv.confirmWarning', { count: manualCount })}</span>
          </div>
        )}
        <div className="modal-footer">
          <span>{result.validation.valid ? t('conv.validationValid') : t('conv.validationInvalid')}</span>
          <div>
            <button type="button" className="button button-secondary" onClick={onCancel}>{t('conv.cancel')}</button>
            <button type="button" className="button button-primary" onClick={onConfirm}><Check size={15} /> {t('conv.confirm')}</button>
          </div>
        </div>
      </section>
    </div>
  )
}

function ImportSqlModal({
  onClose,
  onCreated,
  onToast,
}: {
  onClose: () => void
  onCreated: (project: DbProject, count: number) => void
  onToast: (message: string) => void
}) {
  const { t } = useI18n()
  const [sql, setSql] = useState('')
  const [name, setName] = useState('')
  const [dbms, setDbms] = useState<DbmsId>('mysql')
  const [warnings, setWarnings] = useState<string[]>([])

  const handleFile = async (file?: File) => {
    if (!file) return
    try {
      const text = await file.text()
      setSql(text)
      if (!name.trim()) setName(file.name.replace(/\.sql$/i, '') || 'Imported SQL')
      const detected = detectDbms(text)
      setDbms(detected)
      setWarnings(parseSql(text, detected).warnings)
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error))
    }
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!sql.trim()) {
      onToast(t('conv.importEmptySql'))
      return
    }
    try {
      const parsed = parseSql(sql, dbms)
      setWarnings(parsed.warnings)
      if (parsed.model.tables.length === 0) {
        onToast(parsed.warnings[0] ?? t('conv.importNoTables'))
        return
      }
      const model = normalizeParsedModel(parsed.model)
      const projectName = name.trim() || `Imported ${DBMS_INFO[dbms].label}`
      model.name = projectName
      const { project } = createProject({
        name: projectName,
        dbms,
        model,
        origin: 'import',
        label: `Imported from SQL (${DBMS_INFO[dbms].label})`,
        note: parsed.warnings.length ? parsed.warnings.join(' ') : undefined,
        activate: false,
      })
      onCreated(project, model.tables.length)
    } catch (error) {
      onToast(t('dz.importFailed', { message: error instanceof Error ? error.message : String(error) }))
    }
  }

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <section className="sql-modal conv-import-modal" role="dialog" aria-modal="true" aria-labelledby="conv-import-title">
        <div className="modal-heading">
          <div>
            <span className="eyebrow">{t('conv.importSql')}</span>
            <h2 id="conv-import-title">{t('conv.importTitle')}</h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label={t('conv.cancel')}><X size={17} /></button>
        </div>
        <p className="confirm-copy">{t('conv.importHint')}</p>
        <form onSubmit={handleSubmit}>
          <div className="converter-form-grid">
            <label className="form-field">
              <span>{t('conv.importName')}</span>
              <div className="input-wrap">
                <FileCode2 size={15} />
                <input value={name} onChange={(event) => setName(event.target.value)} placeholder={t('conv.importName')} />
              </div>
            </label>
            <label className="form-field">
              <span>{t('conv.importDbms')}</span>
              <div className="select-wrap">
                <Database size={15} />
                <select value={dbms} onChange={(event) => setDbms(event.target.value as DbmsId)}>
                  {DBMS_ORDER.map((id) => <option key={id} value={id}>{DBMS_INFO[id].label}</option>)}
                </select>
                <ChevronDown size={14} />
              </div>
            </label>
          </div>
          <div className="import-toolbar">
            <label className="button button-secondary import-file-button">
              <FileUp size={14} /> {t('dz.importSql')}
              <input
                className="visually-hidden"
                type="file"
                accept=".sql,text/plain"
                onChange={(event) => { void handleFile(event.target.files?.[0]); event.currentTarget.value = '' }}
              />
            </label>
            <button
              type="button"
              className="button button-secondary"
              onClick={() => {
                if (!sql.trim()) {
                  onToast(t('conv.importEmptySql'))
                  return
                }
                const detected = detectDbms(sql)
                setDbms(detected)
                setWarnings(parseSql(sql, detected).warnings)
                onToast(`${t('conv.importDetect')}: ${DBMS_INFO[detected].label}`)
              }}
            >
              <Sparkles size={14} /> {t('conv.importDetect')}
            </button>
          </div>
          <label className="form-field">
            <span>{t('conv.importSqlLabel')}</span>
            <textarea
              className="sql-import-textarea"
              value={sql}
              onChange={(event) => { setSql(event.target.value); setWarnings([]) }}
              placeholder="CREATE TABLE users (&#10;  id INT PRIMARY KEY,&#10;  email VARCHAR(255) NOT NULL&#10;);"
              rows={11}
            />
          </label>
          {warnings.length > 0 && (
            <ul className="validation-list validation-list-warnings">
              {warnings.map((warning, index) => <li key={index}><Info size={12} /> {warning}</li>)}
            </ul>
          )}
          <div className="modal-footer">
            <span><ShieldCheck size={13} /> {t('conv.importHint')}</span>
            <div>
              <button type="button" className="button button-secondary" onClick={onClose}>{t('conv.cancel')}</button>
              <button type="submit" className="button button-primary"><FileUp size={15} /> {t('conv.importCreate')}</button>
            </div>
          </div>
        </form>
      </section>
    </div>
  )
}
