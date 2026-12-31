import { useState } from 'react'
import { AlertCircle, ArrowUpRight, Check, ChevronDown, CirclePlus, KeyRound, MoreHorizontal, ShieldCheck, Sparkles, X } from 'lucide-react'
import { useI18n } from '../i18n'
import type { RelationEdge, TableNodeType } from '../types'

type DetailPanelProps = {
  table?: TableNodeType
  edges: RelationEdge[]
  onClose: () => void
  onAddColumn: () => void
  onAddRelationship: () => void
}

export function DetailPanel({ table, edges, onClose, onAddColumn, onAddRelationship }: DetailPanelProps) {
  const { t } = useI18n()
  const [reviewed, setReviewed] = useState(false)

  if (!table) {
    return (
      <aside className="detail-panel detail-empty">
        <div className="detail-panel-head">
          <div><span className="eyebrow">{t('dp.inspector')}</span><h2>{t('dp.title')}</h2></div>
          <button type="button" className="icon-button" onClick={onClose} aria-label={t('dp.close')}><X size={16} /></button>
        </div>
        <div className="empty-selection">
          <div className="empty-selection-icon"><KeyRound size={20} /></div>
          <strong>{t('dp.selectTitle')}</strong>
          <p>{t('dp.selectHint')}</p>
        </div>
        <SuggestionCard reviewed={reviewed} onReview={() => setReviewed(true)} />
      </aside>
    )
  }

  const data = table.data
  const relationships = edges.filter((edge) => edge.source === table.id || edge.target === table.id)

  return (
    <aside className="detail-panel">
      <div className="detail-panel-head">
        <div><span className="eyebrow">{t('dp.tableInspector')}</span><h2>{t('dp.title')}</h2></div>
        <button type="button" className="icon-button" onClick={onClose} aria-label={t('dp.close')}><X size={16} /></button>
      </div>

      <div className="selected-table-title">
        <div className="table-icon table-icon-large"><KeyRound size={16} /></div>
        <div className="selected-table-copy">
          <strong>{data.name}</strong>
          <span>{t('dp.tableMeta', { count: data.columns.length })}</span>
        </div>
        <button type="button" className="icon-button" aria-label={t('dp.tableOptions')}><MoreHorizontal size={17} /></button>
      </div>
      <p className="table-description">{data.description}</p>

      <div className="detail-section-title">
        <div><h3>{t('dp.columns')}</h3><span className="count-badge">{data.columns.length}</span></div>
        <button type="button" className="text-button" onClick={onAddColumn}><CirclePlus size={14} /> {t('dp.addColumn')}</button>
      </div>
      <div className="detail-columns">
        {data.columns.map((column) => (
          <div className="detail-column" key={column.name}>
            <div className="detail-column-main">
              <span className={`column-key ${column.key ? 'column-key-visible' : ''}`}>{column.key ?? ''}</span>
              <span className="detail-column-name">{column.name}</span>
              {column.key === 'PK' && <KeyRound size={12} className="muted-icon" />}
            </div>
            <span className="detail-column-type">{column.type}</span>
            <div className="column-flags">
              {column.key === 'FK' && <span className="flag flag-fk">FK</span>}
              {column.unique && <span className="flag">UNIQUE</span>}
              {column.nullable === false && <span className="flag">NOT NULL</span>}
            </div>
          </div>
        ))}
      </div>

      <div className="detail-section-title relationship-title">
        <div><h3>{t('dp.relationships')}</h3><span className="count-badge">{relationships.length}</span></div>
        <button type="button" className="text-button" onClick={onAddRelationship}><CirclePlus size={14} /> {t('dp.add')}</button>
      </div>
      <div className="relationship-list">
        {relationships.length ? relationships.map((edge) => (
          <div className="relationship-row" key={edge.id}>
            <span className="relation-type">{edge.label ?? '1:N'}</span>
            <span className="relationship-path">{edge.source} → {edge.target}</span>
            <ArrowUpRight size={13} />
          </div>
        )) : <div className="relationship-empty">{t('dp.noRelationships')}</div>}
      </div>

      <SuggestionCard reviewed={reviewed} onReview={() => setReviewed(true)} />
      <div className="panel-footer">
        <span><Check size={13} /> {t('dp.saved')}</span>
        <button type="button" className="icon-button" aria-label={t('dp.panelOptions')}><ChevronDown size={15} /></button>
      </div>
    </aside>
  )
}

function SuggestionCard({ reviewed, onReview }: { reviewed: boolean; onReview: () => void }) {
  const { t } = useI18n()
  return (
    <section className="suggestion-card">
      <div className="suggestion-heading">
        <div className="suggestion-icon"><Sparkles size={15} /></div>
        <div><strong>{t('dp.suggestionTitle')}</strong><span>{t('dp.suggestionSub')}</span></div>
        <span className="suggestion-dot" />
      </div>
      <div className="suggestion-body">
        <div className="suggestion-alert">
          <AlertCircle size={15} />
          <span>{t('dp.tip1a')} <code>orders.user_id</code> {t('dp.tip1b')}</span>
        </div>
        <div className="suggestion-good"><ShieldCheck size={15} /><span>{t('dp.tip2')}</span></div>
      </div>
      <button type="button" className={`review-button ${reviewed ? 'review-button-done' : ''}`} onClick={onReview}>
        {reviewed ? <><Check size={14} /> {t('dp.reviewed')}</> : <>{t('dp.review')} <ArrowUpRight size={14} /></>}
      </button>
    </section>
  )
}
