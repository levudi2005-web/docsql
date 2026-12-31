import type { DbmsId } from './dbms'

export type Classification = 'compatible' | 'auto' | 'modified' | 'unsupported' | 'manual'

export type ConversionScope = 'sql' | 'schema' | 'model' | 'project'

export type CanonicalKind =
  | 'boolean'
  | 'tinyint'
  | 'smallint'
  | 'integer'
  | 'bigint'
  | 'decimal'
  | 'float'
  | 'double'
  | 'char'
  | 'varchar'
  | 'text'
  | 'binary'
  | 'blob'
  | 'date'
  | 'time'
  | 'datetime'
  | 'timestamp'
  | 'json'
  | 'uuid'
  | 'enum'
  | 'xml'
  | 'interval'
  | 'unknown'

export type CanonicalType = {
  kind: CanonicalKind
  length?: number
  precision?: number
  scale?: number
  unsigned?: boolean
  withTimeZone?: boolean
  enumValues?: string[]
  /** Original raw SQL type as declared in the source dialect. */
  raw: string
  variant?: string
}

export type PreservedFeature = {
  id: string
  location: string
  feature: string
  detail: string
  raw?: string
  sourceDbms?: DbmsId
}

export type UnifiedColumn = {
  id: string
  name: string
  dataType: string
  canonicalType?: CanonicalType
  originalType?: string
  nullable: boolean
  primaryKey?: boolean
  unique?: boolean
  autoIncrement?: boolean
  identity?: { seed: number; increment: number }
  default?: string
  generated?: { expression: string; stored?: boolean }
  check?: string
  enumValues?: string[]
  comment?: string
  collation?: string
  charset?: string
  metadata?: Record<string, unknown>
}

export type ForeignKey = {
  id: string
  name?: string
  columns: string[]
  refTable: string
  refColumns: string[]
  onDelete?: string
  onUpdate?: string
}

export type UniqueConstraint = {
  id: string
  name?: string
  columns: string[]
}

export type CheckConstraint = {
  id: string
  name?: string
  expression: string
}

export type UnifiedIndex = {
  id: string
  name: string
  columns: string[]
  unique?: boolean
  method?: string
  kind?: 'btree' | 'fulltext' | 'spatial' | 'hash' | 'other'
  predicate?: string
  expressions?: string[]
  metadata?: Record<string, unknown>
}

export type UnifiedTable = {
  id: string
  name: string
  schema?: string
  description?: string
  columns: UnifiedColumn[]
  primaryKey: string[]
  foreignKeys: ForeignKey[]
  uniques: UniqueConstraint[]
  checks: CheckConstraint[]
  indexes: UnifiedIndex[]
  position?: { x: number; y: number }
  metadata?: Record<string, unknown>
  comment?: string
}

export type UnifiedView = {
  id: string
  name: string
  definition: string
}

export type UnifiedEnum = {
  name: string
  values: string[]
}

export type ConceptualAttribute = {
  id: string
  name: string
  dataType?: string
  primary?: boolean
  required?: boolean
  derivedFrom?: string
}

export type ConceptualEntity = {
  id: string
  name: string
  tableId?: string
  description?: string
  attributes: ConceptualAttribute[]
  position?: { x: number; y: number }
}

export type ConceptualAssociation = {
  id: string
  name: string
  sourceEntityId: string
  targetEntityId: string
  cardinality: '1:1' | '1:N' | 'N:1' | 'N:N'
  label: string
  description?: string
  businessRule?: string
  junctionTableId?: string
  attributes?: ConceptualAttribute[]
  position?: { x: number; y: number }
}

export type LogicalAttribute = {
  id: string
  name: string
  dataType: string
  primaryKey?: boolean
  foreignKey?: boolean
  nullable?: boolean
  originalType?: string
}

export type LogicalEntity = {
  id: string
  name: string
  tableId?: string
  attributes: LogicalAttribute[]
  primaryKey: string[]
}

export type LogicalRelation = {
  id: string
  name: string
  type: '1:1' | '1:N' | 'N:N'
  parentEntityId: string
  childEntityId: string
  parentKey: string[]
  childKey: string[]
  junctionTableId?: string
  description?: string
}

