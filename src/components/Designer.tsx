import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Background,
  BackgroundVariant,
  ConnectionLineType,
  ConnectionMode,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  reconnectEdge,
  useEdgesState,
  useNodesState,
  useReactFlow,
  useViewport,
  type Connection,
  type EdgeChangeset,
  type Node as FlowNodeType,
  type NodeChangeset,
  type NodeTypes,
  type OnReconnect,
} from '@xyflow/react'
import {
  AlertTriangle,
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
  Save,
  ShieldCheck,
  Sparkles,
  Undo2,
  X,
} from 'lucide-react'
import { ConceptNode } from './ConceptNode'
import { DetailPanel } from './DetailPanel'
import { EdgeActionsContext } from './edgeActions'
import { diagramEdgeTypes } from './edgeTypes'
import { ExportMenu } from './ExportMenu'
import { SqlImportDialog } from './SqlImportDialog'
import { TableNode } from './TableNode'
import { useI18n, type TranslationKey } from '../i18n'
import { buildDiagramSvg } from '../lib/diagramExport'
import { slugifyFilename } from '../lib/export'
import { applyDiagramToModel, buildViewDiagram, type ConceptNodeType, type ModelView, type ViewDiagram } from '../model/bridge'
import { DBMS_INFO, type DbmsId } from '../model/dbms'
import { generateSql } from '../model/generator'
import { columnHandleId, parseHandleId, resolveColumnHandleId } from '../model/handles'
import { layoutWithElk, type LayoutResult } from '../model/layout'
import { normalizeParsedModel } from '../model/normalizer'
import { detectDbms, parseSql } from '../model/parser'
import type { RoutePoint } from '../model/routing'
import {
  addProjectVersion,
  createProject,
  getProjectCurrentVersion,
  getProjectModel,
  getStoreSnapshot,
  setActiveProject,
  updateProjectModel,
  useConversionStore,
} from '../model/projectStore'
import type { UnifiedDatabaseModel } from '../model/types'
import { validateSql } from '../model/validator'
import type { AssistantDatabaseContext, Column, RelationEdge, TableNodeType } from '../types'

const nodeTypes: NodeTypes = { table: TableNode, concept: ConceptNode }
const defaultEdgeOptions = { type: 'relation', markerEnd: { type: MarkerType.ArrowClosed } }
const DIAGRAM_KEY = 'docsql.diagram'
const AUTO_LAYOUT_KEY = 'docsql.autolayout'

function persistAutoLayout(on: boolean): void {
  try {
    window.localStorage.setItem(AUTO_LAYOUT_KEY, on ? 'on' : 'off')
  } catch {
    // storage unavailable: the toggle still works for this session
  }
}

function readAutoLayout(): boolean {
  try {
    return window.localStorage.getItem(AUTO_LAYOUT_KEY) !== 'off'
  } catch {
    return true
  }
}

/** Attach (or clear) the route the layout engine picked, leaving the rest of the edge untouched. */
function withRoute(edge: RelationEdge, route?: RoutePoint[]): RelationEdge {
  if (route && route.length > 0) return { ...edge, data: { ...edge.data, route } }
  if (!edge.data?.route) return edge
  return { ...edge, data: { ...edge.data, route: undefined } }
}

/** How many rows a card renders — used to tell whether the diagram structure changed. */
function nodeRowCount(node: TableNodeType | ConceptNodeType): number {
  const data = node.data as { columns?: unknown[]; attributes?: unknown[] }
  return data.columns?.length ?? data.attributes?.length ?? 0
}
const MODEL_VIEWS: ModelView[] = ['mcd', 'mld', 'mpd', 'erd', 'dfd']
const VIEW_KEYS: Record<ModelView, { short: TranslationKey; full: TranslationKey }> = {
  mcd: { short: 'model.view.mcd', full: 'model.view.mcdFull' },
  mld: { short: 'model.view.mld', full: 'model.view.mldFull' },
  mpd: { short: 'model.view.mpd', full: 'model.view.mpdFull' },
  erd: { short: 'model.view.erd', full: 'model.view.erdFull' },
  dfd: { short: 'model.view.dfd', full: 'model.view.dfdFull' },
}

type DiagramSnapshot = { nodes: TableNodeType[]; edges: RelationEdge[]; selectedId: string }

type DesignerProps = {
  detailOpen: boolean
  onToggleDetail: () => void
  onToast: (message: string) => void
  onContextChange: (context: AssistantDatabaseContext) => void
  onOpenConverter: () => void
  /** The personal library dialog lives in `App`; the import dialog points at it. */
  onOpenLibrary: () => void
}

export function Designer(props: DesignerProps) {
  return (
    <ReactFlowProvider>
      <DesignerWorkspace {...props} />
    </ReactFlowProvider>
  )
}

function isEditableView(view: ModelView): boolean {
  return view === 'mpd' || view === 'erd'
}

type RelationEnds = { sourceId: string; targetId: string; sourceColumn?: string; targetColumn?: string }

/** A relationship always runs from the referenced table (PK side) to the referencing table (FK side). */
function normalizeRelation(connection: Connection): RelationEnds {
  const from = parseHandleId(connection.sourceHandle)
  const to = parseHandleId(connection.targetHandle)
  const reversed = from?.side === 'target' && to?.side === 'source'
  return {
    sourceId: reversed ? connection.target : connection.source,
    targetId: reversed ? connection.source : connection.target,
    sourceColumn: reversed ? to?.column : from?.column,
    targetColumn: reversed ? from?.column : to?.column,
  }
}

