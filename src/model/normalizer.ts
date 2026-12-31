import type { DbmsId } from './dbms'
import type {
  ConceptualAssociation,
  ConceptualAttribute,
  ConceptualEntity,
  DataFlowDiagram,
  DfdFlow,
  DfdNode,
  LogicalAttribute,
  LogicalEntity,
  LogicalRelation,
  UnifiedDatabaseModel,
  UnifiedTable,
} from './types'
import { parseCanonical, renderType } from './typeMapper'
import { cloneModel, safeName } from './utils'

export function isJunctionTable(table: UnifiedTable): boolean {
  if (table.foreignKeys.length !== 2) return false
  const fkColumns = table.foreignKeys.flatMap((fk) => fk.columns)
  if (fkColumns.length !== 2) return false
  if (table.primaryKey.length !== 2) return false
  const pk = new Set(table.primaryKey.map((name) => name.toLowerCase()))
  return fkColumns.every((name) => pk.has(name.toLowerCase()))
}

export function tableDisplayType(table: UnifiedTable, columnName: string, dbms: DbmsId): string {
  const column = table.columns.find((item) => item.name === columnName)
  if (!column) return ''
  if (!column.canonicalType) column.canonicalType = parseCanonical(column.originalType ?? column.dataType, dbms)
  return column.dataType || renderType(column.canonicalType, dbms, { enumName: column.dataType })
}

function isUniqueFk(table: UnifiedTable, columns: string[]): boolean {
  const target = columns.map((name) => name.toLowerCase()).sort().join(',')
  return table.uniques.some((unique) => unique.columns.map((name) => name.toLowerCase()).sort().join(',') === target)
}

function ensurePositions(model: UnifiedDatabaseModel) {
  const layout = model.metadata.layout ?? {}
  for (const table of model.tables) {
    const stored = layout[table.id] ?? layout[table.name]
    if (!table.position && stored) table.position = { ...stored }
  }
}

