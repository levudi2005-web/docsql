import type { Edge, Node } from '@xyflow/react'
import type { DbmsId } from './dbms'
import { distributeConceptPorts, resolveColumnHandleId } from './handles'
import { deriveDfd, deriveLogical, finalizeModel } from './normalizer'
import type { RelationEdge, TableNodeType } from '../types'
import type {
  ConceptualEntity,
  LogicalEntity,
  UnifiedColumn,
  UnifiedDatabaseModel,
  UnifiedTable,
} from './types'
import { parseCanonical } from './typeMapper'
import { safeName, uid } from './utils'

export type ModelView = 'mcd' | 'mld' | 'mpd' | 'erd' | 'dfd'

export type ConceptNodeData = {
  name: string
  description?: string
  attributes: Array<{ name: string; type?: string; key?: string }>
  kind: 'entity' | 'process' | 'dataStore' | 'external'
  badge?: string
}

export type ConceptNodeType = Node<ConceptNodeData, 'concept'>

export type ViewDiagram = {
  nodes: Array<TableNodeType | ConceptNodeType>
  edges: RelationEdge[]
  view: ModelView
}

function singular(name: string): string {
  if (name.endsWith('ies')) return `${name.slice(0, -3)}y`
  if (name.endsWith('ses')) return name.slice(0, -2)
  if (name.endsWith('s')) return name.slice(0, -1)
  return name
}

function edgeCardinality(label: unknown): string {
  if (typeof label === 'string' && /1:1|1:N|N:1|N:N/.test(label)) return label.match(/1:1|1:N|N:1|N:N/)![0]
  return '1:N'
}

