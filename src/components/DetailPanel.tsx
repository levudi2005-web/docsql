import { useRef, useState } from 'react'
import { AlertCircle, ArrowUpRight, Check, ChevronDown, CirclePlus, KeyRound, ShieldCheck, Sparkles, Trash2, X } from 'lucide-react'
import { useI18n } from '../i18n'
import type { Column, RelationEdge, TableNodeType } from '../types'

type DetailPanelProps = {
  table?: TableNodeType
  nodes: TableNodeType[]
  edges: RelationEdge[]
  onClose: () => void
  onAddColumn: () => void
  onAddRelationship: () => void
  onRenameTable: (tableId: string, name: string) => void
  onDescribeTable: (tableId: string, description: string) => void
  onDeleteTable: (tableId: string) => void
  onUpdateColumn: (tableId: string, index: number, patch: Partial<Column>) => void
  onDeleteColumn: (tableId: string, index: number) => void
  onUpdateRelationship: (edgeId: string, cardinality: string) => void
  onDeleteRelationship: (edgeId: string) => void
}

const CARDINALITIES = ['1:1', '1:N', 'N:N']

export function DetailPanel({
  table,
  nodes,
  edges,
  onClose,
  onAddColumn,
  onAddRelationship,
  onRenameTable,
  onDescribeTable,
  onDeleteTable,
  onUpdateColumn,
  onDeleteColumn,
  onUpdateRelationship,
  onDeleteRelationship,
}: DetailPanelProps) {
  const { t } = useI18n()
  const [reviewed, setReviewed] = useState(false)
  // Two-step delete: armed only for the table that was clicked, so switching tables disarms it.
  const [armedTable, setArmedTable] = useState<string | null>(null)
  const confirmDelete = Boolean(table) && armedTable === table?.id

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
  const nameOf = (id: string) => nodes.find((node) => node.id === id)?.data.name ?? id

  return (
    <aside className="detail-panel">
      <div className="detail-panel-head">
        <div><span className="eyebrow">{t('dp.tableInspector')}</span><h2>{t('dp.title')}</h2></div>
        <button type="button" className="icon-button" onClick={onClose} aria-label={t('dp.close')}><X size={16} /></button>
      </div>

      <div className="selected-table-title">
        <div className="table-icon table-icon-large"><KeyRound size={16} /></div>
        <div className="selected-table-copy">
          <InlineInput
            value={data.name}
            ariaLabel={t('dp.editTableName')}
            className="table-name-input"
            onCommit={(name) => onRenameTable(table.id, name)}
          />
          <span>{t('dp.tableMeta', { count: data.columns.length })}</span>
        </div>
        <button
          type="button"
          className={`icon-button icon-button-danger ${confirmDelete ? 'icon-button-danger-armed' : ''}`}
          title={confirmDelete ? t('dp.deleteTableConfirm') : t('dp.deleteTable')}
          aria-label={confirmDelete ? t('dp.deleteTableConfirm') : t('dp.deleteTable')}
          onClick={() => {
            if (!confirmDelete) {
              setArmedTable(table.id)
              return
            }
            setArmedTable(null)
            onDeleteTable(table.id)
          }}
        >
          <Trash2 size={16} />
        </button>
      </div>
      {confirmDelete && <p className="delete-warning">{t('dp.deleteTableConfirm')}</p>}
      <InlineTextarea
        value={data.description}
        ariaLabel={t('dp.editDescription')}
        placeholder={t('dp.descriptionPlaceholder')}
        onCommit={(description) => onDescribeTable(table.id, description)}
      />

      <div className="detail-section-title">
        <div><h3>{t('dp.columns')}</h3><span className="count-badge">{data.columns.length}</span></div>
        <button type="button" className="text-button" onClick={onAddColumn}><CirclePlus size={14} /> {t('dp.addColumn')}</button>
      </div>
      <div className="detail-columns">
        {data.columns.map((column, index) => (
          <ColumnEditor
            key={`${table.id}-${index}`}
            column={column}
            index={index}
            onUpdate={(patch) => onUpdateColumn(table.id, index, patch)}
            onDelete={() => onDeleteColumn(table.id, index)}
          />
        ))}
      </div>

      <div className="detail-section-title relationship-title">
        <div><h3>{t('dp.relationships')}</h3><span className="count-badge">{relationships.length}</span></div>
        <button type="button" className="text-button" onClick={onAddRelationship}><CirclePlus size={14} /> {t('dp.add')}</button>
      </div>
      <div className="relationship-list">
        {relationships.length ? relationships.map((edge) => (
          <div className="relationship-row relationship-row-editor" key={edge.id}>
            <select
              className="relation-select"
              value={typeof edge.label === 'string' && CARDINALITIES.includes(edge.label) ? edge.label : '1:N'}
              aria-label={t('dp.cardinality')}
              onChange={(event) => onUpdateRelationship(edge.id, event.target.value)}
            >
              {CARDINALITIES.map((option) => <option key={option} value={option}>{option}</option>)}
            </select>
            <span className="relationship-path">{nameOf(edge.source)} → {nameOf(edge.target)}</span>
            <button
              type="button"
              className="icon-button icon-button-danger"
              title={t('dp.deleteRelationship')}
              aria-label={t('dp.deleteRelationship')}
              onClick={() => onDeleteRelationship(edge.id)}
            >
              <Trash2 size={14} />
            </button>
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



/** Text field that only writes back when the value really changed, so undo history stays clean. */
function InlineInput({ value, onCommit, className, ariaLabel }: {
  value: string
  onCommit: (value: string) => void
  className?: string
  ariaLabel: string
}) {
  const [draft, setDraft] = useState(value)
  const [synced, setSynced] = useState(value)
  const cancelRef = useRef(false)
  // Follow the model when it changes from the outside (undo, another edit) without an effect.
  if (synced !== value) {
    setSynced(value)
    setDraft(value)
  }
  const commit = () => {
    if (cancelRef.current) {
      cancelRef.current = false
      setDraft(value)
      return
    }
    const next = draft.trim()
    if (!next || next === value) {
      setDraft(value)
      return
    }
    onCommit(next)
  }
  return (
    <input
      className={`field-input ${className ?? ''}`}
      value={draft}
      aria-label={ariaLabel}
      spellCheck={false}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          event.currentTarget.blur()
        }
        if (event.key === 'Escape') {
          cancelRef.current = true
          event.currentTarget.blur()
        }
      }}
    />
  )
}

function InlineTextarea({ value, onCommit, ariaLabel, placeholder }: {
  value: string
  onCommit: (value: string) => void
  ariaLabel: string
  placeholder: string
}) {
  const [draft, setDraft] = useState(value)
  const [synced, setSynced] = useState(value)
  const cancelRef = useRef(false)
  if (synced !== value) {
    setSynced(value)
    setDraft(value)
  }
  const commit = () => {
    if (cancelRef.current) {
      cancelRef.current = false
      setDraft(value)
      return
    }
    const next = draft.trim()
    if (next === value) {
      setDraft(value)
      return
    }
    onCommit(next)
  }
  return (
    <textarea
      className="field-textarea"
      value={draft}
      rows={2}
      aria-label={ariaLabel}
      placeholder={placeholder}
      spellCheck={false}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          cancelRef.current = true
          event.currentTarget.blur()
        }
      }}
    />
  )
}