export type DfdNodeKind = 'process' | 'dataStore' | 'external'

export type DfdNode = {
  id: string
  name: string
  kind: DfdNodeKind
  description?: string
  position?: { x: number; y: number }
}

export type DfdFlow = {
  id: string
  source: string
  target: string
  label: string
}

export type DataFlowDiagram = {
  nodes: DfdNode[]
  flows: DfdFlow[]
  custom?: boolean
}

export type ModelLayout = Record<string, { x: number; y: number }>

export type UnifiedMetadata = {
  sourceSql?: string
  sourceDbms?: DbmsId
  unsupported: PreservedFeature[]
  preservedStatements?: string[]
  layout?: ModelLayout
  engine?: string
  charset?: string
  collation?: string
  autoIncrementStart?: number
  originalName?: string
  createdAt?: string
  updatedAt?: string
  [key: string]: unknown
}

export type ConceptualModel = {
  entities: ConceptualEntity[]
  associations: ConceptualAssociation[]
  businessRules: string[]
}

export type LogicalModel = {
  entities: LogicalEntity[]
  relations: LogicalRelation[]
}

export type UnifiedDatabaseModel = {
  id: string
  projectId?: string
  name: string
  dbms: DbmsId
  version?: string
  tables: UnifiedTable[]
  views: UnifiedView[]
  enums: UnifiedEnum[]
  conceptual: ConceptualModel
  logical: LogicalModel
  dfd?: DataFlowDiagram
  metadata: UnifiedMetadata
}

export type ReportItem = {
  id: string
  category: 'mcd' | 'mld' | 'mpd' | 'sql' | 'type' | 'relation' | 'feature' | 'warning' | 'manual' | 'ai'
  classification: Classification
  title: string
  detail: string
  location?: string
  before?: string
  after?: string
  suggestion?: string
}

export type DataTypeMapping = {
  id: string
  table: string
  column: string
  sourceType: string
  targetType: string
  classification: Classification
  note: string
  tableId: string
  columnId: string
}

export type RelationshipChange = {
  id: string
  name: string
  source: string
  target: string
  cardinality: string
  before: string
  after: string
  classification: Classification
  note: string
}

export type ValidationIssue = {
  severity: 'error' | 'warning' | 'info'
  code: string
  message: string
  location?: string
}

export type ValidationReport = {
  valid: boolean
  errors: ValidationIssue[]
  warnings: ValidationIssue[]
  info: ValidationIssue[]
  checkedStatements: number
  parsedTables: number
  dialect: DbmsId
}

export type DiffLine = {
  type: 'same' | 'add' | 'remove'
  text: string
}

export type ComparisonSummary = {
  source: UnifiedDatabaseModel
  target: UnifiedDatabaseModel
  unchanged: string[]
  changes: ReportItem[]
}

export type ConversionResult = {
  id: string
  createdAt: string
  sourceDbms: DbmsId
  targetDbms: DbmsId
  scope: ConversionScope
  sourceProjectId?: string
  sourceVersionId?: string
  targetName: string
  sourceModel: UnifiedDatabaseModel
  targetModel: UnifiedDatabaseModel
  sourceSql: string
  targetSql: string
  mcd: ComparisonSummary
  mld: ComparisonSummary
  mpd: ComparisonSummary
  sqlDiff: DiffLine[]
  datatypeMappings: DataTypeMapping[]
  relationshipChanges: RelationshipChange[]
  items: ReportItem[]
  unsupportedFeatures: ReportItem[]
  warnings: ReportItem[]
  manualActions: ReportItem[]
  validation: ValidationReport
  counts: Record<Classification, number>
  engineScope: {
    includesMcd: boolean
    includesMld: boolean
    includesMpd: boolean
    includesSql: boolean
    includesDfd: boolean
    includesLayout: boolean
  }
  aiSummary: string[]
}

export const CLASSIFICATION_ORDER: Classification[] = ['compatible', 'auto', 'modified', 'unsupported', 'manual']
