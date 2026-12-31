import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  useViewport,
  type NodeTypes,
} from '@xyflow/react'
import {
  ChevronDown,
  CircleHelp,
  Code2,
  Copy,
  Database,
  Download,
  Eye,
  FileUp,
  GitBranch,
  LayoutGrid,
  Minus,
  Plus,
  Redo2,
  Sparkles,
  Undo2,
  X,
} from 'lucide-react'
import { DetailPanel } from './DetailPanel'
import { TableNode } from './TableNode'
import { useI18n } from '../i18n'
import { initialEdges, initialNodes, type AssistantDatabaseContext, type RelationEdge, type TableNodeType } from '../types'

const nodeTypes: NodeTypes = { table: TableNode }
const widths = [90, 455, 820]
const heights = [70, 345]
const DIAGRAM_KEY = 'docsql.diagram'
type DiagramSnapshot = { nodes: TableNodeType[]; edges: RelationEdge[]; selectedId: string }
type StoredDiagram = { nodes: TableNodeType[]; edges: RelationEdge[] }

function readStoredDiagram(): StoredDiagram | null {
  try {
    const raw = window.localStorage.getItem(DIAGRAM_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<StoredDiagram>
    if (!Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges) || parsed.nodes.length === 0) return null
    return { nodes: parsed.nodes, edges: parsed.edges }
  } catch {
    return null
  }
}

type DesignerProps = {
  detailOpen: boolean
  onToggleDetail: () => void
  onToast: (message: string) => void
  onContextChange: (context: AssistantDatabaseContext) => void
}

export function Designer({ detailOpen, onToggleDetail, onToast, onContextChange }: DesignerProps) {
  return (
    <ReactFlowProvider>
      <DesignerWorkspace detailOpen={detailOpen} onToggleDetail={onToggleDetail} onToast={onToast} onContextChange={onContextChange} />
    </ReactFlowProvider>
  )
}