function ColumnEditor({ column, index, onUpdate, onDelete }: {
  column: Column
  index: number
  onUpdate: (patch: Partial<Column>) => void
  onDelete: () => void
}) {
  const { t } = useI18n()
  return (
    <div className="column-editor">
      <div className="column-editor-line">
        <InlineInput
          value={column.name}
          ariaLabel={`${t('dp.columnName')} ${index + 1}`}
          className="column-name-input"
          onCommit={(name) => onUpdate({ name })}
        />
        <InlineInput
          value={column.type}
          ariaLabel={`${t('dp.columnType')} ${index + 1}`}
          className="column-type-input"
          onCommit={(type) => onUpdate({ type })}
        />
        <button
          type="button"
          className="icon-button icon-button-danger"
          title={t('dp.deleteColumn')}
          aria-label={t('dp.deleteColumn')}
          onClick={onDelete}
        >
          <Trash2 size={14} />
        </button>
      </div>
      <div className="column-editor-flags">
        <FlagChip
          label="PK"
          active={column.key === 'PK'}
          title={t('dp.flagPk')}
          onClick={() => onUpdate({ key: column.key === 'PK' ? undefined : 'PK' })}
        />
        <FlagChip
          label="FK"
          active={column.key === 'FK'}
          title={t('dp.flagFk')}
          onClick={() => onUpdate({ key: column.key === 'FK' ? undefined : 'FK' })}
        />
        <FlagChip
          label="UNIQUE"
          active={Boolean(column.unique)}
          title={t('dp.flagUnique')}
          onClick={() => onUpdate({ unique: column.unique ? undefined : true })}
        />
        <FlagChip
          label="NOT NULL"
          active={column.nullable === false}
          title={t('dp.flagNotNull')}
          onClick={() => onUpdate({ nullable: column.nullable === false ? true : false })}
        />
      </div>
    </div>
  )
}

function FlagChip({ label, active, title, onClick }: { label: string; active: boolean; title: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className={`flag-chip ${active ? 'flag-chip-active' : ''}`}
      title={title}
      aria-pressed={active}
      onClick={onClick}
    >
      {label}
    </button>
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