export function deriveConceptual(model: UnifiedDatabaseModel): UnifiedDatabaseModel['conceptual'] {
  const layout = model.metadata.layout ?? {}
  const tableByName = new Map(model.tables.map((table) => [table.name.toLowerCase(), table]))
  const junctionIds = new Set(model.tables.filter(isJunctionTable).map((table) => table.id))
  const entities: ConceptualEntity[] = []
  const associations: ConceptualAssociation[] = []
  const businessRules: string[] = []
  const entityIdByTable = new Map<string, string>()

  for (const table of model.tables) {
    if (junctionIds.has(table.id)) continue
    const entityId = `ent_${table.id}`
    entityIdByTable.set(table.id, entityId)
    const attributes: ConceptualAttribute[] = table.columns.map((column) => ({
      id: `cattr_${column.id}`,
      name: column.name,
      dataType: column.canonicalType?.kind === 'unknown' ? column.dataType : column.canonicalType?.kind,
      primary: Boolean(column.primaryKey || table.primaryKey.includes(column.name)),
      required: !column.nullable || Boolean(column.primaryKey),
      derivedFrom: column.generated?.expression ? `${table.name}.${column.name}` : undefined,
    }))
    entities.push({
      id: entityId,
      name: table.name,
      tableId: table.id,
      description: table.description,
      attributes,
      position: table.position ?? layout[entityId] ?? layout[`mcd_${table.id}`],
    })
  }

  for (const table of model.tables) {
    if (junctionIds.has(table.id)) {
      const [firstFk, secondFk] = table.foreignKeys
      const sourceTable = tableByName.get(firstFk.refTable.toLowerCase())
      const targetTable = tableByName.get(secondFk.refTable.toLowerCase())
      if (!sourceTable || !targetTable) continue
      const sourceEntityId = entityIdByTable.get(sourceTable.id)
      const targetEntityId = entityIdByTable.get(targetTable.id)
      if (!sourceEntityId || !targetEntityId) continue
      const fkColumnNames = new Set([...firstFk.columns, ...secondFk.columns].map((name) => name.toLowerCase()))
      const attributes: ConceptualAttribute[] = table.columns
        .filter((column) => !fkColumnNames.has(column.name.toLowerCase()))
        .map((column) => ({
          id: `cattr_${column.id}`,
          name: column.name,
          dataType: column.canonicalType?.kind,
          primary: false,
          required: !column.nullable,
        }))
      associations.push({
        id: `assoc_${table.id}`,
        name: table.name,
        sourceEntityId,
        targetEntityId,
        cardinality: 'N:N',
        label: 'N:N',
        description: table.description,
        businessRule: `Many-to-many association between ${sourceTable.name} and ${targetTable.name} (via ${table.name}).`,
        junctionTableId: table.id,
        attributes: attributes.length ? attributes : undefined,
        position: table.position,
      })
      businessRules.push(`N:N — ${sourceTable.name} ↔ ${targetTable.name} (${table.name})`)
      continue
    }
    for (const fk of table.foreignKeys) {
      const parentTable = tableByName.get(fk.refTable.toLowerCase())
      if (!parentTable || junctionIds.has(parentTable.id)) continue
      const parentEntityId = entityIdByTable.get(parentTable.id)
      const childEntityId = entityIdByTable.get(table.id)
      if (!parentEntityId || !childEntityId) continue
      const oneToOne = isUniqueFk(table, fk.columns)
      const cardinality: ConceptualAssociation['cardinality'] = oneToOne ? '1:1' : '1:N'
      const fkLabel = fk.name ?? `${parentTable.name}_${table.name}`
      associations.push({
        id: `assoc_${fk.id}`,
        name: fkLabel,
        sourceEntityId: parentEntityId,
        targetEntityId: childEntityId,
        cardinality,
        label: cardinality,
        description: `Foreign key ${table.name}(${fk.columns.join(', ')}) → ${parentTable.name}(${fk.refColumns.join(', ')})`,
        businessRule: oneToOne
          ? `Each ${table.name} is linked to at most one ${parentTable.name} (1:1).`
          : `Each ${table.name} belongs to one ${parentTable.name}; a ${parentTable.name} can be referenced by many ${table.name} (1:N).`,
      })
      businessRules.push(`${cardinality} — ${parentTable.name} → ${table.name}`)
    }
  }
  return { entities, associations, businessRules }
}

