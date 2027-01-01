import { useSyncExternalStore } from 'react'
import { initialEdges, initialNodes, type RelationEdge, type TableNodeType } from '../types'
import type { DbmsId } from './dbms'
import { modelFromDiagram } from './bridge'
import { generateSql } from './generator'
import type { Classification, ConversionScope, UnifiedDatabaseModel } from './types'
import { cloneModel, uid } from './utils'

export type ProjectOrigin = 'seed' | 'manual' | 'import' | 'conversion' | 'restore'

export type ProjectVersion = {
  id: string
  number: number
  label: string
  note?: string
  createdAt: string
  dbms: DbmsId
  model: UnifiedDatabaseModel
  sql: string
  sourceProjectId?: string
  sourceVersionId?: string
  conversionId?: string
}

export type DbProject = {
  id: string
  name: string
  description: string
  dbms: DbmsId
  createdAt: string
  updatedAt: string
  currentVersionId: string
  versions: ProjectVersion[]
  origin: ProjectOrigin
  sourceProjectId?: string
  sourceVersionId?: string
  conversionIds: string[]
}

export type StoredConversion = {
  id: string
  createdAt: string
  sourceProjectId?: string
  sourceVersionId?: string
  sourceName: string
  sourceDbms: DbmsId
  targetProjectId: string
  targetVersionId: string
  targetDbms: DbmsId
  targetName: string
  scope: ConversionScope
  counts: Record<Classification, number>
  validationValid: boolean
  summary: string[]
  sourceModel: UnifiedDatabaseModel
  targetModel: UnifiedDatabaseModel
  sourceSql: string
  targetSql: string
}

export type ConversionStore = {
  version: 2
  activeProjectId: string
  projects: DbProject[]
  conversions: StoredConversion[]
}

const STORE_KEY = 'docsql.modelStore.v1'
const LEGACY_DIAGRAM_KEY = 'docsql.diagram'

let cache: ConversionStore | null = null
const listeners = new Set<() => void>()

function readLegacyDiagram(): { nodes: TableNodeType[]; edges: RelationEdge[] } | null {
  try {
    const raw = window.localStorage.getItem(LEGACY_DIAGRAM_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { nodes?: TableNodeType[]; edges?: RelationEdge[] }
    if (!Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges) || parsed.nodes.length === 0) return null
    return { nodes: parsed.nodes, edges: parsed.edges }
  } catch {
    return null
  }
}

function createSeedStore(): ConversionStore {
  const legacy = readLegacyDiagram()
  const nodes = legacy?.nodes ?? initialNodes
  const edges = legacy?.edges ?? initialEdges
  const now = new Date().toISOString()
  const projectId = 'proj_ecommerce'
  const model = modelFromDiagram(nodes, edges, 'mysql', 'E-commerce Database', { projectId })
  model.projectId = projectId
  model.name = 'E-commerce Database'
  const version: ProjectVersion = {
    id: 'ver_ecommerce_1',
    number: 1,
    label: 'Initial version',
    note: 'Seeded from the SQL Studio sample schema.',
    createdAt: now,
    dbms: 'mysql',
    model,
    sql: generateSql(model, 'mysql'),
  }
  const project: DbProject = {
    id: projectId,
    name: 'E-commerce Database',
    description: 'A relational schema for a small online store.',
    dbms: 'mysql',
    createdAt: now,
    updatedAt: now,
    currentVersionId: version.id,
    versions: [version],
    origin: 'seed',
    conversionIds: [],
  }
  return { version: 2, activeProjectId: projectId, projects: [project], conversions: [] }
}

function loadStore(): ConversionStore {
  if (cache) return cache
  try {
    const raw = window.localStorage.getItem(STORE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ConversionStore>
      if (parsed && parsed.version === 2 && Array.isArray(parsed.projects) && parsed.projects.length > 0 && Array.isArray(parsed.conversions)) {
        cache = parsed as ConversionStore
        if (!cache.projects.some((project) => project.id === cache!.activeProjectId)) {
          cache.activeProjectId = cache.projects[0].id
        }
        return cache
      }
    }
  } catch {
    // storage is corrupt or unavailable; fall back to seed
  }
  cache = createSeedStore()
  try {
    window.localStorage.setItem(STORE_KEY, JSON.stringify(cache))
  } catch {
    // ignore write failure
  }
  return cache
}

function commit(next: ConversionStore) {
  cache = next
  try {
    window.localStorage.setItem(STORE_KEY, JSON.stringify(next))
  } catch {
    // quota or private mode; keep in-memory state
  }
  listeners.forEach((listener) => listener())
}