export function modelFromDiagram(
  nodes: TableNodeType[],
  edges: RelationEdge[],
  dbms: DbmsId,
  name: string,
  options: { projectId?: string; descriptionMap?: Record<string, string> } = {},
): UnifiedDatabaseModel {
  const tables: UnifiedTable[] = nodes.map((node) => {
    const columns: UnifiedColumn[] = node.data.columns.map((column, index) => {
      const canonical = parseCanonical(column.type, dbms)
      const metadata: Record<string, unknown> = {}
      if (column.key === 'FK') metadata.foreignKey = true
      return {
        id: `${node.id}_col_${index}_${column.name}`,
        name: column.name,
        dataType: column.type.toUpperCase().replace(/\s+/g, ' '),
        canonicalType: canonical,
        originalType: column.type,
        nullable: column.key === 'PK' ? false : column.nullable !== false,
        primaryKey: column.key === 'PK' || undefined,
        unique: column.unique || undefined,
        metadata: Object.keys(metadata).length ? metadata : undefined,
      }
    })
    const primaryKey = columns.filter((column) => column.primaryKey).map((column) => column.name)
    return {
      id: node.id,
      name: node.data.name,
      description: node.data.description,
      columns,
      primaryKey,
      foreignKeys: [],
      uniques: columns.filter((column) => column.unique).map((column) => ({ id: uid('uniq'), columns: [column.name] })),
      checks: [],
      indexes: [],
      position: { ...node.position },
      metadata: {},
    }
  })
  const tableById = new Map(tables.map((table) => [table.id, table]))
  const tableByName = new Map(tables.map((table) => [table.name.toLowerCase(), table]))
  const usedFkColumns = new Set<string>()

  for (const edge of edges) {
    const sourceTable = tableById.get(edge.source)
    const targetTable = tableById.get(edge.target)
    if (!sourceTable || !targetTable) continue
    const cardinality = edgeCardinality(edge.label)
    if (cardinality === 'N:N') {
      const junctionId = `jn_${edge.source}_${edge.target}`
      if (tableById.has(junctionId)) continue
      const sourceKey = sourceTable.primaryKey[0] ?? sourceTable.columns[0]?.name ?? 'id'
      const targetKey = targetTable.primaryKey[0] ?? targetTable.columns[0]?.name ?? 'id'
      const sourceCol = sourceTable.columns.find((column) => column.name === sourceKey)
      const targetCol = targetTable.columns.find((column) => column.name === targetKey)
      const sourceFkCol = `${singular(sourceTable.name)}_${sourceKey}`
      const targetFkCol = `${singular(targetTable.name)}_${targetKey}`
      const sourcePosition = nodes.find((node) => node.id === edge.source)?.position ?? { x: 200, y: 160 }
      const targetPosition = nodes.find((node) => node.id === edge.target)?.position ?? { x: 600, y: 160 }
      const junction: UnifiedTable = {
        id: junctionId,
        name: `${sourceTable.name}_${targetTable.name}`,
        description: `Junction table for N:N relationship between ${sourceTable.name} and ${targetTable.name}.`,
        columns: [
          {
            id: `${junctionId}_col_0_${sourceFkCol}`,
            name: sourceFkCol,
            dataType: (sourceCol?.dataType ?? 'INT').toUpperCase(),
            canonicalType: sourceCol?.canonicalType,
            originalType: sourceCol?.originalType,
            nullable: false,
            primaryKey: true,
            metadata: { foreignKey: true },
          },
          {
            id: `${junctionId}_col_1_${targetFkCol}`,
            name: targetFkCol,
            dataType: (targetCol?.dataType ?? 'INT').toUpperCase(),
            canonicalType: targetCol?.canonicalType,
            originalType: targetCol?.originalType,
            nullable: false,
            primaryKey: true,
            metadata: { foreignKey: true },
          },
        ],
        primaryKey: [sourceFkCol, targetFkCol],
        foreignKeys: [
          { id: uid('fk'), name: `fk_${junctionId}_${sourceTable.name}`, columns: [sourceFkCol], refTable: sourceTable.name, refColumns: [sourceKey] },
          { id: uid('fk'), name: `fk_${junctionId}_${targetTable.name}`, columns: [targetFkCol], refTable: targetTable.name, refColumns: [targetKey] },
        ],
        uniques: [],
        checks: [],
        indexes: [],
        position: { x: Math.round((sourcePosition.x + targetPosition.x) / 2), y: Math.round((sourcePosition.y + targetPosition.y) / 2) + 40 },
        metadata: {},
      }
      tables.push(junction)
      tableById.set(junction.id, junction)
      tableByName.set(junction.name.toLowerCase(), junction)
      continue
    }
    const parent = tableByName.get(sourceTable.name.toLowerCase()) ?? sourceTable
    const fkCandidates = targetTable.columns.filter((column) => {
      const key = `${targetTable.id}:${column.name}`
      return !usedFkColumns.has(key) && column.metadata?.foreignKey === true
    })
    const parentKey = parent.name.replace(/s$/, '').toLowerCase()
    const matched = fkCandidates.find((column) => {
      const name = column.name.toLowerCase()
      return name.startsWith(parentKey) || name.startsWith(parent.name.toLowerCase()) || name.startsWith(singular(parent.name).toLowerCase())
    })
    const fkColumn = matched ?? fkCandidates[0]
    if (!fkColumn) {
      const sourceKey = parent.primaryKey[0] ?? parent.columns[0]?.name ?? 'id'
      const parentKeyColumn = parent.columns.find((column) => column.name === sourceKey)
      const newName = `${singular(parent.name)}_${sourceKey}`
      if (!targetTable.columns.some((column) => column.name.toLowerCase() === newName.toLowerCase())) {
        targetTable.columns.push({
          id: `${targetTable.id}_col_${targetTable.columns.length}_${newName}`,
          name: newName,
          dataType: (parentKeyColumn?.dataType ?? 'INT').toUpperCase(),
          canonicalType: parentKeyColumn?.canonicalType,
          originalType: parentKeyColumn?.originalType,
          nullable: true,
          metadata: { foreignKey: true },
        })
      }
    }
    const chosen = fkColumn ?? targetTable.columns.find((column) => column.name.toLowerCase() === `${singular(parent.name)}_${parent.primaryKey[0] ?? 'id'}`.toLowerCase())
    if (!chosen) continue
    usedFkColumns.add(`${targetTable.id}:${chosen.name}`)
    chosen.metadata = { ...(chosen.metadata ?? {}), foreignKey: true }
    const refColumns = parent.primaryKey.length ? [...parent.primaryKey] : parent.columns[0] ? [parent.columns[0].name] : ['id']
    targetTable.foreignKeys.push({
      id: `fk_${edge.id}`,
      name: `fk_${targetTable.name}_${chosen.name}_${parent.name}`,
      columns: [chosen.name],
      refTable: parent.name,
      refColumns,
    })
    if (cardinality === '1:1') {
      chosen.unique = true
      if (!targetTable.uniques.some((item) => item.columns.length === 1 && item.columns[0].toLowerCase() === chosen.name.toLowerCase())) {
        targetTable.uniques.push({ id: uid('uniq'), columns: [chosen.name] })
      }
    }
  }

  const layout: Record<string, { x: number; y: number }> = {}
  for (const table of tables) {
    if (table.position) layout[table.id] = { ...table.position }
  }
  const model: UnifiedDatabaseModel = {
    id: uid('model'),
    projectId: options.projectId,
    name,
    dbms,
    version: '1',
    tables,
    views: [],
    enums: [],
    conceptual: { entities: [], associations: [], businessRules: [] },
    logical: { entities: [], relations: [] },
    metadata: {
      unsupported: [],
      preservedStatements: [],
      layout,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      ...(options.descriptionMap ? { descriptionMap: options.descriptionMap } : {}),
    },
  }
  const finalized = finalizeModel(model, { derive: true })
  for (const entity of finalized.conceptual.entities) {
    const table = finalized.tables.find((item) => item.id === entity.tableId)
    if (table?.position) {
      entity.position = { ...table.position }
      layout[entity.id] = { ...table.position }
    }
  }
  finalized.metadata.layout = layout
  return finalized
}

