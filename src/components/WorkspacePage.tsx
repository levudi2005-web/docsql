import { lazy, Suspense, useState } from 'react'
import {
  ArrowDownRight,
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
  Download,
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
import { useI18n } from '../i18n'
import type { PageId } from './Sidebar'

const Editor = lazy(() => import('@monaco-editor/react'))
export const defaultSqlQuery = 'SELECT\n  u.full_name,\n  COUNT(o.id) AS total_orders\nFROM users u\nLEFT JOIN orders o ON o.user_id = u.id\nGROUP BY u.id, u.full_name\nORDER BY total_orders DESC\nLIMIT 10;'

type WorkspacePageProps = {
  page: PageId
  dark: boolean
  onToast: (message: string) => void
  query: string
  onQueryChange: (value: string) => void
}

export function WorkspacePage({ page, dark, onToast, query, onQueryChange }: WorkspacePageProps) {
  if (page === 'dashboard') return <Dashboard />
  if (page === 'playground') return <SqlPlayground dark={dark} onToast={onToast} query={query} onQueryChange={onQueryChange} />
  if (page === 'simulator') return <DataSimulator onToast={onToast} />
  if (page === 'analyzer') return <Analyzer onToast={onToast} />
  return <Documentation onToast={onToast} />
}

function Dashboard() {
  const { t } = useI18n()
  const metrics = [
    { title: t('db.m1'), value: '12', delta: t('db.m1d'), icon: Database, tone: 'mint' },
    { title: t('db.m2'), value: '48', delta: t('db.m2d'), icon: Table2, tone: 'blue' },
    { title: t('db.m3'), value: '1,284', delta: t('db.m3d'), icon: Zap, tone: 'amber' },
    { title: t('db.m4'), value: '36', delta: t('db.m4d'), icon: Sparkles, tone: 'violet' },
  ]
  const projects: Array<[string, string, string, string]> = [
    ['E-commerce Database', t('db.p1meta'), t('db.p1time'), 'EC'],
    ['Customer Insights', t('db.p2meta'), t('db.yesterday'), 'CI'],
    ['Inventory Tracker', t('db.p3meta'), t('db.p3time'), 'IT'],
  ]
  return (
    <div className="standard-page">
      <PageIntro
        eyebrow={t('db.eyebrow')}
        title={t('db.title')}
        subtitle={t('db.subtitle')}
        action={<button type="button" className="button button-primary"><Plus size={15} /> {t('db.newProject')}</button>}
      />
      <div className="metric-grid">
        {metrics.map(({ title, value, delta, icon: Icon, tone }) => (
          <section className="metric-card" key={title}>
            <div className={`metric-icon metric-${tone}`}><Icon size={17} /></div>
            <span className="metric-label">{title}</span>
            <strong className="metric-value">{value}</strong>
            <span className="metric-delta"><ArrowUpRight size={13} /> {delta}</span>
          </section>
        ))}
      </div>
      <div className="dashboard-columns">
        <section className="surface-card projects-card">
          <div className="section-heading">
            <div><h2>{t('db.recent')}</h2><p>{t('db.recentSub')}</p></div>
            <button type="button" className="text-button">{t('db.viewAll')} <ArrowRight size={14} /></button>
          </div>
          <div className="project-list">
            {projects.map(([name, meta, time, initials], index) => (
              <button type="button" className="project-list-row" key={name}>
                <span className={`project-avatar project-avatar-${index}`}>{initials}</span>
                <span className="project-row-copy"><strong>{name}</strong><span>{meta}</span></span>
                <span className="project-row-time">{time}</span>
                <ArrowRight size={15} className="row-arrow" />
              </button>
            ))}
          </div>
        </section>
        <section className="surface-card activity-card">
          <div className="section-heading">
            <div><h2>{t('db.activity')}</h2><p>{t('db.activitySub')}</p></div>
            <button type="button" className="icon-button" aria-label={t('db.activityOptions')}><Clock3 size={16} /></button>
          </div>
          <div className="activity-list">
            <ActivityItem icon={<Table2 size={14} />} title={t('db.a1')} detail="E-commerce Database" time="10:42" />
            <ActivityItem icon={<Sparkles size={14} />} title={t('db.a2')} detail="Customer Insights" time={t('db.yesterday')} />
            <ActivityItem icon={<Code2 size={14} />} title={t('db.a3')} detail="Inventory Tracker" time={t('db.yesterday')} />
          </div>
        </section>
      </div>
      <div className="demo-note"><span className="info-dot" /> {t('db.demoNote')}</div>
    </div>
  )
}

function ActivityItem({ icon, title, detail, time }: { icon: React.ReactNode; title: string; detail: string; time: string }) {
  return <div className="activity-item"><div className="activity-icon">{icon}</div><div className="activity-copy"><strong>{title}</strong><span>{detail}</span></div><time>{time}</time></div>
}

function SqlPlayground({ dark, onToast, query, onQueryChange }: { dark: boolean; onToast: (message: string) => void; query: string; onQueryChange: (value: string) => void }) {
  const { t } = useI18n()
  const [tab, setTab] = useState<'results' | 'messages'>('results')
  return (
    <div className="standard-page playground-page">
      <PageIntro
        eyebrow={t('pg.eyebrow')}
        title={t('pg.title')}
        subtitle={t('pg.subtitle')}
        action={<span className="connection-badge"><i /> {t('pg.noDb')}</span>}
      />
      <div className="playground-layout">
        <section className="playground-main surface-card">
          <div className="query-toolbar">
            <div className="query-database"><Database size={15} /><span>E-commerce Database</span><ChevronDown size={14} /></div>
            <div className="toolbar-spacer" />
            <button type="button" className="button button-quiet" onClick={() => onQueryChange('')}><RefreshCw size={14} /> {t('pg.clear')}</button>
            <button type="button" className="button button-quiet" onClick={() => onQueryChange(query.trim())}><Braces size={14} /> {t('pg.format')}</button>
            <button type="button" className="button button-primary" onClick={() => onToast(t('pg.runToast'))}><Play size={14} fill="currentColor" /> {t('pg.run')}</button>
          </div>
          <div className="monaco-wrap">
            <Suspense fallback={<div className="editor-loading">{t('pg.loading')}</div>}>
              <Editor
                height="100%"
                language="sql"
                theme={dark ? 'vs-dark' : 'vs'}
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
              <span className="results-empty-label">{t('pg.noQuery')}</span>
            </div>
            <div className="result-empty">
              <div className="result-empty-icon"><Play size={16} /></div>
              <strong>{tab === 'results' ? t('pg.emptyTitle') : t('pg.emptyMsgTitle')}</strong>
              <span>{t('pg.emptyHint')}</span>
            </div>
          </div>
        </section>
        <aside className="explorer-card surface-card">
          <div className="explorer-head">
            <div><h2>{t('pg.explorer')}</h2><span>{t('pg.explorerSub')}</span></div>
            <button type="button" className="icon-button" aria-label={t('pg.searchSchema')}><Search size={16} /></button>
          </div>
          <div className="explorer-db"><Database size={15} /><strong>e_commerce</strong><ChevronDown size={14} /></div>
          <div className="explorer-tree">
            {['users', 'products', 'orders', 'order_items', 'payments'].map((table) => (
              <button type="button" key={table} className="tree-item"><ChevronDown size={13} /><Table2 size={14} /><span>{table}</span></button>
            ))}
          </div>
          <div className="explorer-hint"><Database size={16} /><span>{t('pg.explorerHint')}</span></div>
        </aside>
      </div>
    </div>
  )
}
function DataSimulator({ onToast }: { onToast: (message: string) => void }) {
  const { t } = useI18n()
  const [rows, setRows] = useState('100')
  return (
    <div className="standard-page">
      <PageIntro
        eyebrow={t('sim.eyebrow')}
        title={t('sim.title')}
        subtitle={t('sim.subtitle')}
        action={<span className="connection-badge"><i /> {t('sim.localPreview')}</span>}
      />
      <div className="simulator-layout">
        <section className="surface-card simulator-form">
          <div className="section-heading">
            <div><h2>{t('sim.setup')}</h2><p>{t('sim.setupSub')}</p></div>
            <div className="step-count">01 <span>/ 03</span></div>
          </div>
          <label className="form-field"><span>{t('sim.project')}</span><div className="select-wrap"><Database size={15} /><select defaultValue="E-commerce Database"><option>E-commerce Database</option><option>Customer Insights</option><option>Inventory Tracker</option></select><ChevronDown size={14} /></div></label>
          <label className="form-field"><span>{t('sim.targetTable')}</span><div className="select-wrap"><Table2 size={15} /><select defaultValue="orders"><option>orders</option><option>users</option><option>products</option><option>order_items</option><option>payments</option></select><ChevronDown size={14} /></div></label>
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
      <PageIntro
        eyebrow={t('an.eyebrow')}
        title={t('an.title')}
        subtitle={t('an.subtitle')}
        action={<button type="button" className="button button-primary" onClick={() => onToast(t('an.analyzeToast'))}><Sparkles size={15} /> {t('an.analyze')}</button>}
      />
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
  const exportMarkdown = () => {
    const markdown = '# E-commerce Database\n\n## Overview\nA relational schema for a small online store.\n\n## Tables\n- users — Customer accounts and profile details.\n- products — Products available in the online store.\n- orders — Customer orders and their current status.\n- order_items — Line items that make up an order.\n- payments — Payment attempts associated with an order.\n\n## Relationships\n- users 1:N orders\n- orders 1:N order_items\n- products 1:N order_items\n- orders 1:1 payments\n'
    const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'e-commerce-database.md'
    link.click()
    URL.revokeObjectURL(url)
    onToast(t('docs.exportToast'))
  }
  const tables: Array<[string, string, string]> = [
    ['users', t('docs.t1'), '4'],
    ['products', t('docs.t2'), '5'],
    ['orders', t('docs.t3'), '5'],
    ['order_items', t('docs.t4'), '5'],
    ['payments', t('docs.t5'), '5'],
  ]
  return (
    <div className="standard-page">
      <PageIntro
        eyebrow={t('docs.eyebrow')}
        title={t('docs.title')}
        subtitle={t('docs.subtitle')}
        action={<button type="button" className="button button-primary" onClick={exportMarkdown}><Download size={15} /> {t('docs.export')}</button>}
      />
      <div className="docs-layout">
        <nav className="docs-nav surface-card">
          <span className="eyebrow">{t('docs.onThisPage')}</span>
          <a className="docs-link docs-link-active" href="#overview"><BookOpen size={15} /> {t('docs.lOverview')}</a>
          <a className="docs-link" href="#tables"><Table2 size={15} /> {t('docs.lTables')} <span>5</span></a>
          <a className="docs-link" href="#relationships"><GitBranch size={15} /> {t('docs.lRelationships')}</a>
          <a className="docs-link" href="#analysis"><Sparkles size={15} /> {t('docs.lAnalysis')}</a>
          <a className="docs-link" href="#tests"><CircleCheck size={15} /> {t('docs.lTests')}</a>
        </nav>
        <div className="docs-content surface-card">
          <div className="docs-titlebar">
            <div className="docs-file-icon"><FileText size={17} /></div>
            <div><h2>E-commerce Database</h2><span>{t('docs.updated')}</span></div>
            <button type="button" className="icon-button" aria-label={t('docs.more')}><Download size={15} /></button>
          </div>
          <section id="overview" className="docs-section">
            <span className="eyebrow">{t('docs.overviewEyebrow')}</span>
            <h3>{t('docs.about')}</h3>
            <p>{t('docs.aboutText')}</p>
            <div className="docs-callout"><Gauge size={16} /><span><strong>{t('docs.calloutTitle')}</strong><br />{t('docs.calloutSub')}</span></div>
          </section>
          <section id="tables" className="docs-section">
            <span className="eyebrow">{t('docs.tablesEyebrow')}</span>
            <h3>{t('docs.tablesTitle')}</h3>
            <div className="docs-table">
              {tables.map(([name, description, count]) => (
                <div className="docs-table-row" key={name}>
                  <Table2 size={14} /><strong>{name}</strong><span>{description}</span><small>{t('docs.cols', { count })}</small>
                </div>
              ))}
            </div>
          </section>
          <section id="relationships" className="docs-section">
            <span className="eyebrow">{t('docs.relEyebrow')}</span>
            <h3>{t('docs.relTitle')}</h3>
            <p>{t('docs.relText')}</p>
          </section>
          <section id="analysis" className="docs-section">
            <span className="eyebrow">{t('docs.aiEyebrow')}</span>
            <h3>{t('docs.aiTitle')}</h3>
            <p>{t('docs.aiText')} <code>orders.user_id</code> {t('docs.aiText2')}</p>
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

function PageIntro({ eyebrow, title, subtitle, action }: { eyebrow: string; title: string; subtitle: string; action?: React.ReactNode }) {
  return <div className="standard-page-heading"><div><span className="eyebrow">{eyebrow}</span><h1>{title}</h1><p>{subtitle}</p></div>{action && <div className="standard-page-action">{action}</div>}</div>
}