export function subscribeStore(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getStoreSnapshot(): ConversionStore {
  return loadStore()
}

export function useConversionStore(): ConversionStore {
  return useSyncExternalStore(subscribeStore, getStoreSnapshot, getStoreSnapshot)
}

export function getProjectCurrentVersion(project: DbProject): ProjectVersion {
  return project.versions.find((version) => version.id === project.currentVersionId) ?? project.versions[project.versions.length - 1]
}

export function getProjectModel(project: DbProject, versionId?: string): UnifiedDatabaseModel {
  const version = versionId ? project.versions.find((item) => item.id === versionId) : getProjectCurrentVersion(project)
  // Always hand callers a copy so in-place edits to a draft cannot mutate a stored version.
  return cloneModel(version?.model ?? project.versions[0].model)
}

export function getVersionSql(version: ProjectVersion): string {
  return version.sql || generateSql(version.model, version.dbms)
}

function uniqueProjectName(store: ConversionStore, desired: string, excludeId?: string): string {
  const base = desired.trim() || 'Untitled project'
  const names = new Set(store.projects.filter((project) => project.id !== excludeId).map((project) => project.name.toLowerCase()))
  if (!names.has(base.toLowerCase())) return base
  let index = 2
  while (names.has(`${base} (${index})`.toLowerCase())) index += 1
  return `${base} (${index})`
}

export type CreateProjectInput = {
  name: string
  description?: string
  dbms: DbmsId
  model: UnifiedDatabaseModel
  origin?: ProjectOrigin
  label?: string
  note?: string
  sourceProjectId?: string
  sourceVersionId?: string
  conversionId?: string
  activate?: boolean
}

export type CreateProjectResult = {
  project: DbProject
  version: ProjectVersion
}

export function createProject(input: CreateProjectInput, options: { skipUniqueName?: boolean } = {}): CreateProjectResult {
  const store = loadStore()
  const now = new Date().toISOString()
  const name = options.skipUniqueName ? input.name.trim() || 'Untitled project' : uniqueProjectName(store, input.name)
  const projectId = uid('proj')
  const model = cloneModel(input.model)
  model.projectId = projectId
  model.name = name
  model.dbms = input.dbms
  model.metadata = {
    ...model.metadata,
    unsupported: model.metadata?.unsupported ?? [],
    preservedStatements: model.metadata?.preservedStatements ?? [],
    layout: model.metadata?.layout ?? {},
    createdAt: model.metadata?.createdAt ?? now,
    updatedAt: now,
  }
  const sql = generateSql(model, input.dbms)
  const version: ProjectVersion = {
    id: uid('ver'),
    number: 1,
    label: input.label ?? 'Initial version',
    note: input.note,
    createdAt: now,
    dbms: input.dbms,
    model,
    sql,
    sourceProjectId: input.sourceProjectId,
    sourceVersionId: input.sourceVersionId,
    conversionId: input.conversionId,
  }
  const project: DbProject = {
    id: projectId,
    name,
    description: input.description ?? '',
    dbms: input.dbms,
    createdAt: now,
    updatedAt: now,
    currentVersionId: version.id,
    versions: [version],
    origin: input.origin ?? 'manual',
    sourceProjectId: input.sourceProjectId,
    sourceVersionId: input.sourceVersionId,
    conversionIds: input.conversionId ? [input.conversionId] : [],
  }
  commit({
    ...store,
    activeProjectId: input.activate === false ? store.activeProjectId : project.id,
    projects: [...store.projects, project],
  })
  return { project, version }
}

export function addProjectVersion(
  projectId: string,
  modelInput: UnifiedDatabaseModel,
  options: { label?: string; note?: string; dbms?: DbmsId } = {},
): { project: DbProject; version: ProjectVersion } | undefined {
  const store = loadStore()
  const project = store.projects.find((item) => item.id === projectId)
  if (!project) return undefined
  const now = new Date().toISOString()
  const dbms = options.dbms ?? modelInput.dbms ?? project.dbms
  const model = cloneModel(modelInput)
  model.projectId = projectId
  model.name = project.name
  model.dbms = dbms
  model.metadata = { ...model.metadata, updatedAt: now }
  const nextNumber = Math.max(0, ...project.versions.map((version) => version.number)) + 1
  const version: ProjectVersion = {
    id: uid('ver'),
    number: nextNumber,
    label: options.label ?? `Version ${nextNumber}`,
    note: options.note,
    createdAt: now,
    dbms,
    model,
    sql: generateSql(model, dbms),
  }
  const nextProject: DbProject = {
    ...project,
    dbms,
    updatedAt: now,
    currentVersionId: version.id,
    versions: [...project.versions, version],
  }
  commit({
    ...store,
    projects: store.projects.map((item) => (item.id === projectId ? nextProject : item)),
  })
  return { project: nextProject, version }
}

export function updateProjectModel(projectId: string, modelInput: UnifiedDatabaseModel): void {
  const store = loadStore()
  const project = store.projects.find((item) => item.id === projectId)
  if (!project) return
  const now = new Date().toISOString()
  const model = cloneModel(modelInput)
  model.projectId = projectId
  model.name = project.name
  model.dbms = project.dbms
  model.metadata = { ...model.metadata, updatedAt: now }
  const sql = generateSql(model, project.dbms)
  const nextProject: DbProject = {
    ...project,
    updatedAt: now,
    versions: project.versions.map((version) => version.id === project.currentVersionId
      ? { ...version, model, sql }
      : version),
  }
  commit({
    ...store,
    projects: store.projects.map((item) => (item.id === projectId ? nextProject : item)),
  })
}

export function restoreProjectVersion(projectId: string, versionId: string): ProjectVersion | undefined {
  const store = loadStore()
  const project = store.projects.find((item) => item.id === projectId)
  if (!project) return undefined
  const sourceVersion = project.versions.find((version) => version.id === versionId)
  if (!sourceVersion) return undefined
  const now = new Date().toISOString()
  const nextNumber = Math.max(0, ...project.versions.map((version) => version.number)) + 1
  const restoredModel = cloneModel(sourceVersion.model)
  restoredModel.metadata = { ...restoredModel.metadata, updatedAt: now }
  const version: ProjectVersion = {
    id: uid('ver'),
    number: nextNumber,
    label: `Restored from v${sourceVersion.number}`,
    note: `Restored snapshot of "${sourceVersion.label}" without modifying earlier versions.`,
    createdAt: now,
    dbms: sourceVersion.dbms,
    model: restoredModel,
    sql: generateSql(restoredModel, sourceVersion.dbms),
  }
  const nextProject: DbProject = {
    ...project,
    updatedAt: now,
    currentVersionId: version.id,
    versions: [...project.versions, version],
  }
  commit({
    ...store,
    projects: store.projects.map((item) => (item.id === projectId ? nextProject : item)),
  })
  return version
}

export function recordConversion(input: Omit<StoredConversion, 'id' | 'createdAt'> & { id?: string; createdAt?: string }): StoredConversion {
  const store = loadStore()
  const record: StoredConversion = {
    ...input,
    id: input.id ?? uid('conv'),
    createdAt: input.createdAt ?? new Date().toISOString(),
  }
  const nextProjects = store.projects.map((project) => project.id === record.targetProjectId
    ? {
        ...project,
        conversionIds: project.conversionIds.includes(record.id) ? project.conversionIds : [...project.conversionIds, record.id],
        sourceProjectId: project.sourceProjectId ?? record.sourceProjectId,
        sourceVersionId: project.sourceVersionId ?? record.sourceVersionId,
      }
    : project)
  commit({
    ...store,
    projects: nextProjects,
    conversions: [record, ...store.conversions],
  })
  return record
}

export function setActiveProject(projectId: string): void {
  const store = loadStore()
  if (store.activeProjectId === projectId) return
  if (!store.projects.some((project) => project.id === projectId)) return
  commit({ ...store, activeProjectId: projectId })
}

/** Đổi tên dự án; tên trùng được tự động thêm hậu tố như khi tạo mới. */
export function renameProject(projectId: string, name: string): DbProject | undefined {
  const store = loadStore()
  const project = store.projects.find((item) => item.id === projectId)
  if (!project) return undefined
  const next = uniqueProjectName(store, name, projectId)
  const now = new Date().toISOString()
  const nextProject: DbProject = {
    ...project,
    name: next,
    updatedAt: now,
    versions: project.versions.map((version) =>
      version.id === project.currentVersionId ? { ...version, model: { ...version.model, name: next } } : version,
    ),
  }
  commit({ ...store, projects: store.projects.map((item) => (item.id === projectId ? nextProject : item)) })
  return nextProject
}

/** Xoá một dự án. Dự án cuối cùng không thể xoá để không gian luôn có dữ liệu. */
export function deleteProject(projectId: string): boolean {
  const store = loadStore()
  if (store.projects.length <= 1) return false
  if (!store.projects.some((item) => item.id === projectId)) return false
  const projects = store.projects.filter((item) => item.id !== projectId)
  const activeProjectId = store.activeProjectId === projectId ? projects[0].id : store.activeProjectId
  commit({
    ...store,
    activeProjectId,
    projects,
    conversions: store.conversions.filter((conversion) => conversion.targetProjectId !== projectId),
  })
  return true
}

export function getConversionById(store: ConversionStore, conversionId: string): StoredConversion | undefined {
  return store.conversions.find((conversion) => conversion.id === conversionId)
}

export function deleteConversionRecord(conversionId: string): void {
  const store = loadStore()
  commit({
    ...store,
    conversions: store.conversions.filter((conversion) => conversion.id !== conversionId),
    projects: store.projects.map((project) => ({
      ...project,
      conversionIds: project.conversionIds.filter((id) => id !== conversionId),
    })),
  })
}

export function resetStoreForTests(): void {
  cache = null
}