function tableNodeFrom(table: UnifiedTable, model: UnifiedDatabaseModel, position: { x: number; y: number }): TableNodeType {
  const fkColumns = new Set(table.foreignKeys.flatMap((fk) => fk.columns.map((name) => name.toLowerCase())))
  return {
    id: table.id,
    type: 'table',
    position,
    data: {
      name: table.name,
      description: table.description ?? `Physical table in ${model.dbms}.`,
      columns: table.columns.map((column) => ({
        name: column.name,
        type: column.dataType,
        key: column.primaryKey || table.primaryKey.some((pk) => pk.toLowerCase() === column.name.toLowerCase())
          ? 'PK'
          : fkColumns.has(column.name.toLowerCase())
            ? 'FK'
            : undefined,
        unique: column.unique || table.uniques.some((unique) => unique.columns.length === 1 && unique.columns[0].toLowerCase() === column.name.toLowerCase()),
        nullable: column.nullable,
      })),
    },
  }
}

export function buildViewDiagram(model: UnifiedDatabaseModel, view: ModelView): ViewDiagram {
  const layout = model.metadata.layout ?? {}
  const fallbackPosition = (index: number) => ({ x: 80 + (index % 3) * 360, y: 80 + Math.floor(index / 3) * 320 })

  if (view === 'mcd') {
    const conceptual = model.conceptual?.entities?.length ? model.conceptual : finalizeModel(model, { derive: true }).conceptual
    const entities = conceptual.entities
    const nodes: ConceptNodeType[] = entities.map((entity: ConceptualEntity, index) => ({
      id: entity.id,
      type: 'concept',
      position: entity.position ?? layout[entity.id] ?? (entity.tableId ? layout[entity.tableId] : undefined) ?? fallbackPosition(index),
      data: {
        name: entity.name,
        description: entity.description,
        kind: 'entity',
        badge: `${entity.attributes.length} attr`,
        attributes: entity.attributes.map((attribute) => ({
          name: attribute.name,
          type: attribute.dataType,
          key: attribute.primary ? 'PK' : undefined,
        })),
      },
    }))
    const edges: RelationEdge[] = distributeConceptPorts(conceptual.associations.map((association) => ({
      id: association.id,
      source: association.sourceEntityId,
      target: association.targetEntityId,
      label: association.cardinality,
      type: 'relation',
    })))
    return { nodes, edges, view }
  }

  if (view === 'dfd') {
    const dfd = model.dfd ?? deriveDfd(model, model.conceptual)
    const columns: Record<string, number> = { external: 60, process: 380, dataStore: 700 }
    const rowByKind: Record<string, number> = { external: 0, process: 0, dataStore: 0 }
    const nodes: ConceptNodeType[] = dfd.nodes.map((node) => {
      const row = rowByKind[node.kind] ?? 0
      rowByKind[node.kind] = row + 1
      const position = node.position ?? layout[node.id] ?? {
        x: columns[node.kind] ?? 380,
        y: 80 + row * 150 + (node.kind === 'process' ? 30 : 0),
      }
      return {
        id: node.id,
        type: 'concept',
        position,
        data: {
          name: node.name,
          description: node.description,
          kind: node.kind,
          badge: node.kind === 'process' ? 'PROCESS' : node.kind === 'dataStore' ? 'DATA STORE' : 'EXTERNAL',
          attributes: [],
        },
      }
    })
    const edges: RelationEdge[] = distributeConceptPorts(dfd.flows.map((flow) => ({
      id: flow.id,
      source: flow.source,
      target: flow.target,
      label: flow.label,
      type: 'relation',
    })))
    return { nodes, edges, view }
  }

  if (view === 'mld') {
    const logical = model.logical?.entities?.length ? model.logical : deriveLogical(model, model.conceptual)
    const tableById = new Map(model.tables.map((table) => [table.id, table]))
    const nodes: TableNodeType[] = logical.entities.map((entity: LogicalEntity, index) => {
      const table = entity.tableId ? tableById.get(entity.tableId) : undefined
      return {
        id: entity.id,
        type: 'table',
        position: table?.position ?? layout[entity.id] ?? (table ? layout[table.id] : undefined) ?? fallbackPosition(index),
        data: {
          name: entity.name,
          description: 'Logical entity',
          columns: entity.attributes.map((attribute) => ({
            name: attribute.name,
            type: attribute.dataType,
            key: attribute.primaryKey ? 'PK' : attribute.foreignKey ? 'FK' : undefined,
            nullable: attribute.nullable,
          })),
        },
      }
    })
    const edges: RelationEdge[] = logical.relations.map((relation) => ({
      id: relation.id,
      source: relation.parentEntityId,
      target: relation.childEntityId,
      sourceHandle: resolveColumnHandleId(nodes, relation.parentEntityId, 'source'),
      targetHandle: resolveColumnHandleId(nodes, relation.childEntityId, 'target'),
      label: relation.type,
      type: 'relation',
    }))
    return { nodes, edges, view }
  }

  // mpd + erd
  const nodeIds = new Set(model.tables.map((table) => table.id))
  const tableIdByName = new Map(model.tables.map((table) => [table.name.toLowerCase(), table.id]))
  const nodes: TableNodeType[] = model.tables.map((table, index) => tableNodeFrom(
    table,
    model,
    table.position ?? layout[table.id] ?? layout[table.name] ?? fallbackPosition(index),
  ))
  const associationByFk = new Map(model.conceptual?.associations?.map((assoc) => [assoc.id, assoc]) ?? [])
  const edges: RelationEdge[] = []
  for (const table of model.tables) {
    for (const fk of table.foreignKeys) {
      const sourceId = tableIdByName.get(fk.refTable.toLowerCase()) ?? fk.refTable
      if (!nodeIds.has(sourceId)) continue
      const association = associationByFk.get(`assoc_${fk.id}`)
      const unique = table.uniques.some((item) => item.columns.map((name) => name.toLowerCase()).sort().join(',') === fk.columns.map((name) => name.toLowerCase()).sort().join(','))
      edges.push({
        id: `edge_${fk.id}`,
        source: sourceId,
        target: table.id,
        sourceHandle: resolveColumnHandleId(nodes, sourceId, 'source', fk.refColumns[0]),
        targetHandle: resolveColumnHandleId(nodes, table.id, 'target', fk.columns[0]),
        label: association?.cardinality ?? (unique ? '1:1' : '1:N'),
        type: 'relation',
      })
    }
  }
  return { nodes, edges, view }
}