function DesignerWorkspace({ detailOpen, onToggleDetail, onToast, onContextChange }: DesignerProps) {
  const { t } = useI18n()
  const [initialDiagram] = useState(readStoredDiagram)
  const [nodes, setNodes, onNodesChange] = useNodesState<TableNodeType>(initialDiagram?.nodes ?? initialNodes)
  const [edges, setEdges, onEdgesChange] = useEdgesState<RelationEdge>(initialDiagram?.edges ?? initialEdges)
  const [past, setPast] = useState<DiagramSnapshot[]>([])
  const [future, setFuture] = useState<DiagramSnapshot[]>([])
  const [selectedId, setSelectedId] = useState('users')
  const [showSql, setShowSql] = useState(false)
  const [relationshipOpen, setRelationshipOpen] = useState(false)
  const [relationshipTarget, setRelationshipTarget] = useState('')
  const [relationshipCardinality, setRelationshipCardinality] = useState('1:N')
  const importRef = useRef<HTMLInputElement>(null)
  const selectedTable = nodes.find((node) => node.id === selectedId)
  const { zoomIn, zoomOut, fitView } = useReactFlow()
  const { zoom: zoomFactor } = useViewport()
  const zoom = Math.round(zoomFactor * 100)

  const openSqlPreview = useCallback(() => setShowSql(true), [])
  const saveHistory = useCallback(() => {
    setPast((current) => [...current.slice(-29), { nodes, edges, selectedId }])
    setFuture([])
  }, [edges, nodes, selectedId])

  const undo = useCallback(() => {
    const previous = past[past.length - 1]
    if (!previous) return
    setFuture((current) => [...current, { nodes, edges, selectedId }])
    setPast((current) => current.slice(0, -1))
    setNodes(previous.nodes)
    setEdges(previous.edges)
    setSelectedId(previous.selectedId)
  }, [edges, nodes, past, selectedId, setEdges, setNodes])

  const redo = useCallback(() => {
    const next = future[future.length - 1]
    if (!next) return
    setPast((current) => [...current, { nodes, edges, selectedId }])
    setFuture((current) => current.slice(0, -1))
    setNodes(next.nodes)
    setEdges(next.edges)
    setSelectedId(next.selectedId)
  }, [edges, future, nodes, selectedId, setEdges, setNodes])

  const addTable = useCallback(() => {
    saveHistory()
    const count = nodes.filter((node) => node.id.startsWith('new_table')).length + 1
    const id = `new_table_${count}`
    const newNode: TableNodeType = {
      id,
      type: 'table',
      position: { x: 290 + count * 30, y: 210 + count * 30 },
      data: {
        name: `new_table_${count}`,
        description: 'A new table in your database schema.',
        columns: [
          { name: 'id', type: 'INT', key: 'PK' },
          { name: 'created_at', type: 'TIMESTAMP' },
        ],
      },
    }
    setNodes((current) => [...current, newNode])
    setSelectedId(id)
    onToast(t('toast.tableAdded', { name: newNode.data.name }))
  }, [nodes, onToast, saveHistory, setNodes, t])

  const addColumn = useCallback(() => {
    if (!selectedId) return
    saveHistory()
    setNodes((current) =>
      current.map((node) => node.id === selectedId
        ? { ...node, data: { ...node.data, columns: [...node.data.columns, { name: `column_${node.data.columns.length}`, type: 'VARCHAR(255)', nullable: true }] } }
        : node),
    )
    onToast(t('toast.columnAdded'))
  }, [onToast, saveHistory, selectedId, setNodes, t])

  const requestRelationship = useCallback(() => {
    if (!selectedId) {
      onToast(t('toast.selectTableFirst'))
      return
    }
    const target = nodes.find((node) =>
      node.id !== selectedId && !edges.some((edge) =>
        (edge.source === selectedId && edge.target === node.id) || (edge.source === node.id && edge.target === selectedId),
      ),
    )
    if (!target) {
      onToast(t('toast.noUnconnected'))
      return
    }
    setRelationshipTarget(target.id)
    setRelationshipCardinality('1:N')
    setRelationshipOpen(true)
  }, [edges, nodes, onToast, selectedId, t])

  const addRelationship = useCallback(() => {
    const target = nodes.find((node) => node.id === relationshipTarget)
    if (!selectedId || !target || target.id === selectedId) {
      onToast(t('toast.chooseDifferent'))
      return
    }
    if (edges.some((edge) =>
      (edge.source === selectedId && edge.target === target.id) || (edge.source === target.id && edge.target === selectedId),
    )) {
      setRelationshipOpen(false)
      onToast(t('toast.alreadyConnected'))
      return
    }
    saveHistory()
    const id = `${selectedId}-${target.id}-${Date.now()}`
    setEdges((current) => [...current, {
      id,
      source: selectedId,
      target: target.id,
      label: relationshipCardinality,
      type: 'smoothstep',
    }])
    setRelationshipOpen(false)
    onToast(t('toast.relAdded', { source: selectedId, target: target.id }))
  }, [edges, nodes, onToast, relationshipCardinality, relationshipTarget, saveHistory, selectedId, setEdges, t])

  const importSql = useCallback(async (file?: File) => {
    if (!file) return
    try {
      const sql = await file.text()
      const statements = [...sql.matchAll(/CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+["`]?([a-zA-Z0-9_]+)["`]?\s*\(([\s\S]*?)\)\s*;/gi)]
      if (statements.length === 0) {
        onToast(t('toast.noCreateTable'))
        return
      }
      const imported: TableNodeType[] = statements.map((statement, index) => {
        const name = statement[1]
        const columns = splitSqlDefinitions(statement[2])
          .map((definition) => {
            const column = definition.trim().match(/^["`]?([a-zA-Z0-9_]+)["`]?\s+([a-zA-Z]+(?:\s*\([^)]*\))?)/)
            if (!column || /^(PRIMARY|FOREIGN|CONSTRAINT|UNIQUE|KEY|INDEX|CHECK)$/i.test(column[1])) return undefined
            return {
              name: column[1],
              type: column[2].replace(/\s+/g, '').toUpperCase(),
              key: /\bPRIMARY\s+KEY\b/i.test(definition) ? 'PK' as const : /\bREFERENCES\b/i.test(definition) ? 'FK' as const : undefined,
              unique: /\bUNIQUE\b/i.test(definition),
              nullable: /\bNOT\s+NULL\b/i.test(definition) ? false : undefined,
            }
          })
          .filter((column) => column !== undefined)
        return {
        id: `import_${name}_${Date.now()}_${index}`,
        type: 'table',
        position: { x: 130 + (index % 3) * 330, y: 120 + Math.floor(index / 3) * 300 },
        data: {
          name,
          description: 'Imported from SQL file.',
          columns: columns.length ? columns : [{ name: 'id', type: 'INT', key: 'PK' }],
        },
        }
      })
      saveHistory()
      setNodes((current) => [...current, ...imported])
      setSelectedId(imported[0].id)
      onToast(t('toast.imported', { count: imported.length, file: file.name }))
    } catch (error) {
      onToast(error instanceof Error ? `${t('toast.couldNotRead')}: ${error.message}` : t('toast.couldNotRead'))
    }
  }, [onToast, saveHistory, setNodes, t])

  const generateSql = useCallback(() => {
    const sql = buildSql(nodes, edges)
    const blob = new Blob([sql], { type: 'text/sql;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'e-commerce-database.sql'
    link.click()
    URL.revokeObjectURL(url)
    onToast(t('toast.sqlDownloaded'))
  }, [edges, nodes, onToast, t])

  const autoLayout = useCallback(() => {
    saveHistory()
    setNodes((current) => current.map((node, index) => ({
      ...node,
      position: { x: widths[index % 3], y: heights[Math.floor(index / 3) % 2] + Math.floor(index / 6) * 285 },
    })))
    window.setTimeout(() => fitView({ padding: 0.2, duration: 250 }), 30)
  }, [fitView, saveHistory, setNodes])

  const runAnalysis = useCallback(() => {
    onToast(t('toast.analysisDone', { tables: nodes.length, relations: edges.length }))
  }, [edges.length, nodes.length, onToast, t])

  const onNodeClick = useCallback((_: React.MouseEvent, node: TableNodeType) => {
    setSelectedId(node.id)
    setNodes((current) => current.map((item) => ({ ...item, selected: item.id === node.id })))
  }, [setNodes])

  const onPaneClick = useCallback(() => {
    setSelectedId('')
    setNodes((current) => current.map((item) => ({ ...item, selected: false })))
  }, [setNodes])

  const summary = useMemo(
    () => t('dz.summary', { tables: nodes.length, relations: edges.length }),
    [edges.length, nodes.length, t],
  )
  const onNodeDragStart = useCallback(() => saveHistory(), [saveHistory])

  useEffect(() => {
    onContextChange({
      projectName: 'E-commerce Database',
      dialect: 'MySQL',
      tables: nodes.map((node) => ({
        id: node.id,
        name: node.data.name,
        columns: node.data.columns.map((column) => ({ ...column })),
      })),
      relationships: edges.map((edge) => ({
        id: edge.id,
        sourceTable: edge.source,
        targetTable: edge.target,
        cardinality: typeof edge.label === 'string' ? edge.label : '1:N',
      })),
      sqlSchema: buildSql(nodes, edges),
    })
  }, [edges, nodes, onContextChange])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        window.localStorage.setItem(DIAGRAM_KEY, JSON.stringify({ nodes, edges }))
      } catch {
        // storage unavailable; the diagram stays in memory only
      }
    }, 400)
    return () => window.clearTimeout(timer)
  }, [edges, nodes])

  return (
    <div className={`designer-page ${detailOpen ? '' : 'designer-no-detail'}`}>
      <div className="page-heading">
        <div className="page-heading-main">
          <div className="page-title-line"><h1>{t('dz.title')}</h1><span className="compat-badge"><span /> {t('dz.compat')}</span></div>
          <div className="project-line"><span className="project-dot" /> E-commerce Database <ChevronDown size={14} /><span className="project-divider" /> <span className="project-updated">{t('dz.lastEdited')}</span></div>
        </div>
        <div className="page-heading-actions">
          <button type="button" className="button button-secondary" onClick={() => importRef.current?.click()}><FileUp size={15} /> {t('dz.importSql')}</button>
          <input ref={importRef} className="visually-hidden" type="file" accept=".sql,text/plain" onChange={(event) => { void importSql(event.target.files?.[0]); event.currentTarget.value = '' }} />
          <button type="button" className="button button-secondary" onClick={openSqlPreview}><Code2 size={15} /> {t('dz.generateSql')}</button>
          <button type="button" className="button button-primary" onClick={runAnalysis}><Sparkles size={15} /> {t('dz.runAnalysis')}</button>
        </div>
      </div>

      <div className="designer-toolbar">
        <div className="toolbar-group zoom-group">
          <button type="button" className="tool-button" title={t('dz.zoomOut')} aria-label={t('dz.zoomOut')} onClick={() => zoomOut()}><Minus size={15} /></button>
          <button type="button" className="zoom-value" onClick={() => fitView({ padding: 0.2 })}>{zoom}%</button>
          <button type="button" className="tool-button" title={t('dz.zoomIn')} aria-label={t('dz.zoomIn')} onClick={() => zoomIn()}><Plus size={15} /></button>
        </div>
        <span className="toolbar-divider" />
        <button type="button" className="tool-action" onClick={autoLayout}><LayoutGrid size={15} /> {t('dz.autoLayout')}</button>
        <span className="toolbar-divider" />
        <button type="button" className="tool-action" onClick={addTable}><Plus size={15} /> {t('dz.addTable')}</button>
        <button type="button" className="tool-action" onClick={requestRelationship}><GitBranch size={15} /> {t('dz.addRelationship')}</button>
        <div className="toolbar-spacer" />
        <button type="button" className="tool-button history-disabled" title={t('dz.undo')} aria-label={t('dz.undo')} disabled={past.length === 0} onClick={undo}><Undo2 size={15} /></button>
        <button type="button" className="tool-button history-disabled" title={t('dz.redo')} aria-label={t('dz.redo')} disabled={future.length === 0} onClick={redo}><Redo2 size={15} /></button>
        <span className="toolbar-divider toolbar-end-divider" />
        <button type="button" className="tool-button" onClick={onToggleDetail} title={detailOpen ? t('dz.hideDetails') : t('dz.showDetails')} aria-label={detailOpen ? t('dz.hideDetails') : t('dz.showDetails')}>{detailOpen ? <X size={15} /> : <Eye size={15} />}</button>
      </div>

      <div className="workspace-grid">
        <section className="canvas-shell" aria-label={t('dz.canvasAria')}>
          <div className="canvas-label"><span className="canvas-indicator" /> {t('dz.diagram')} <span className="canvas-summary">{summary}</span></div>
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onNodeClick={onNodeClick}
            onPaneClick={onPaneClick}
            onNodeDragStart={onNodeDragStart}
            fitView
            fitViewOptions={{ padding: 0.2 }}
            minZoom={0.25}
            maxZoom={1.6}
            defaultEdgeOptions={{ type: 'smoothstep' }}
          >
            <Background variant={BackgroundVariant.Dots} gap={18} size={1} />
            <Controls showInteractive={false} position="bottom-left" />
            <MiniMap position="bottom-right" pannable zoomable />
          </ReactFlow>
          <div className="canvas-help"><CircleHelp size={13} /> {t('dz.hintDrag')} <span>·</span> {t('dz.hintZoom')}</div>
        </section>
        {detailOpen && <DetailPanel table={selectedTable} edges={edges} onClose={onToggleDetail} onAddColumn={addColumn} onAddRelationship={requestRelationship} />}
      </div>
      {showSql && <SqlPreview nodes={nodes} edges={edges} onClose={() => setShowSql(false)} onDownload={generateSql} onToast={onToast} />}
      {relationshipOpen && <RelationshipModal
        nodes={nodes}
        edges={edges}
        sourceId={selectedId}
        targetId={relationshipTarget}
        cardinality={relationshipCardinality}
        onTargetChange={setRelationshipTarget}
        onCardinalityChange={setRelationshipCardinality}
        onClose={() => setRelationshipOpen(false)}
        onCreate={addRelationship}
      />}
    </div>
  )
}

