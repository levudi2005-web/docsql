import { DBMS_INFO, DBMS_ORDER, type DbmsId } from './dbms'
import { generateSql } from './generator'
import { normalizeParsedModel } from './normalizer'
import { detectDbms, parseSql, type ParseResult } from './parser'
import { parseCanonical, renderType } from './typeMapper'
import type { CanonicalType, UnifiedDatabaseModel, ValidationReport } from './types'
import { validateSql } from './validator'

export type DbmsAdapter = {
  id: DbmsId
  label: string
  info: (typeof DBMS_INFO)[DbmsId]
  parseSql: (sql: string) => ParseResult
  normalize: (model: UnifiedDatabaseModel) => UnifiedDatabaseModel
  generateSql: (model: UnifiedDatabaseModel) => string
  validateSql: (sql: string, expected?: UnifiedDatabaseModel) => ValidationReport
  parseType: (rawType: string) => CanonicalType
  renderType: (type: CanonicalType, options?: { enumName?: string; enumValues?: string[] }) => string
  supports: (feature: string) => boolean
}

function createAdapter(id: DbmsId): DbmsAdapter {
  const info = DBMS_INFO[id]
  return {
    id,
    label: info.label,
    info,
    parseSql: (sql: string) => parseSql(sql, id),
    normalize: (model: UnifiedDatabaseModel) => normalizeParsedModel({ ...model, dbms: id }),
    generateSql: (model: UnifiedDatabaseModel) => generateSql(model, id),
    validateSql: (sql: string, expected?: UnifiedDatabaseModel) => validateSql(sql, id, expected),
    parseType: (rawType: string) => parseCanonical(rawType, id),
    renderType: (type, options) => renderType(type, id, options),
    supports: (feature: string) => {
      const supports = info.supports as Record<string, boolean>
      return Boolean(supports[feature])
    },
  }
}

export const adapters: Record<DbmsId, DbmsAdapter> = Object.fromEntries(
  DBMS_ORDER.map((id) => [id, createAdapter(id)]),
) as Record<DbmsId, DbmsAdapter>

export function getAdapter(id: DbmsId): DbmsAdapter {
  return adapters[id]
}

export function detectSqlDbms(sql: string): DbmsId {
  return detectDbms(sql)
}

export function listAdapters(): DbmsAdapter[] {
  return DBMS_ORDER.map((id) => adapters[id])
}