export function applyDiagramToModel(
  base: UnifiedDatabaseModel,
  nodes: TableNodeType[],
  edges: RelationEdge[],
  dbms: DbmsId,
): UnifiedDatabaseModel {
  const raw = modelFromDiagram(nodes, edges, dbms, base.name, { projectId: base.projectId })
  const baseTableById = new Map(base.tables.map((table) => [table.id, table]))
  const baseTableByName = new Map(base.tables.map((table) => [table.name.toLowerCase(), table]))
  const layout: Record<string, { x: number; y: number }> = { ...(base.metadata.layout ?? {}) }

  for (const table of raw.tables) {
    layout[table.id] = table.position ? { ...table.position } : { x: 80, y: 80 }
    const priorTable = baseTableById.get(table.id) ?? baseTableByName.get(table.name.toLowerCase())
    if (!priorTable) continue
    table.schema = priorTable.schema
    table.comment = priorTable.comment
    table.description = table.description || priorTable.description
    table.checks = priorTable.checks
    table.indexes = priorTable.indexes
    table.metadata = { ...priorTable.metadata, ...table.metadata }
    const priorColumns = new Map(priorTable.columns.map((column) => [column.name.toLowerCase(), column]))
    for (const column of table.columns) {
      const priorColumn = priorColumns.get(column.name.toLowerCase())
      if (!priorColumn) continue
      const sameType = priorColumn.dataType.trim().toUpperCase() === column.dataType.trim().toUpperCase()
      if (sameType) {
        column.canonicalType = priorColumn.canonicalType
        column.originalType = priorColumn.originalType
        column.default = priorColumn.default
        column.generated = priorColumn.generated
        column.identity = priorColumn.identity
        column.autoIncrement = priorColumn.autoIncrement
        column.enumValues = priorColumn.enumValues
        column.comment = priorColumn.comment
        column.collation = priorColumn.collation
        column.charset = priorColumn.charset
        column.metadata = { ...priorColumn.metadata, ...column.metadata }
      }
    }
    // Preserve unique constraints not represented by 1:1 edges
    const seenUnique = new Set(table.uniques.map((item) => item.columns.map((name) => name.toLowerCase()).sort().join(',')))
    for (const priorUnique of priorTable.uniques) {
      const key = priorUnique.columns.map((name) => name.toLowerCase()).sort().join(',')
      if (!seenUnique.has(key)) {
        table.uniques.push(priorUnique)
        seenUnique.add(key)
      }
    }
    // Preserve FK ids/actions when the same foreign key still exists
    for (const fk of table.foreignKeys) {
      const priorFk = priorTable.foreignKeys.find((item) =>
        item.refTable.toLowerCase() === fk.refTable.toLowerCase()
        && item.columns.map((name) => name.toLowerCase()).sort().join(',') === fk.columns.map((name) => name.toLowerCase()).sort().join(','))
      if (priorFk) {
        fk.id = priorFk.id
        fk.name = priorFk.name
        fk.onDelete = priorFk.onDelete
        fk.onUpdate = priorFk.onUpdate
        fk.refColumns = priorFk.refColumns
      }
    }
  }

  const merged: UnifiedDatabaseModel = {
    ...raw,
    id: base.id,
    projectId: base.projectId,
    name: base.name,
    dbms,
    version: base.version,
    views: base.views,
    enums: base.enums,
    dfd: base.dfd?.custom ? base.dfd : raw.dfd,
    metadata: {
      ...base.metadata,
      layout,
      updatedAt: new Date().toISOString(),
    },
  }
  const finalized = finalizeModel(merged, { derive: true, preserveBusinessRules: true })
  finalized.dfd = base.dfd?.custom ? base.dfd : finalized.dfd
  return finalized
}

export function exportDiagramJson(nodes: TableNodeType[], edges: RelationEdge[]) {
  return JSON.stringify({ nodes, edges }, null, 2)
}

export function modelViewLabelKey(view: ModelView): string {
  return `model.view.${view}`
}

export function layoutKeyForTable(table: UnifiedTable): string {
  return `${table.id}:${safeName(table.name)}`
}

export function nodeId(prefix: string): string {
  return uid(prefix)
}

export type AnyDiagramNode = TableNodeType | ConceptNodeType
export type AnyDiagramEdge = Edge<{ label?: string }>