function RelationshipModal({ nodes, edges, sourceId, targetId, cardinality, onTargetChange, onCardinalityChange, onClose, onCreate }: {
  nodes: TableNodeType[]
  edges: RelationEdge[]
  sourceId: string
  targetId: string
  cardinality: string
  onTargetChange: (value: string) => void
  onCardinalityChange: (value: string) => void
  onClose: () => void
  onCreate: () => void
}) {
  const { t } = useI18n()
  const candidates = nodes.filter((node) =>
    node.id !== sourceId && !edges.some((edge) =>
      (edge.source === sourceId && edge.target === node.id) || (edge.source === node.id && edge.target === sourceId),
    ),
  )
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <section className="sql-modal relationship-modal" role="dialog" aria-modal="true" aria-labelledby="relationship-title">
        <div className="modal-heading">
          <div><span className="eyebrow">{t('dz.modalEyebrow')}</span><h2 id="relationship-title">{t('dz.relTitle')}</h2></div>
          <button type="button" className="icon-button" onClick={onClose} aria-label={t('dz.closeRel')}><X size={17} /></button>
        </div>
        <p className="relationship-modal-copy">{t('dz.relCopy')}</p>
        <label className="form-field"><span>{t('dz.fromTable')}</span><div className="relationship-source"><Database size={15} /> {nodes.find((node) => node.id === sourceId)?.data.name ?? t('dz.selectTable')}</div></label>
        <label className="form-field"><span>{t('dz.toTable')}</span><div className="select-wrap"><Database size={15} /><select value={targetId} onChange={(event) => onTargetChange(event.target.value)}>{candidates.map((node) => <option value={node.id} key={node.id}>{node.data.name}</option>)}</select><ChevronDown size={14} /></div></label>
        <label className="form-field"><span>{t('dz.cardinality')}</span><div className="select-wrap"><GitBranch size={15} /><select value={cardinality} onChange={(event) => onCardinalityChange(event.target.value)}><option>1:N</option><option>1:1</option><option>N:N</option></select><ChevronDown size={14} /></div></label>
        <div className="modal-footer relationship-modal-footer"><span>{t('dz.relHint')}</span><div><button type="button" className="button button-secondary" onClick={onClose}>{t('dz.cancel')}</button><button type="button" className="button button-primary" onClick={onCreate}><GitBranch size={14} /> {t('dz.addRelationship')}</button></div></div>
      </section>
    </div>
  )
}

