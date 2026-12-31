import type { DbmsId } from './dbms'
import type { UnifiedDatabaseModel, ValidationIssue, ValidationReport } from './types'
import { parseSql } from './parser'

function stripStrings(sql: string): string {
  let out = ''
  let quote: string | null = null
  for (let i = 0; i < sql.length; i += 1) {
    const char = sql[i]
    if (quote) {
      if (char === '\\' && quote !== ']' && i + 1 < sql.length) {
        i += 1
      } else if (char === quote) {
        quote = null
      }
      out += ' '
      continue
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char
      out += ' '
      continue
    }
    out += char
  }
  return out
}

function checkBalance(sql: string): string | undefined {
  let depth = 0
  let quote: string | null = null
  for (let i = 0; i < sql.length; i += 1) {
    const char = sql[i]
    if (quote) {
      if (char === '\\' && quote !== ']' && i + 1 < sql.length) {
        i += 1
      } else if (char === quote) {
        quote = null
      }
      continue
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char
      continue
    }
    if (char === '[') {
      quote = ']'
      continue
    }
    if (char === '(') depth += 1
    if (char === ')') depth -= 1
    if (depth < 0) return 'Unbalanced closing parenthesis'
  }
  if (quote) return 'Unterminated quoted literal or identifier'
  if (depth !== 0) return 'Unbalanced parentheses'
  return undefined
}