function DesignerWorkspace({ detailOpen, onToggleDetail, onToast, onContextChange, onOpenConverter, onOpenLibrary }: DesignerProps) {
  const { t } = useI18n()
  const [boot] = useState(() => {
    const store = getStoreSnapshot()
    const project = store.projects.find((item) => item.id === store.activeProjectId) ?? store.projects[0]
    const model = getProjectModel(project)
    const diagram = buildViewDiagram(model, 'mpd')
    return {
      key: `${project.id}:${project.currentVersionId}`,
      projectId: project.id,
      diagram,
    }
  })
  const store = useConversionStore()
  const activeProject = store.projects.find((project) => project.id === store.activeProjectId) ?? store.projects[0]
  const currentVersion = getProjectCurrentVersion(activeProject)
  const loadKey = `${activeProject.id}:${activeProject.currentVersionId}`
  const storedModel = useMemo(() => getProjectModel(activeProject), [activeProject])

  const [nodes, setNodes, onNodesChange] = useNodesState<TableNodeType>(boot.diagram.nodes as TableNodeType[])
  const [edges, setEdges, onEdgesChange] = useEdgesState<RelationEdge>(boot.diagram.edges)
  const [past, setPast] = useState<DiagramSnapshot[]>([])
  const [future, setFuture] = useState<DiagramSnapshot[]>([])
  const [selectedId, setSelectedId] = useState(boot.diagram.nodes[0]?.id ?? '')
  const [view, setView] = useState<ModelView>('mpd')
  const [autoLayout, setAutoLayoutState] = useState(readAutoLayout)
  const [derivedLayout, setDerivedLayout] = useState<{ key: string; nodes: ViewDiagram['nodes']; routes: Record<string, RoutePoint[]> } | null>(null)
  const nodesRef = useRef(nodes)
  const edgesRef = useRef(edges)
  const lastLayoutKeyRef = useRef('')
  // Keep the latest diagram reachable from async layout work and event handlers.
  useEffect(() => {
    nodesRef.current = nodes
    edgesRef.current = edges
  }, [nodes, edges])
  const [showSql, setShowSql] = useState(false)
  const [relationshipOpen, setRelationshipOpen] = useState(false)
  const [relationshipTarget, setRelationshipTarget] = useState('')
  const [relationshipCardinality, setRelationshipCardinality] = useState('1:N')
  const [importOpen, setImportOpen] = useState(false)
  const loadedKeyRef = useRef(boot.key)
  const dirtyRef = useRef(false)
  const pendingRef = useRef<{ projectId: string; dbms: DbmsId; nodes: TableNodeType[]; edges: RelationEdge[] } | null>(null)
  const editable = isEditableView(view)
  const dbms = activeProject.dbms
  const selectedTable = editable ? nodes.find((node) => node.id === selectedId) : undefined
  const { zoomIn, zoomOut, fitView } = useReactFlow()
  const { zoom: zoomFactor } = useViewport()
  const zoom = Math.round(zoomFactor * 100)

  const liveModel = useMemo(
    () => applyDiagramToModel(storedModel, nodes, edges, dbms),
    [storedModel, nodes, edges, dbms],
  )
  const generatedSql = useMemo(() => generateSql(liveModel, dbms), [liveModel, dbms])
  const derivedDiagram = useMemo(
    () => (editable ? null : buildViewDiagram(liveModel, view)),
    [editable, liveModel, view],
  )
  type FlowNode = TableNodeType | ConceptNodeType
  /** Signature of the derived diagram: when it changes, the read-only views are laid out again. */
  const derivedKey = useMemo(() => {
    if (editable || !derivedDiagram) return ''
    const nodesPart = derivedDiagram.nodes.map((node) => `${node.id}:${nodeRowCount(node)}`).join('|')
    const edgesPart = derivedDiagram.edges.map((edge) => `${edge.id}:${edge.source}>${edge.target}`).join('|')
    return `${view}#${nodesPart}#${edgesPart}`
  }, [derivedDiagram, editable, view])

  useEffect(() => {
    if (editable || !derivedDiagram || !derivedKey) return
    if (derivedLayout?.key === derivedKey) return
    let cancelled = false
    void (async () => {
      // Read-only views (MCD, MLD, DFD) are always laid out by the engine, so every wire keeps its lane.
      const result = await layoutWithElk(derivedDiagram.nodes, derivedDiagram.edges, 'RIGHT')
      if (cancelled) return
      setDerivedLayout({ key: derivedKey, nodes: result.nodes, routes: result.routes })
      window.setTimeout(() => fitView({ padding: 0.16, duration: 220 }), 40)
    })()
    return () => {
      cancelled = true
    }
  }, [derivedDiagram, derivedKey, derivedLayout?.key, editable, fitView])

  const readOnlyLayout = !editable && derivedLayout?.key === derivedKey ? derivedLayout : null
  const flowNodes: FlowNode[] = editable
    ? nodes
    : (derivedDiagram?.nodes ?? []).map((node) => {
        const position = readOnlyLayout?.nodes.find((item) => item.id === node.id)?.position
        return position ? { ...node, position } : node
      })
  const flowEdges: RelationEdge[] = editable
    ? edges
    : (derivedDiagram?.edges ?? []).map((edge) => withRoute(edge, readOnlyLayout?.routes[edge.id]))

  const flushPending = useCallback(() => {
    if (!dirtyRef.current) return
    const pending = pendingRef.current
    dirtyRef.current = false
    pendingRef.current = null
    if (!pending) return
    const storedProject = getStoreSnapshot().projects.find((project) => project.id === pending.projectId)
    if (!storedProject) return
    const nextModel = applyDiagramToModel(getProjectModel(storedProject), pending.nodes, pending.edges, pending.dbms)
    updateProjectModel(pending.projectId, nextModel)
    try {
      window.localStorage.setItem(DIAGRAM_KEY, JSON.stringify({ nodes: pending.nodes, edges: pending.edges }))
    } catch {
      // storage unavailable; the store still keeps the model in memory
    }
  }, [])

  useEffect(() => {
    if (loadedKeyRef.current === loadKey) return
    // Persist any pending edits against the project/version that was being edited before switching.
    flushPending()
    loadedKeyRef.current = loadKey
    dirtyRef.current = false
    pendingRef.current = null
    const diagram = buildViewDiagram(getProjectModel(activeProject), 'mpd')
    setNodes(diagram.nodes as TableNodeType[])
    setEdges(diagram.edges)
    setSelectedId(diagram.nodes[0]?.id ?? '')
    setPast([])
    setFuture([])
    setRelationshipOpen(false)
    setView('mpd')
  }, [activeProject, flushPending, loadKey, setEdges, setNodes])

  useEffect(() => {
    if (!dirtyRef.current) return
    pendingRef.current = { projectId: activeProject.id, dbms, nodes, edges }
    const timer = window.setTimeout(() => {
      flushPending()
    }, 500)
    return () => window.clearTimeout(timer)
  }, [nodes, edges, activeProject.id, dbms, flushPending])

  useEffect(() => () => flushPending(), [flushPending])

  const markDirty = useCallback(() => {
    dirtyRef.current = true
  }, [])

  const handleNodesChange = useCallback((changes: NodeChangeset<FlowNode>) => {
    if (changes.toArray().some((change) => change.type === 'position' || change.type === 'remove' || change.type === 'add')) {
      dirtyRef.current = true
    }
    onNodesChange(changes as unknown as NodeChangeset<TableNodeType>)
  }, [onNodesChange])

  const handleEdgesChange = useCallback((changes: EdgeChangeset<RelationEdge>) => {
    if (changes.toArray().some((change) => change.type === 'remove' || change.type === 'add')) {
      dirtyRef.current = true
    }
    onEdgesChange(changes)
  }, [onEdgesChange])

  /** Positions and routes come back from the layout engine as one unit, so cards and wires always agree. */
  const applyElkLayout = useCallback((result: LayoutResult<TableNodeType>) => {
    const positions = new Map(result.nodes.map((node) => [node.id, node.position]))
    setNodes((current) => current.map((node) => {
      const position = positions.get(node.id)
      return position ? { ...node, position } : node
    }))
    setEdges((current) => current.map((edge) => withRoute(edge, result.routes[edge.id])))
  }, [setEdges, setNodes])

  const editableLayoutKey = useMemo(() => {
    if (!editable) return ''
    const nodesPart = nodes.map((node) => `${node.id}:${node.data.columns.length}`).join('|')
    const edgesPart = edges.map((edge) => `${edge.id}:${edge.source}>${edge.target}`).join('|')
    return `${autoLayout ? 'auto' : 'manual'}#${nodesPart}#${edgesPart}`
  }, [autoLayout, editable, edges, nodes])

  useEffect(() => {
    if (!editable || !autoLayout || !editableLayoutKey) return
    if (lastLayoutKeyRef.current === editableLayoutKey) return
    lastLayoutKeyRef.current = editableLayoutKey
    let cancelled = false
    void (async () => {
      // Auto layout re-arranges the cards and hands every relationship its own lane.
      const result = await layoutWithElk(nodesRef.current, edgesRef.current, 'RIGHT')
      if (cancelled) return
      applyElkLayout(result)
      dirtyRef.current = true
      window.setTimeout(() => fitView({ padding: 0.18, duration: 220 }), 30)
    })()
    return () => {
      cancelled = true
    }
  }, [applyElkLayout, autoLayout, editable, editableLayoutKey, fitView])

  const setAutoLayout = useCallback((on: boolean) => {
    setAutoLayoutState(on)
    persistAutoLayout(on)
  }, [])

  const openSqlPreview = useCallback(() => setShowSql(true), [])
  const saveHistory = useCallback(() => {
    setPast((current) => [...current.slice(-29), { nodes, edges, selectedId }])
    setFuture([])
  }, [edges, nodes, selectedId])

  const undo = useCallback(() => {
    const previous = past[past.length - 1]
    if (!previous) return
    dirtyRef.current = true
    setFuture((current) => [...current, { nodes, edges, selectedId }])
    setPast((current) => current.slice(0, -1))
    setNodes(previous.nodes)
    setEdges(previous.edges)
    setSelectedId(previous.selectedId)
  }, [edges, nodes, past, selectedId, setEdges, setNodes])

  const redo = useCallback(() => {
    const next = future[future.length - 1]
    if (!next) return
    dirtyRef.current = true
    setPast((current) => [...current, { nodes, edges, selectedId }])
    setFuture((current) => current.slice(0, -1))
    setNodes(next.nodes)
    setEdges(next.edges)
    setSelectedId(next.selectedId)
  }, [edges, future, nodes, selectedId, setEdges, setNodes])

  const addTable = useCallback(() => {
    if (!editable) return
    saveHistory()
    markDirty()
    const count = nodes.filter((node) => node.id.startsWith('new_table')).length + 1
    const id = `new_table_${Date.now()}_${count}`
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
  }, [editable, markDirty, nodes, onToast, saveHistory, setNodes, t])

  const addColumn = useCallback(() => {
    if (!selectedId || !editable) return
    saveHistory()
    markDirty()
    setNodes((current) =>
      current.map((node) => node.id === selectedId
        ? { ...node, data: { ...node.data, columns: [...node.data.columns, { name: `column_${node.data.columns.length}`, type: 'VARCHAR(255)', nullable: true }] } }
        : node),
    )
    onToast(t('toast.columnAdded'))
  }, [editable, markDirty, onToast, saveHistory, selectedId, setNodes, t])

  const requestRelationship = useCallback(() => {
    if (!editable) return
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
  }, [editable, edges, nodes, onToast, selectedId, t])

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
    markDirty()
    const id = `${selectedId}-${target.id}-${Date.now()}`
    setEdges((current) => [...current, {
      id,
      source: selectedId,
      target: target.id,
      sourceHandle: resolveColumnHandleId(nodes, selectedId, 'source'),
      targetHandle: resolveColumnHandleId(nodes, target.id, 'target'),
      label: relationshipCardinality,
      type: 'relation',
    }])
    setRelationshipOpen(false)
    onToast(t('toast.relAdded', {
      source: nodes.find((node) => node.id === selectedId)?.data.name ?? selectedId,
      target: target.data.name,
    }))
  }, [edges, markDirty, nodes, onToast, relationshipCardinality, relationshipTarget, saveHistory, selectedId, setEdges, t])

  const tableName = useCallback(
    (id: string) => nodes.find((node) => node.id === id)?.data.name ?? id,
    [nodes],
  )

  /** Flag the column a relationship lands on as a foreign key so the model and the diagram agree. */
  const markForeignKeyColumn = useCallback((tableId: string, columnName?: string) => {
    if (!columnName) return
    setNodes((current) => current.map((node) => {
      if (node.id !== tableId) return node
      const target = node.data.columns.find((column) => column.name === columnName)
      if (!target || target.key) return node
      return {
        ...node,
        data: {
          ...node.data,
          columns: node.data.columns.map((column) => (column === target ? { ...column, key: 'FK' as const } : column)),
        },
      }
    }))
  }, [setNodes])

  const resolveRelationHandles = useCallback((connection: Connection) => {
    const ends = normalizeRelation(connection)
    if (!ends.sourceId || !ends.targetId) return null
    return {
      ...ends,
      sourceHandle: resolveColumnHandleId(nodes, ends.sourceId, 'source', ends.sourceColumn) ?? null,
      targetHandle: resolveColumnHandleId(nodes, ends.targetId, 'target', ends.targetColumn) ?? null,
    }
  }, [nodes])

  const isDuplicateRelation = useCallback((edge: RelationEdge, ends: RelationEnds) => (
    edge.source === ends.sourceId && edge.target === ends.targetId
  ) || (
    edge.source === ends.targetId && edge.target === ends.sourceId
  ), [])

  /** Drag a handle from one table onto another to create a relationship. */
  const connectTables = useCallback((connection: Connection) => {
    if (!editable) return
    const ends = resolveRelationHandles(connection)
    if (!ends || ends.sourceId === ends.targetId) {
      onToast(t('toast.chooseDifferent'))
      return
    }
    if (edges.some((edge) => isDuplicateRelation(edge, ends))) {
      onToast(t('toast.alreadyConnected'))
      return
    }
    saveHistory()
    markDirty()
    setEdges((current) => [...current, {
      id: `${ends.sourceId}-${ends.targetId}-${Date.now()}`,
      source: ends.sourceId,
      target: ends.targetId,
      sourceHandle: ends.sourceHandle ?? undefined,
      targetHandle: ends.targetHandle ?? undefined,
      label: '1:N',
      type: 'relation',
    }])
    markForeignKeyColumn(ends.targetId, parseHandleId(ends.targetHandle)?.column)
    onToast(t('toast.relAdded', { source: tableName(ends.sourceId), target: tableName(ends.targetId) }))
  }, [editable, edges, isDuplicateRelation, markDirty, markForeignKeyColumn, onToast, resolveRelationHandles, saveHistory, setEdges, t, tableName])

  const reconnectRelation = useCallback<OnReconnect<RelationEdge>>((oldEdge, connection) => {
    if (!editable) return
    const ends = resolveRelationHandles(connection)
    if (!ends || ends.sourceId === ends.targetId) {
      onToast(t('toast.chooseDifferent'))
      return
    }
    if (edges.some((edge) => edge.id !== oldEdge.id && isDuplicateRelation(edge, ends))) {
      onToast(t('toast.alreadyConnected'))
      return
    }
    saveHistory()
    markDirty()
    setEdges((current) => reconnectEdge(oldEdge, {
      source: ends.sourceId,
      target: ends.targetId,
      sourceHandle: ends.sourceHandle ?? null,
      targetHandle: ends.targetHandle ?? null,
    }, current))
    markForeignKeyColumn(ends.targetId, parseHandleId(ends.targetHandle)?.column)
  }, [editable, edges, isDuplicateRelation, markDirty, markForeignKeyColumn, onToast, resolveRelationHandles, saveHistory, setEdges, t])

  const deleteEdge = useCallback((edgeId: string) => {
    if (!editable) return
    saveHistory()
    markDirty()
    setEdges((current) => current.filter((edge) => edge.id !== edgeId))
    onToast(t('toast.relRemoved'))
  }, [editable, markDirty, onToast, saveHistory, setEdges, t])

  /** Rename a table (ids stay stable so relationships keep pointing at the same card). */
  const renameTable = useCallback((tableId: string, name: string) => {
    if (!editable) return
    if (nodesRef.current.some((node) => node.id !== tableId && node.data.name.toLowerCase() === name.toLowerCase())) {
      onToast(t('toast.duplicateTable'))
      return
    }
    saveHistory()
    markDirty()
    setNodes((current) => current.map((node) => node.id === tableId ? { ...node, data: { ...node.data, name } } : node))
  }, [editable, markDirty, onToast, saveHistory, setNodes, t])

  const describeTable = useCallback((tableId: string, description: string) => {
    if (!editable) return
    saveHistory()
    markDirty()
    setNodes((current) => current.map((node) => node.id === tableId ? { ...node, data: { ...node.data, description } } : node))
  }, [editable, markDirty, saveHistory, setNodes])

  /** Delete a table together with every relationship attached to it. */
  const deleteTable = useCallback((tableId: string) => {
    if (!editable) return
    const table = nodesRef.current.find((node) => node.id === tableId)
    if (!table) return
    saveHistory()
    markDirty()
    const nextSelected = selectedId === tableId
      ? (nodesRef.current.find((node) => node.id !== tableId)?.id ?? '')
      : selectedId
    setNodes((current) => current
      .filter((node) => node.id !== tableId)
      .map((node) => ({ ...node, selected: node.id === nextSelected })))
    setEdges((current) => current.filter((edge) => edge.source !== tableId && edge.target !== tableId))
    setSelectedId(nextSelected)
    onToast(t('toast.tableRemoved', { name: table.data.name }))
  }, [editable, markDirty, onToast, saveHistory, selectedId, setEdges, setNodes, t])

  /** Edit one column: name, type or key flags. Renaming also re-anchors the wires on that row. */
  const updateColumn = useCallback((tableId: string, index: number, patch: Partial<Column>) => {
    if (!editable) return
    const table = nodesRef.current.find((node) => node.id === tableId)
    const column = table?.data.columns[index]
    if (!table || !column) return
    const requestedName = patch.name?.trim()
    if (patch.name !== undefined && !requestedName) return
    if (requestedName && requestedName !== column.name
      && table.data.columns.some((item, position) => position !== index && item.name.toLowerCase() === requestedName.toLowerCase())) {
      onToast(t('toast.duplicateColumn'))
      return
    }
    const nextPatch: Partial<Column> = requestedName ? { ...patch, name: requestedName } : patch
    saveHistory()
    markDirty()
    setNodes((current) => current.map((node) => node.id !== tableId ? node : {
      ...node,
      data: {
        ...node.data,
        columns: node.data.columns.map((item, position) => (position === index ? { ...item, ...nextPatch } : item)),
      },
    }))
    if (nextPatch.name && nextPatch.name !== column.name) {
      const sourceFrom = columnHandleId('source', column.name)
      const sourceTo = columnHandleId('source', nextPatch.name)
      const targetFrom = columnHandleId('target', column.name)
      const targetTo = columnHandleId('target', nextPatch.name)
      setEdges((current) => current.map((edge) => {
        const sourceHandle = edge.source === tableId && edge.sourceHandle === sourceFrom ? sourceTo : edge.sourceHandle
        const targetHandle = edge.target === tableId && edge.targetHandle === targetFrom ? targetTo : edge.targetHandle
        if (sourceHandle === edge.sourceHandle && targetHandle === edge.targetHandle) return edge
        return { ...edge, sourceHandle, targetHandle }
      }))
    }
  }, [editable, markDirty, onToast, saveHistory, setEdges, setNodes, t])

  /** Delete a column and re-point the wires that were anchored to it. */
  const deleteColumn = useCallback((tableId: string, index: number) => {
    if (!editable) return
    const table = nodesRef.current.find((node) => node.id === tableId)
    const column = table?.data.columns[index]
    if (!table || !column) return
    const remaining = table.data.columns.filter((_, position) => position !== index)
    if (remaining.length === 0) {
      onToast(t('toast.lastColumn'))
      return
    }
    saveHistory()
    markDirty()
    const nextNodes = nodesRef.current.map((node) => node.id === tableId
      ? { ...node, data: { ...node.data, columns: remaining } }
      : node)
    setNodes(nextNodes)
    setEdges((current) => current.map((edge) => {
      let next = edge
      if (edge.source === tableId && parseHandleId(edge.sourceHandle)?.column === column.name) {
        const handle = resolveColumnHandleId(nextNodes, tableId, 'source')
        if (handle) next = { ...next, sourceHandle: handle }
      }
      if (edge.target === tableId && parseHandleId(edge.targetHandle)?.column === column.name) {
        const handle = resolveColumnHandleId(nextNodes, tableId, 'target')
        if (handle) next = { ...next, targetHandle: handle }
      }
      return next
    }))
    onToast(t('toast.columnRemoved'))
  }, [editable, markDirty, onToast, saveHistory, setEdges, setNodes, t])

  /** Edit the cardinality of an existing relationship. */
  const updateRelationship = useCallback((edgeId: string, cardinality: string) => {
    if (!editable) return
    saveHistory()
    markDirty()
    setEdges((current) => current.map((edge) => (edge.id === edgeId ? { ...edge, label: cardinality } : edge)))
    onToast(t('toast.relUpdated'))
  }, [editable, markDirty, onToast, saveHistory, setEdges, t])

  const edgeActions = useMemo(() => (editable ? { onDelete: deleteEdge } : {}), [deleteEdge, editable])

  /** Build a project out of SQL, whatever way it arrived (paste, file, library). */
  const importSqlText = useCallback((sql: string, sourceName: string) => {
    try {
      const parsedDbms = detectDbms(sql)
      const parsed = parseSql(sql, parsedDbms)
      if (parsed.model.tables.length === 0) {
        onToast(t('dz.importEmpty'))
        return
      }
      const model = normalizeParsedModel(parsed.model)
      const name = sourceName.replace(/\.sql$/i, '') || `Imported ${DBMS_INFO[parsedDbms].label}`
      const { project } = createProject({
        name,
        dbms: parsedDbms,
        model,
        origin: 'import',
        label: `Imported from ${sourceName}`,
        note: parsed.warnings.length ? parsed.warnings.join(' ') : undefined,
      })
      setImportOpen(false)
      onToast(t('dz.importedProject', { name: project.name, count: model.tables.length }))
    } catch (error) {
      onToast(t('dz.importFailed', { message: error instanceof Error ? error.message : String(error) }))
    }
  }, [onToast, t])

  const downloadSql = useCallback(() => {
    const blob = new Blob([generatedSql], { type: 'text/sql;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${activeProject.name.replace(/[^a-z0-9_-]+/gi, '-').toLowerCase() || 'database'}.sql`
    link.click()
    URL.revokeObjectURL(url)
    onToast(t('toast.sqlDownloaded'))
  }, [activeProject.name, generatedSql, onToast, t])

  /** Flip auto layout on/off. Turning it on re-arranges the cards and re-routes every wire. */
  const toggleAutoLayout = useCallback(() => {
    if (!editable) return
    const next = !autoLayout
    saveHistory()
    markDirty()
    setAutoLayout(next)
    onToast(next ? t('toast.autoLayoutOn') : t('toast.autoLayoutOff'))
  }, [autoLayout, editable, markDirty, onToast, saveHistory, setAutoLayout, t])

  const saveVersion = useCallback(() => {
    const result = addProjectVersion(activeProject.id, liveModel, {
      label: `Snapshot ${currentVersion.number + 1}`,
      note: 'Saved from Database Designer.',
    })
    if (result) onToast(`${t('dz.versionSaved')} · v${result.version.number}`)
  }, [activeProject.id, currentVersion.number, liveModel, onToast, t])

  const runAnalysis = useCallback(() => {
    onToast(t('toast.analysisDone', { tables: nodes.length, relations: edges.length }))
  }, [edges.length, nodes.length, onToast, t])

  const onNodeClick = useCallback((_: React.MouseEvent, node: FlowNodeType) => {
    if (!editable) return
    setSelectedId(node.id)
    setNodes((current) => current.map((item) => ({ ...item, selected: item.id === node.id })))
  }, [editable, setNodes])

  const onPaneClick = useCallback(() => {
    if (!editable) return
    setSelectedId('')
    setNodes((current) => current.map((item) => ({ ...item, selected: false })))
  }, [editable, setNodes])

  const summary = useMemo(
    () => t('dz.summary', { tables: liveModel.tables.length, relations: liveModel.tables.reduce((sum, table) => sum + table.foreignKeys.length, 0) }),
    [liveModel, t],
  )
  const onNodeDragStart = useCallback(() => {
    if (!editable) return
    saveHistory()
    if (autoLayout) {
      // The user takes over the arrangement: stop the engine from snapping the cards back.
      setAutoLayout(false)
      onToast(t('toast.manualLayout'))
    }
    markDirty()
    // Routes computed for the previous positions are no longer valid; the live router takes over.
    setEdges((current) => (current.some((edge) => edge.data?.route) ? current.map((edge) => withRoute(edge)) : current))
  }, [autoLayout, editable, markDirty, onToast, saveHistory, setAutoLayout, setEdges, t])

  useEffect(() => {
    const fkColumns = new Set(liveModel.tables.flatMap((table) => table.foreignKeys.flatMap((fk) => fk.columns.map((name) => name.toLowerCase()))))
    onContextChange({
      projectName: activeProject.name,
      dialect: DBMS_INFO[dbms].label,
      tables: liveModel.tables.map((table) => ({
        id: table.id,
        name: table.name,
        columns: table.columns.map((column) => ({
          name: column.name,
          type: column.dataType,
          key: column.primaryKey || table.primaryKey.some((pk) => pk.toLowerCase() === column.name.toLowerCase())
            ? 'PK'
            : fkColumns.has(column.name.toLowerCase())
              ? 'FK'
              : undefined,
          unique: column.unique,
          nullable: column.nullable,
        })),
      })),
      relationships: liveModel.tables.flatMap((table) => table.foreignKeys.map((fk) => {
        const association = liveModel.conceptual.associations.find((item) => item.id === `assoc_${fk.id}`)
        return {
          id: fk.id,
          sourceTable: fk.refTable,
          targetTable: table.name,
          cardinality: association?.cardinality ?? '1:N',
        }
      })),
      sqlSchema: generatedSql,
    })
  }, [activeProject.name, dbms, generatedSql, liveModel, onContextChange])

  const unsupportedCount = storedModel.metadata.unsupported?.length ?? 0

  return (
    <div className={`designer-page ${detailOpen && editable ? '' : 'designer-no-detail'}`}>
      <div className="page-heading">
        <div className="page-heading-main">
          <div className="page-title-line">
            <h1>{t('dz.title')}</h1>
            <span className="compat-badge"><span /> {DBMS_INFO[dbms].label}</span>
          </div>
          <div className="project-line">
            <span className="project-dot" />
            <div className="select-wrap compact-select project-select">
              <Database size={14} />
              <select
                value={activeProject.id}
                aria-label={t('dz.project')}
                onChange={(event) => setActiveProject(event.target.value)}
              >
                {store.projects.map((project) => (
                  <option key={project.id} value={project.id}>{project.name}</option>
                ))}
              </select>
              <ChevronDown size={13} />
            </div>
            <span className="version-pill">{t('dz.version')} v{currentVersion.number}</span>
            {activeProject.sourceProjectId && (
              <span className="lineage-pill">
                {t('conv.versionOrigin', { source: store.projects.find((project) => project.id === activeProject.sourceProjectId)?.name ?? '—' })}
              </span>
            )}
            {unsupportedCount > 0 && (
              <span className="unsupported-pill"><AlertTriangle size={12} /> {t('dz.unsupportedCount', { count: unsupportedCount })}</span>
            )}
          </div>
        </div>
        <div className="page-heading-actions">
          <button type="button" className="button button-secondary" onClick={() => setImportOpen(true)}><FileUp size={15} /> {t('dz.importSql')}</button>
          <button type="button" className="button button-secondary" onClick={saveVersion}><Save size={15} /> {t('dz.saveVersion')}</button>
          <button type="button" className="button button-secondary" onClick={openSqlPreview}><Code2 size={15} /> {t('dz.generateSql')}</button>
          <button type="button" className="button button-secondary" onClick={onOpenConverter}><Sparkles size={15} /> {t('dz.openConverter')}</button>
          <button type="button" className="button button-primary" onClick={runAnalysis}><Sparkles size={15} /> {t('dz.runAnalysis')}</button>
        </div>
      </div>

      <div className="designer-toolbar designer-toolbar-models">
        <div className="view-tabs" role="tablist" aria-label={t('dz.modelInfo')}>
          {MODEL_VIEWS.map((item) => (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={view === item}
              className={`view-tab ${view === item ? 'view-tab-active' : ''}`}
              title={t(VIEW_KEYS[item].full)}
              onClick={() => setView(item)}
            >
              {t(VIEW_KEYS[item].short)}
            </button>
          ))}
        </div>
        {!editable && <span className="readonly-pill">{t('model.view.readOnly')} · {t(VIEW_KEYS[view].full)}</span>}
        <span className="toolbar-divider" />
        <div className="toolbar-group zoom-group">
          <button type="button" className="tool-button" title={t('dz.zoomOut')} aria-label={t('dz.zoomOut')} onClick={() => zoomOut()}><Minus size={15} /></button>
          <button type="button" className="zoom-value" onClick={() => fitView({ padding: 0.2 })}>{zoom}%</button>
          <button type="button" className="tool-button" title={t('dz.zoomIn')} aria-label={t('dz.zoomIn')} onClick={() => zoomIn()}><Plus size={15} /></button>
        </div>
        <span className="toolbar-divider" />
        <button
          type="button"
          className={`tool-action ${autoLayout ? 'tool-action-active' : ''}`}
          disabled={!editable}
          aria-pressed={autoLayout}
          title={autoLayout ? t('dz.autoLayoutOn') : t('dz.autoLayoutOff')}
          onClick={toggleAutoLayout}
        >
          <LayoutGrid size={15} /> {t('dz.autoLayout')}
        </button>
        <span className="toolbar-divider" />
        <button type="button" className="tool-action" disabled={!editable} onClick={addTable}><Plus size={15} /> {t('dz.addTable')}</button>
        <button type="button" className="tool-action" disabled={!editable} onClick={requestRelationship}><GitBranch size={15} /> {t('dz.addRelationship')}</button>
        <div className="toolbar-spacer" />
        <button type="button" className="tool-button history-disabled" title={t('dz.undo')} aria-label={t('dz.undo')} disabled={!editable || past.length === 0} onClick={undo}><Undo2 size={15} /></button>
        <button type="button" className="tool-button history-disabled" title={t('dz.redo')} aria-label={t('dz.redo')} disabled={!editable || future.length === 0} onClick={redo}><Redo2 size={15} /></button>
        <span className="toolbar-divider toolbar-end-divider" />
        {/* Xuất cả sơ đồ (kể cả phần nằm ngoài khung nhìn): dựng lại từ dữ liệu, không chụp màn hình. */}
        <ExportMenu
          disabled={flowNodes.length === 0}
          onToast={onToast}
          getSource={() => ({
            title: `${activeProject.name} · ${t(VIEW_KEYS[view].full)}`,
            filename: `${slugifyFilename(activeProject.name)}-${view}`,
            diagram: () =>
              buildDiagramSvg(
                flowNodes as Parameters<typeof buildDiagramSvg>[0],
                flowEdges.map((edge) => ({
                  id: edge.id,
                  source: edge.source,
                  target: edge.target,
                  label: typeof edge.label === 'string' ? edge.label : undefined,
                  data: { route: edge.data?.route },
                })),
                document.documentElement.dataset.theme === 'dark',
              ),
          })}
        />
        <button type="button" className="tool-button" onClick={onToggleDetail} title={detailOpen ? t('dz.hideDetails') : t('dz.showDetails')} aria-label={detailOpen ? t('dz.hideDetails') : t('dz.showDetails')}>{detailOpen ? <X size={15} /> : <Eye size={15} />}</button>
      </div>

      <div className="workspace-grid">
        <section className="canvas-shell" aria-label={t('dz.canvasAria')}>
          <div className="canvas-label">
            <span className="canvas-indicator" /> {t('dz.diagram')} · {t(VIEW_KEYS[view].short)}
            <span className="canvas-summary">{summary}</span>
            {!editable && <span className="canvas-readonly">{t('model.view.readOnly')}</span>}
          </div>
          <EdgeActionsContext.Provider value={edgeActions}>
            <ReactFlow<FlowNode, RelationEdge>
              key={`${activeProject.id}:${activeProject.currentVersionId}:${view}`}
              nodes={flowNodes}
              edges={flowEdges}
              nodeTypes={nodeTypes}
              edgeTypes={diagramEdgeTypes}
              onNodesChange={editable ? handleNodesChange : undefined}
              onEdgesChange={editable ? handleEdgesChange : undefined}
              onConnect={editable ? connectTables : undefined}
              onReconnect={editable ? reconnectRelation : undefined}
              onNodeClick={onNodeClick}
              onPaneClick={onPaneClick}
              onNodeDragStart={onNodeDragStart}
              nodesDraggable={editable}
              nodesConnectable={editable}
              edgesReconnectable={editable}
              elementsSelectable={editable}
              connectionMode={ConnectionMode.Loose}
              connectionLineType={ConnectionLineType.SmoothStep}
              deleteKeyCode={editable ? ['Backspace', 'Delete'] : null}
              fitView
              fitViewOptions={{ padding: 0.2 }}
              minZoom={0.2}
              maxZoom={1.6}
              defaultEdgeOptions={defaultEdgeOptions}
            >
              <Background variant={BackgroundVariant.Dots} gap={18} size={1} />
              <Controls showInteractive={false} position="bottom-left" />
              {editable && <MiniMap position="bottom-right" pannable zoomable />}
            </ReactFlow>
          </EdgeActionsContext.Provider>
          <div className="canvas-help">
            <CircleHelp size={13} /> {editable ? <>{t('dz.hintDrag')} <span>·</span> {t('dz.hintConnect')} <span>·</span> {t('dz.hintZoom')}</> : t('model.view.readOnlyHint', { view: t(VIEW_KEYS[view].short) })}
          </div>
        </section>
        {detailOpen && editable && (
          <DetailPanel
            table={selectedTable}
            nodes={nodes}
            edges={edges}
            onClose={onToggleDetail}
            onAddColumn={addColumn}
            onAddRelationship={requestRelationship}
            onRenameTable={renameTable}
            onDescribeTable={describeTable}
            onDeleteTable={deleteTable}
            onUpdateColumn={updateColumn}
            onDeleteColumn={deleteColumn}
            onUpdateRelationship={updateRelationship}
            onDeleteRelationship={deleteEdge}
          />
        )}
      </div>
      {showSql && (
        <SqlPreview
          sql={generatedSql}
          fileName={`${activeProject.name.replace(/[^a-z0-9_-]+/gi, '-').toLowerCase() || 'database'}.sql`}
          dbms={dbms}
          model={liveModel}
          onClose={() => setShowSql(false)}
          onDownload={downloadSql}
          onToast={onToast}
        />
      )}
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
      {importOpen && (
        <SqlImportDialog
          onClose={() => setImportOpen(false)}
          onImport={importSqlText}
          onOpenLibrary={onOpenLibrary}
          onToast={onToast}
        />
      )}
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

function SqlPreview({ sql, fileName, dbms, model, onClose, onDownload, onToast }: {
  sql: string
  fileName: string
  dbms: UnifiedDatabaseModel['dbms']
  model: UnifiedDatabaseModel
  onClose: () => void
  onDownload: () => void
  onToast: (message: string) => void
}) {
  const { t } = useI18n()
  const validation = useMemo(() => validateSql(sql, dbms, model), [sql, dbms, model])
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
        <div className="sql-filebar">
          <span><Code2 size={14} /> {fileName}</span>
          <span className={`validation-pill ${validation.valid ? 'validation-pill-ok' : 'validation-pill-error'}`}>
            {validation.valid ? <ShieldCheck size={13} /> : <AlertTriangle size={13} />}
            {validation.valid ? t('conv.validationValid') : t('conv.validationInvalid')}
          </span>
          <button type="button" className="text-button" onClick={() => { void copySql() }}><Copy size={13} /> {t('dz.copy')}</button>
        </div>
        <pre className="sql-preview-code"><code>{sql}</code></pre>
        {!validation.valid && (
          <div className="sql-validation-errors">
            {validation.errors.map((issue, index) => <span key={`${issue.code}_${index}`}><AlertTriangle size={12} /> {issue.message}</span>)}
          </div>
        )}
        <div className="modal-footer"><span>{t('dz.sqlFoot')}</span><button type="button" className="button button-primary" onClick={onDownload}><Download size={15} /> {t('dz.downloadSql')}</button></div>
      </section>
    </div>
  )
}