function SqlPreview({ nodes, edges, onClose, onDownload, onToast }: { nodes: TableNodeType[]; edges: RelationEdge[]; onClose: () => void; onDownload: () => void; onToast: (message: string) => void }) {
  const { t } = useI18n()
  const sql = buildSql(nodes, edges)
  const copySql = async () => {
    try {
      if (!navigator.clipboard) throw new Error(t('toast.clipboardUnavailable'))
      await navigator.clipboard.writeText(sql)
      onToast(t('toast.sqlCopied'))
    } catch (error) {
      onToast(error instanceof Error ? error.message : t('toast.couldNotCopy'))
    }
  }
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <section className="sql-modal" role="dialog" aria-modal="true" aria-labelledby="sql-preview-title">
        <div className="modal-heading">
          <div><span className="eyebrow">{t('dz.sqlEyebrow')}</span><h2 id="sql-preview-title">{t('dz.sqlTitle')}</h2></div>
          <button type="button" className="icon-button" onClick={onClose} aria-label={t('dz.closePreview')}><X size={17} /></button>
        </div>
        <div className="sql-filebar"><span><Code2 size={14} /> e-commerce-database.sql</span><button type="button" className="text-button" onClick={() => { void copySql() }}><Copy size={13} /> {t('dz.copy')}</button></div>
        <pre className="sql-preview-code"><code>{sql}</code></pre>
        <div className="modal-footer"><span>{t('dz.sqlFoot')}</span><button type="button" className="button button-primary" onClick={onDownload}><Download size={15} /> {t('dz.downloadSql')}</button></div>
      </section>
    </div>
  )
}