export function validateSql(sql: string, dbms: DbmsId, expectedModel?: UnifiedDatabaseModel): ValidationReport {
  const errors: ValidationIssue[] = []
  const warnings: ValidationIssue[] = []
  const info: ValidationIssue[] = []
  const trimmed = sql.trim()

  if (!trimmed) {
    if (expectedModel && expectedModel.tables.length > 0) {
      errors.push({ severity: 'error', code: 'empty_sql', message: 'Generated SQL is empty while the model contains tables.' })
    } else {
      warnings.push({ severity: 'warning', code: 'empty_sql', message: 'No SQL statements to validate.' })
    }
    return { valid: errors.length === 0, errors, warnings, info, checkedStatements: 0, parsedTables: 0, dialect: dbms }
  }

  const balanceIssue = checkBalance(trimmed)
  if (balanceIssue) errors.push({ severity: 'error', code: 'syntax_balance', message: balanceIssue })

  const scanned = stripStrings(trimmed)
  const dialectForbidden: Record<DbmsId, Array<{ pattern: RegExp; code: string; message: string }>> = {
    mysql: [
      { pattern: /\bautoincrement\b/i, code: 'dialect_auto_increment', message: 'MySQL uses AUTO_INCREMENT, not AUTOINCREMENT.' },
      { pattern: /\busing\s+\w+\s*\(/i, code: 'dialect_index_method', message: 'USING <method> index syntax is not valid in MySQL DDL.' },
    ],
    mariadb: [
      { pattern: /\bautoincrement\b/i, code: 'dialect_auto_increment', message: 'MariaDB uses AUTO_INCREMENT, not AUTOINCREMENT.' },
    ],
    postgresql: [
      { pattern: /\bauto_increment\b/i, code: 'dialect_auto_increment', message: 'PostgreSQL does not support AUTO_INCREMENT; use IDENTITY.' },
      { pattern: /`/, code: 'dialect_backtick', message: 'Backtick identifiers are not valid in PostgreSQL.' },
      { pattern: /\btinyint\b/i, code: 'dialect_type', message: 'PostgreSQL does not support TINYINT.' },
      { pattern: /\bdatetime\b/i, code: 'dialect_type', message: 'PostgreSQL does not support DATETIME; use TIMESTAMP.' },
      { pattern: /\blongtext\b|\bmediumtext\b|\btinytext\b/i, code: 'dialect_type', message: 'MySQL TEXT variants are not valid PostgreSQL types.' },
      { pattern: /\bengine\s*=/i, code: 'dialect_table_option', message: 'MySQL ENGINE table option is not valid in PostgreSQL.' },
      { pattern: /\bunsigned\b/i, code: 'dialect_unsigned', message: 'UNSIGNED is not valid in PostgreSQL.' },
    ],
    sqlite: [
      { pattern: /\bauto_increment\b/i, code: 'dialect_auto_increment', message: 'SQLite uses AUTOINCREMENT, not AUTO_INCREMENT.' },
      { pattern: /\bengine\s*=/i, code: 'dialect_table_option', message: 'ENGINE table option is not valid in SQLite.' },
      { pattern: /`/, code: 'dialect_backtick', message: 'Backtick quoting is non-standard for SQLite; use double quotes when quoting is needed.' },
    ],
    sqlserver: [
      { pattern: /\bauto_increment\b/i, code: 'dialect_auto_increment', message: 'SQL Server uses IDENTITY, not AUTO_INCREMENT.' },
      { pattern: /\bautoincrement\b/i, code: 'dialect_auto_increment', message: 'SQL Server uses IDENTITY, not AUTOINCREMENT.' },
      { pattern: /`/, code: 'dialect_backtick', message: 'Backtick identifiers are not valid in SQL Server.' },
      { pattern: /\btinyint\s*\(/i, code: 'dialect_type', message: 'SQL Server TINYINT cannot take a length argument.' },
      { pattern: /\bjsonb\b/i, code: 'dialect_type', message: 'JSONB is not a SQL Server type.' },
    ],
    oracle: [
      { pattern: /\bauto_increment\b/i, code: 'dialect_auto_increment', message: 'Oracle uses IDENTITY, not AUTO_INCREMENT.' },
      { pattern: /`/, code: 'dialect_backtick', message: 'Backtick identifiers are not valid in Oracle.' },
      { pattern: /\btinyint\b/i, code: 'dialect_type', message: 'Oracle does not support TINYINT.' },
      { pattern: /\bdatetime\b/i, code: 'dialect_type', message: 'Oracle does not support DATETIME; use TIMESTAMP.' },
      { pattern: /\bnvarchar\s*\(\s*max\s*\)/i, code: 'dialect_type', message: 'NVARCHAR(MAX) is not valid in Oracle.' },
    ],
  }

  for (const rule of dialectForbidden[dbms]) {
    if (rule.pattern.test(rule.code === 'dialect_backtick' ? trimmed : scanned)) {
      errors.push({ severity: 'error', code: rule.code, message: rule.message })
    }
  }

  let parsed: ReturnType<typeof parseSql> | undefined
  try {
    parsed = parseSql(trimmed, dbms)
  } catch (error) {
    errors.push({ severity: 'error', code: 'parse_failed', message: error instanceof Error ? error.message : 'Failed to parse generated SQL.' })
    return { valid: false, errors, warnings, info, checkedStatements: 0, parsedTables: 0, dialect: dbms }
  }

  const parsedTables = parsed.model.tables
  info.push({ severity: 'info', code: 'parsed', message: `Parsed ${parsedTables.length} table(s) in ${parsed.statements} statement(s) using the ${dbms} grammar.` })

  for (const warning of parsed.warnings) warnings.push({ severity: 'warning', code: 'parser_warning', message: warning })

  if (expectedModel) {
    if (expectedModel.tables.length !== parsedTables.length) {
      errors.push({
        severity: 'error',
        code: 'table_count_mismatch',
        message: `Expected ${expectedModel.tables.length} table(s) but parsed ${parsedTables.length}.`,
      })
    }
    const parsedByName = new Map(parsedTables.map((table) => [table.name.toLowerCase(), table]))
    for (const expectedTable of expectedModel.tables) {
      const actual = parsedByName.get(expectedTable.name.toLowerCase())
      if (!actual) {
        errors.push({ severity: 'error', code: 'missing_table', message: `Table ${expectedTable.name} is missing from generated SQL.`, location: expectedTable.name })
        continue
      }
      if (actual.columns.length !== expectedTable.columns.length) {
        errors.push({
          severity: 'error',
          code: 'column_count_mismatch',
          message: `Table ${expectedTable.name}: expected ${expectedTable.columns.length} column(s), parsed ${actual.columns.length}.`,
          location: expectedTable.name,
        })
      }
      const actualColumns = new Set(actual.columns.map((column) => column.name.toLowerCase()))
      for (const expectedColumn of expectedTable.columns) {
        if (!actualColumns.has(expectedColumn.name.toLowerCase())) {
          errors.push({
            severity: 'error',
            code: 'missing_column',
            message: `Column ${expectedTable.name}.${expectedColumn.name} is missing from generated SQL.`,
            location: `${expectedTable.name}.${expectedColumn.name}`,
          })
        }
      }
      const actualPk = [...actual.primaryKey].map((name) => name.toLowerCase()).sort().join(',')
      const expectedPk = [...expectedTable.primaryKey].map((name) => name.toLowerCase()).sort().join(',')
      if (actualPk !== expectedPk) {
        errors.push({
          severity: 'error',
          code: 'pk_mismatch',
          message: `Table ${expectedTable.name}: primary key mismatch (expected [${expectedPk}], parsed [${actualPk}]).`,
          location: expectedTable.name,
        })
      }
      if (actual.foreignKeys.length !== expectedTable.foreignKeys.length) {
        errors.push({
          severity: 'error',
          code: 'fk_count_mismatch',
          message: `Table ${expectedTable.name}: expected ${expectedTable.foreignKeys.length} foreign key(s), parsed ${actual.foreignKeys.length}.`,
          location: expectedTable.name,
        })
      }
    }
  }

  // Integrity checks on parsed output
  const tableNames = new Set(parsedTables.map((table) => table.name.toLowerCase()))
  for (const table of parsedTables) {
    const columnNames = new Set(table.columns.map((column) => column.name.toLowerCase()))
    if (columnNames.size !== table.columns.length) {
      errors.push({ severity: 'error', code: 'duplicate_column', message: `Table ${table.name} has duplicate column names.`, location: table.name })
    }
    for (const pk of table.primaryKey) {
      if (!columnNames.has(pk.toLowerCase())) {
        errors.push({ severity: 'error', code: 'pk_missing_column', message: `Primary key column ${table.name}.${pk} does not exist.`, location: table.name })
      }
    }
    for (const fk of table.foreignKeys) {
      if (!tableNames.has(fk.refTable.toLowerCase())) {
        errors.push({ severity: 'warning', code: 'fk_unknown_table', message: `Foreign key on ${table.name} references table ${fk.refTable} which was not found in the parsed schema.`, location: table.name })
      }
      for (const fkColumn of fk.columns) {
        if (!columnNames.has(fkColumn.toLowerCase())) {
          errors.push({ severity: 'error', code: 'fk_missing_column', message: `Foreign key column ${table.name}.${fkColumn} does not exist.`, location: table.name })
        }
      }
    }
    for (const index of table.indexes) {
      for (const indexColumn of index.columns) {
        if (!columnNames.has(indexColumn.toLowerCase())) {
          warnings.push({ severity: 'warning', code: 'index_missing_column', message: `Index ${index.name} on ${table.name} references unknown column ${indexColumn}.`, location: table.name })
        }
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    info,
    checkedStatements: parsed.statements,
    parsedTables: parsedTables.length,
    dialect: dbms,
  }
}

export function validateModelIntegrity(model: UnifiedDatabaseModel): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  const tableNames = new Map(model.tables.map((table) => [table.name.toLowerCase(), table]))
  const seenTables = new Set<string>()
  for (const table of model.tables) {
    const key = table.name.toLowerCase()
    if (seenTables.has(key)) issues.push({ severity: 'error', code: 'duplicate_table', message: `Duplicate table name: ${table.name}`, location: table.name })
    seenTables.add(key)
    const columns = new Map(table.columns.map((column) => [column.name.toLowerCase(), column]))
    if (columns.size !== table.columns.length) {
      issues.push({ severity: 'error', code: 'duplicate_column', message: `Table ${table.name} contains duplicate columns.`, location: table.name })
    }
    if (table.primaryKey.length === 0 && table.columns.length > 0) {
      issues.push({ severity: 'warning', code: 'missing_pk', message: `Table ${table.name} has no primary key.`, location: table.name })
    }
    for (const pk of table.primaryKey) {
      if (!columns.has(pk.toLowerCase())) issues.push({ severity: 'error', code: 'pk_missing_column', message: `Primary key column ${table.name}.${pk} is missing.`, location: table.name })
    }
    for (const fk of table.foreignKeys) {
      const parent = tableNames.get(fk.refTable.toLowerCase())
      if (!parent) {
        issues.push({ severity: 'error', code: 'fk_missing_table', message: `Foreign key on ${table.name} references missing table ${fk.refTable}.`, location: table.name })
        continue
      }
      for (const column of fk.columns) if (!columns.has(column.toLowerCase())) issues.push({ severity: 'error', code: 'fk_missing_column', message: `Foreign key column ${table.name}.${column} is missing.`, location: table.name })
      for (const refColumn of fk.refColumns) {
        if (!parent.columns.some((column) => column.name.toLowerCase() === refColumn.toLowerCase())) {
          issues.push({ severity: 'error', code: 'fk_missing_ref_column', message: `Foreign key on ${table.name} references missing column ${parent.name}.${refColumn}.`, location: table.name })
        }
      }
      for (const column of fk.columns) {
        const childCol = columns.get(column.toLowerCase())
        const parentCol = parent.columns.find((item) => fk.refColumns.length === 1 && item.name.toLowerCase() === fk.refColumns[0].toLowerCase())
        if (childCol && parentCol && childCol.canonicalType && parentCol.canonicalType && childCol.canonicalType.kind !== parentCol.canonicalType.kind) {
          issues.push({
            severity: 'warning',
            code: 'fk_type_mismatch',
            message: `Foreign key ${table.name}.${column} (${childCol.dataType}) differs from ${parent.name}.${parentCol.name} (${parentCol.dataType}).`,
            location: `${table.name}.${column}`,
          })
        }
      }
    }
  }
  return issues
}