export function deriveLogical(model: UnifiedDatabaseModel, conceptual?: UnifiedDatabaseModel['conceptual']): UnifiedDatabaseModel['logical'] {
  const source = conceptual ?? model.conceptual
  const tableByName = new Map(model.tables.map((table) => [table.name.toLowerCase(), table]))
  const junctionIds = new Set(model.tables.filter(isJunctionTable).map((table) => table.id))
  const entities: LogicalEntity[] = []
  const relations: LogicalRelation[] = []
  const entityIdByTable = new Map<string, string>()

  for (const table of model.tables) {
    if (junctionIds.has(table.id)) continue
    const entityId = `lent_${table.id}`
    entityIdByTable.set(table.id, entityId)
    const fkColumns = new Set(table.foreignKeys.flatMap((fk) => fk.columns.map((name) => name.toLowerCase())))
    const attributes: LogicalAttribute[] = table.columns.map((column) => ({
      id: `lattr_${column.id}`,
      name: column.name,
      dataType: column.dataType,
      originalType: column.originalType,
      primaryKey: Boolean(column.primaryKey || table.primaryKey.includes(column.name)),
      foreignKey: fkColumns.has(column.name.toLowerCase()),
      nullable: column.nullable,
    }))
    entities.push({
      id: entityId,
      name: table.name,
      tableId: table.id,
      attributes,
      primaryKey: [...table.primaryKey],
    })
  }

  for (const table of model.tables) {
    if (junctionIds.has(table.id)) {
      const [firstFk, secondFk] = table.foreignKeys
      const parentTable = tableByName.get(firstFk.refTable.toLowerCase())
      const childTable = tableByName.get(secondFk.refTable.toLowerCase())
      if (!parentTable || !childTable) continue
      const parentEntityId = entityIdByTable.get(parentTable.id) ?? `lent_${parentTable.id}`
      const childEntityId = entityIdByTable.get(childTable.id) ?? `lent_${childTable.id}`
      const association = source.associations.find((assoc) => assoc.junctionTableId === table.id)
      relations.push({
        id: `lrel_${table.id}`,
        name: table.name,
        type: 'N:N',
        parentEntityId,
        childEntityId,
        parentKey: firstFk.columns,
        childKey: secondFk.columns,
        junctionTableId: table.id,
        description: association?.description ?? `Many-to-many relation resolved by junction table ${table.name}.`,
      })
      continue
    }
    for (const fk of table.foreignKeys) {
      const parentTable = tableByName.get(fk.refTable.toLowerCase())
      if (!parentTable) continue
      const parentEntityId = entityIdByTable.get(parentTable.id) ?? `lent_${parentTable.id}`
      const childEntityId = entityIdByTable.get(table.id)
      if (!childEntityId) continue
      const oneToOne = isUniqueFk(table, fk.columns)
      relations.push({
        id: `lrel_${fk.id}`,
        name: fk.name ?? `${parentTable.name}_${table.name}`,
        type: oneToOne ? '1:1' : '1:N',
        parentEntityId,
        childEntityId,
        parentKey: fk.refColumns,
        childKey: fk.columns,
        description: `FOREIGN KEY (${fk.columns.join(', ')}) REFERENCES ${parentTable.name}(${fk.refColumns.join(', ')})`,
      })
    }
  }
  return { entities, relations }
}

export function deriveDfd(model: UnifiedDatabaseModel, conceptual?: UnifiedDatabaseModel['conceptual']): DataFlowDiagram {
  const source = conceptual ?? model.conceptual
  const nodes: DfdNode[] = []
  const flows: DfdFlow[] = []
  const storeByTable = new Map<string, string>()
  for (const table of model.tables) {
    const id = `dfd_store_${table.id}`
    storeByTable.set(table.id, id)
    nodes.push({ id, name: table.name, kind: 'dataStore', description: table.description })
  }
  for (const association of source.associations) {
    const sourceEntity = source.entities.find((entity) => entity.id === association.sourceEntityId)
    const targetEntity = source.entities.find((entity) => entity.id === association.targetEntityId)
    if (!sourceEntity || !targetEntity) continue
    const sourceStore = sourceEntity.tableId ? storeByTable.get(sourceEntity.tableId) : undefined
    const targetStore = targetEntity.tableId ? storeByTable.get(targetEntity.tableId) : undefined
    if (!sourceStore || !targetStore) continue
    const processId = `dfd_proc_${association.id}`
    nodes.push({
      id: processId,
      name: association.name,
      kind: 'process',
      description: `${association.cardinality} · ${association.description ?? sourceEntity.name + ' → ' + targetEntity.name}`,
    })
    flows.push({ id: `flow_${association.id}_in`, source: sourceStore, target: processId, label: association.cardinality })
    flows.push({ id: `flow_${association.id}_out`, source: processId, target: targetStore, label: association.cardinality })
  }
  // Independent entities become external actors writing into their data store
  const relatedEntityIds = new Set(source.associations.flatMap((assoc) => [assoc.sourceEntityId, assoc.targetEntityId]))
  for (const entity of source.entities) {
    if (relatedEntityIds.has(entity.id) || !entity.tableId) continue
    const storeId = storeByTable.get(entity.tableId)
    if (!storeId) continue
    const externalId = `dfd_ext_${entity.id}`
    nodes.push({ id: externalId, name: entity.name, kind: 'external', description: entity.description })
    flows.push({ id: `flow_${externalId}`, source: externalId, target: storeId, label: 'data' })
  }
  return { nodes, flows }
}