function buildSql(nodes: TableNodeType[], edges: RelationEdge[]) {
  return nodes.map((node) => {
    const columns = node.data.columns.map((column) => {
      const key = column.key === 'PK' ? ' PRIMARY KEY' : ''
      const notNull = column.nullable === false || column.key === 'PK' ? ' NOT NULL' : ''
      return `  ${column.name} ${column.type}${notNull}${key}`
    })
    edges.filter((edge) => edge.target === node.id).forEach((edge) => {
      const parent = nodes.find((candidate) => candidate.id === edge.source)
      const foreignKey = parent && node.data.columns.find((column) => column.key === 'FK' && column.name.toLowerCase().startsWith(parent.data.name.replace(/s$/, '').toLowerCase()))
      if (parent && foreignKey) columns.push(`  FOREIGN KEY (${foreignKey.name}) REFERENCES ${parent.data.name}(id)`)
    })
    return `CREATE TABLE ${node.data.name} (\n${columns.join(',\n')}\n);`
  }).join('\n\n')
}

function splitSqlDefinitions(value: string) {
  const definitions: string[] = []
  let current = ''
  let depth = 0
  for (const character of value) {
    if (character === '(') depth += 1
    if (character === ')') depth -= 1
    if (character === ',' && depth === 0) {
      if (current.trim()) definitions.push(current.trim())
      current = ''
    } else {
      current += character
    }
  }
  if (current.trim()) definitions.push(current.trim())
  return definitions
}