export function finalizeModel(model: UnifiedDatabaseModel, options: { derive?: boolean; preserveBusinessRules?: boolean } = {}): UnifiedDatabaseModel {
  const next = cloneModel(model)
  next.views = next.views ?? []
  next.enums = next.enums ?? []
  next.metadata = {
    ...next.metadata,
    unsupported: next.metadata?.unsupported ?? [],
    preservedStatements: next.metadata?.preservedStatements ?? [],
    layout: next.metadata?.layout ?? {},
  }
  next.conceptual = next.conceptual ?? { entities: [], associations: [], businessRules: [] }
  next.logical = next.logical ?? { entities: [], relations: [] }

  for (const table of next.tables) {
    table.primaryKey = table.primaryKey ?? []
    table.foreignKeys = table.foreignKeys ?? []
    table.uniques = table.uniques ?? []
    table.checks = table.checks ?? []
    table.indexes = table.indexes ?? []
    table.metadata = table.metadata ?? {}
    const fkColumns = new Set(table.foreignKeys.flatMap((fk) => fk.columns.map((name) => name.toLowerCase())))
    for (const column of table.columns) {
      column.canonicalType = column.canonicalType ?? parseCanonical(column.originalType ?? column.dataType, next.dbms)
      if (column.primaryKey || table.primaryKey.includes(column.name)) {
        column.primaryKey = true
        column.nullable = false
        if (!table.primaryKey.includes(column.name)) table.primaryKey.push(column.name)
      }
      if (fkColumns.has(column.name.toLowerCase())) {
        column.metadata = { ...(column.metadata ?? {}), foreignKey: true }
      }
    }
    if (table.primaryKey.length === 1) {
      const pkCol = table.columns.find((column) => column.name === table.primaryKey[0])
      if (pkCol) {
        pkCol.primaryKey = true
        pkCol.nullable = false
      }
    }
  }

  ensurePositions(next)
  if (options.derive) {
    const previousRules = options.preserveBusinessRules ? next.conceptual?.businessRules ?? [] : []
    const conceptual = deriveConceptual(next)
    if (previousRules.length) {
      const merged = [...previousRules]
      for (const rule of conceptual.businessRules) if (!merged.includes(rule)) merged.push(rule)
      conceptual.businessRules = merged
    }
    next.conceptual = conceptual
    next.logical = deriveLogical(next, conceptual)
    next.dfd = deriveDfd(next, conceptual)
  } else if (!next.dfd) {
    next.dfd = deriveDfd(next)
  }
  return next
}

export function normalizeParsedModel(parsed: UnifiedDatabaseModel): UnifiedDatabaseModel {
  const model = finalizeModel(parsed, { derive: true })
  const layout: Record<string, { x: number; y: number }> = { ...(model.metadata.layout ?? {}) }
  model.tables.forEach((table, index) => {
    if (!table.position) {
      table.position = { x: 80 + (index % 3) * 360, y: 80 + Math.floor(index / 3) * 320 }
    }
    layout[table.id] = table.position
  })
  for (const entity of model.conceptual.entities) {
    const table = model.tables.find((item) => item.id === entity.tableId)
    if (table) entity.position = table.position
    if (entity.position) layout[entity.id] = entity.position
  }
  for (const association of model.conceptual.associations) {
    if (association.junctionTableId) {
      const table = model.tables.find((item) => item.id === association.junctionTableId)
      if (table?.position) association.position = table.position
    }
  }
  model.metadata.layout = layout
  model.metadata.updatedAt = new Date().toISOString()
  return model
}

export function syncDerivedModels(model: UnifiedDatabaseModel): UnifiedDatabaseModel {
  return finalizeModel(model, { derive: true, preserveBusinessRules: true })
}

export function inferProjectNameFromModel(model: UnifiedDatabaseModel): string {
  if (model.conceptual.entities.length) return `${model.name} (${model.dbms})`
  return model.name
}

export function tableLayoutKey(table: UnifiedTable): string {
  return safeName(table.name)
}
