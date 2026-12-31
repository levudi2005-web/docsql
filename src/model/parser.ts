import type { DbmsId } from './dbms'
import type {
  CanonicalType,
  PreservedFeature,
  UnifiedColumn,
  UnifiedDatabaseModel,
  UnifiedEnum,
  UnifiedIndex,
  UnifiedTable,
  UnifiedView,
} from './types'
import { parseCanonical, parseEnumValues } from './typeMapper'
import { findMatchingParen, splitTopLevel, stripQuotes, uid } from './utils'

export type ParseResult = {
  model: UnifiedDatabaseModel
  detectedDbms: DbmsId
  warnings: string[]
  statements: number
}

const STOP_WORDS = new Set([
  'PRIMARY', 'NOT', 'NULL', 'UNIQUE', 'DEFAULT', 'AUTO_INCREMENT', 'AUTOINCREMENT', 'IDENTITY',
  'REFERENCES', 'CHECK', 'CONSTRAINT', 'GENERATED', 'COMMENT', 'COLLATE', 'ON', 'STORED', 'VIRTUAL',
  'ALWAYS', 'AS', 'ENFORCED', 'INVISIBLE', 'VISIBLE', 'CHARSET', 'ENGINE', 'ROW', 'START', 'MINVALUE',
  'MAXVALUE', 'CYCLE', 'NO', 'CASCADE', 'RESTRICT', 'KEY', 'INDEX', 'FULLTEXT', 'SPATIAL',
])

export function detectDbms(sql: string): DbmsId {
  const lower = sql.toLowerCase()
  let scores: Record<DbmsId, number> = { mysql: 0, mariadb: 0, postgresql: 0, sqlite: 0, sqlserver: 0, oracle: 0 }
  if (/mariadb|mariadb_dump/i.test(sql)) scores.mariadb += 8
  if (/\/\*!\d+/.test(sql)) scores.mysql += 5
  if (/`[a-z_][a-z0-9_]*`/i.test(sql)) scores.mysql += 3
  if (/\bauto_increment\b/i.test(sql)) scores.mysql += 4
  if (/\bengine\s*=\s*innodb\b/i.test(sql)) scores.mysql += 4
  if (/\b(mediumtext|longtext|tinytext|mediumblob|longblob|mediumint)\b/i.test(sql)) scores.mysql += 3
  if (/\bunsigned\b/i.test(sql)) scores.mysql += 2
  if (/\bjson\b/i.test(sql)) scores.mysql += 1

  if (/\bidentity\s*\(/i.test(sql)) scores.sqlserver += 5
  if (/\[dbo\]|\[[a-z_][a-z0-9_]*\]\s*\.\s*\[/i.test(sql)) scores.sqlserver += 5
  if (/\bnvarchar\s*\(/i.test(sql)) scores.sqlserver += 4
  if (/\bgetdate\s*\(|\bdateadd\s*\(|\bnewid\s*\(/i.test(sql)) scores.sqlserver += 4
  if (/^\s*go\s*$/im.test(sql)) scores.sqlserver += 4
  if (/\bclustered\b|\bnonclustered\b/i.test(sql)) scores.sqlserver += 2

  if (/\bvarchar2\s*\(/i.test(sql)) scores.oracle += 6
  if (/\bnumber\s*\(/i.test(sql)) scores.oracle += 4
  if (/\bsysdate\b|\bsystimestamp\b/i.test(sql)) scores.oracle += 4
  if (/\bxmltype\b|\bnclob\b|\btablespace\b/i.test(sql)) scores.oracle += 4
  if (/\bgenerated\s+(?:always|by\s+default)\s+as\s+identity\b/i.test(sql)) scores.oracle += 1
  if (/\braw\s*\(\s*\d+\s*\)/i.test(sql)) scores.oracle += 3

  if (/\bautoincrement\b/i.test(sql)) scores.sqlite += 5
  if (/\bwithout\s+rowid\b|\bpragma\s+|\bstrict\s*;/i.test(sql)) scores.sqlite += 4
  if (/\binteger\s+primary\s+key\s+autoincrement\b/i.test(sql)) scores.sqlite += 4

  if (/\bjsonb\b|\bbytea\b|\btimestamptz\b/i.test(lower)) scores.postgresql += 6
  if (/\bserial\b|\bbigserial\b|\bsmallserial\b/i.test(sql)) scores.postgresql += 4
  if (/::[a-z]/i.test(sql)) scores.postgresql += 3
  if (/\bcreate\s+type\b[\s\S]*?\bas\s+enum\b/i.test(sql)) scores.postgresql += 4
  if (/\bgenerated\s+(?:always|by\s+default)\s+as\s+identity\b/i.test(sql)) scores.postgresql += 3
  if (/\busing\s+gin\b|\busing\s+gist\b/i.test(sql)) scores.postgresql += 2

  if (scores.mariadb > 0 && scores.mysql >= scores.mariadb) scores.mysql += scores.mariadb
  if (scores.mariadb > 0 && scores.mysql > scores.mariadb) scores.mariadb = 0
  if (scores.mariadb > 0 && scores.mysql < scores.mariadb) scores.mysql = 0

  let best: DbmsId = 'mysql'
  let bestScore = -1
  for (const key of Object.keys(scores) as DbmsId[]) {
    const score = scores[key]
    if (score > bestScore) {
      best = key
      bestScore = score
    }
  }
  return best
}

function stripComments(sql: string): string {
  let out = ''
  let quote: string | null = null
  for (let i = 0; i < sql.length; i += 1) {
    const char = sql[i]
    const next = sql[i + 1]
    if (quote) {
      out += char
      if (char === '\\' && quote !== ']' && i + 1 < sql.length) {
        out += next
        i += 1
      } else if (quote === ']' && char === ']' && next === ']') {
        out += next
        i += 1
      } else if (char === quote) {
        quote = null
      }
      continue
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char
      out += char
      continue
    }
    if (char === '[') {
      quote = ']'
      out += char
      continue
    }
    if (char === '-' && next === '-') {
      while (i < sql.length && sql[i] !== '\n') i += 1
      out += '\n'
      continue
    }
    if (char === '#') {
      while (i < sql.length && sql[i] !== '\n') i += 1
      out += '\n'
      continue
    }
    if (char === '/' && next === '*') {
      i += 2
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i += 1
      i += 1
      out += ' '
      continue
    }
    out += char
  }
  return out
}

function splitStatements(sql: string): string[] {
  const cleaned = stripComments(sql).replace(/^\s*GO\s*$/gim, ';')
  const statements: string[] = []
  let current = ''
  let depth = 0
  let quote: string | null = null
  for (let i = 0; i < cleaned.length; i += 1) {
    const char = cleaned[i]
    const next = cleaned[i + 1]
    if (quote) {
      current += char
      if (char === '\\' && quote !== ']' && i + 1 < cleaned.length) {
        current += next
        i += 1
      } else if (quote === ']' && char === ']' && next === ']') {
        current += next
        i += 1
      } else if (char === quote) {
        quote = null
      }
      continue
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char
      current += char
      continue
    }
    if (char === '[') {
      quote = ']'
      current += char
      continue
    }
    if (char === '(') depth += 1
    if (char === ')') depth = Math.max(0, depth - 1)
    if (char === ';' && depth === 0) {
      if (current.trim()) statements.push(current.trim())
      current = ''
    } else {
      current += char
    }
  }
  if (current.trim()) statements.push(current.trim())
  return statements
}

type ReadIdentifierResult = { value: string; end: number }

function readIdentifier(input: string, start: number): ReadIdentifierResult {
  let pos = start
  while (pos < input.length && /\s/.test(input[pos])) pos += 1
  if (pos >= input.length) return { value: '', end: pos }
  const char = input[pos]
  if (char === '`' || char === '"') {
    let value = ''
    pos += 1
    while (pos < input.length) {
      const current = input[pos]
      if (current === char) {
        if (input[pos + 1] === char) {
          value += char
          pos += 2
          continue
        }
        pos += 1
        break
      }
      value += current
      pos += 1
    }
    return { value, end: pos }
  }
  if (char === '[') {
    let value = ''
    pos += 1
    while (pos < input.length) {
      const current = input[pos]
      if (current === ']') {
        if (input[pos + 1] === ']') {
          value += ']'
          pos += 2
          continue
        }
        pos += 1
        break
      }
      value += current
      pos += 1
    }
    return { value, end: pos }
  }
  const match = /^[A-Za-z_][A-Za-z0-9_$#]*/.exec(input.slice(pos))
  if (!match) return { value: '', end: pos }
  return { value: match[0], end: pos + match[0].length }
}

function readQualifiedName(input: string, start: number): { name: string; schema?: string; end: number } {
  let pos = start
  while (pos < input.length && /\s/.test(input[pos])) pos += 1
  const parts: string[] = []
  while (pos < input.length) {
    const identifier = readIdentifier(input, pos)
    if (!identifier.value) break
    parts.push(identifier.value)
    pos = identifier.end
    while (pos < input.length && /\s/.test(input[pos])) pos += 1
    if (input[pos] === '.') {
      pos += 1
      continue
    }
    break
  }
  const name = parts[parts.length - 1] ?? ''
  const schema = parts.length > 1 ? parts[parts.length - 2] : undefined
  return { name, schema, end: pos }
}

type RawToken = { text: string; upper: string; start: number; end: number; kind: 'word' | 'paren' | 'string' | 'symbol' }

function tokenizeRaw(input: string): RawToken[] {
  const tokens: RawToken[] = []
  let pos = 0
  while (pos < input.length) {
    if (/\s/.test(input[pos])) {
      pos += 1
      continue
    }
    const start = pos
    const char = input[pos]
    if (char === "'") {
      pos += 1
      while (pos < input.length) {
        if (input[pos] === '\\') {
          pos += 2
          continue
        }
        if (input[pos] === "'") {
          if (input[pos + 1] === "'") {
            pos += 2
            continue
          }
          pos += 1
          break
        }
        pos += 1
      }
      const text = input.slice(start, pos)
      tokens.push({ text, upper: text.toUpperCase(), start, end: pos, kind: 'string' })
      continue
    }
    if (char === '`' || char === '"' || char === '[') {
      const close = char === '[' ? ']' : char
      pos += 1
      while (pos < input.length) {
        if (input[pos] === close) {
          if (input[pos + 1] === close) {
            pos += 2
            continue
          }
          pos += 1
          break
        }
        pos += 1
      }
      const text = input.slice(start, pos)
      tokens.push({ text, upper: text.toUpperCase(), start, end: pos, kind: 'word' })
      continue
    }
    if (char === '(') {
      const close = findMatchingParen(input, pos)
      pos = close >= 0 ? close + 1 : input.length
      const text = input.slice(start, pos)
      tokens.push({ text, upper: text.toUpperCase(), start, end: pos, kind: 'paren' })
      continue
    }
    const wordMatch = /^[A-Za-z_][A-Za-z0-9_$#]*/.exec(input.slice(pos))
    if (wordMatch) {
      pos += wordMatch[0].length
      tokens.push({ text: wordMatch[0], upper: wordMatch[0].toUpperCase(), start, end: pos, kind: 'word' })
      continue
    }
    pos += 1
    const text = input.slice(start, pos)
    tokens.push({ text, upper: text.toUpperCase(), start, end: pos, kind: 'symbol' })
  }
  return tokens
}

function parseColumnType(rest: string): { typeRaw: string; constraints: string } {
  const tokens = tokenizeRaw(rest)
  const typeTokens: string[] = []
  let stopIndex = tokens.length
  const included: RawToken[] = []
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]
    const upper = token.upper
    const previous = included[included.length - 1]
    const prevUpper = previous?.upper ?? ''
    const beforePrevious = included[included.length - 2]?.upper ?? ''

    const continuation =
      (upper === 'PRECISION' && prevUpper === 'DOUBLE') ||
      (upper === 'VARYING' && ['CHARACTER', 'CHAR', 'NCHAR', 'NATIONAL'].includes(prevUpper)) ||
      (upper === 'CHARACTER' && prevUpper === 'NATIONAL') ||
      (upper === 'CHAR' && prevUpper === 'NATIONAL') ||
      (upper === 'RAW' && prevUpper === 'LONG') ||
      (upper === 'VARYING' && prevUpper === 'CHARACTER' && beforePrevious === 'NATIONAL') ||
      (['WITH', 'WITHOUT'].includes(upper) && ['TIME', 'TIMESTAMP'].includes(prevUpper)) ||
      (['TIME', 'ZONE'].includes(upper) && ['WITH', 'WITHOUT', 'TIME'].includes(prevUpper)) ||
      (['UNSIGNED', 'ZEROFILL'].includes(upper)) ||
      (prevUpper === 'INTERVAL' && !STOP_WORDS.has(upper)) ||
      (prevUpper === 'INTERVAL' && STOP_WORDS.has(upper) && ['DAY', 'SECOND', 'MONTH', 'YEAR', 'HOUR', 'MINUTE'].includes(upper)) ||
      (tokens[i - 1]?.kind === 'word' && token.kind === 'paren' && typeTokens.length > 0 && !STOP_WORDS.has(prevUpper))

    const isCharacterSetOption = upper === 'CHARACTER' && tokens[i + 1]?.upper === 'SET'
    if (token.kind === 'word' && STOP_WORDS.has(upper) && !continuation) {
      stopIndex = i
      break
    }
    if (isCharacterSetOption) {
      stopIndex = i
      break
    }
    if (token.kind === 'symbol') {
      if (token.text === ',' && typeTokens.length > 0) {
        // part of type args usually captured inside paren; comma here means next constraint
        stopIndex = i
        break
      }
      if (token.text === '-') {
        typeTokens.push('-')
        included.push(token)
        continue
      }
      stopIndex = i
      break
    }
    if (token.kind === 'paren' && typeTokens.length === 0) {
      stopIndex = i
      break
    }
    if (token.kind === 'paren') {
      typeTokens[typeTokens.length - 1] = `${typeTokens[typeTokens.length - 1]}${token.text}`
      included.push(token)
      continue
    }
    typeTokens.push(token.text)
    included.push(token)
  }
  const constraintsStart = tokens[stopIndex]?.start ?? rest.length
  let typeRaw = typeTokens.join(' ').replace(/\s+\(/g, '(').trim()
  typeRaw = typeRaw.replace(/^\(/, '')
  return { typeRaw, constraints: rest.slice(constraintsStart).trim() }
}

function extractDefault(constraints: string): string | undefined {
  const match = /\bDEFAULT\b/i.exec(constraints)
  if (!match) return undefined
  let pos = match.index + match[0].length
  while (pos < constraints.length && /\s/.test(constraints[pos])) pos += 1
  const start = pos
  let depth = 0
  let quote: string | null = null
  while (pos < constraints.length) {
    const char = constraints[pos]
    const next = constraints[pos + 1]
    if (quote) {
      if (char === '\\' && quote !== ']' && pos + 1 < constraints.length) {
        pos += 2
        continue
      }
      if (char === quote) {
        if (next === quote) {
          pos += 2
          continue
        }
        quote = null
      }
      pos += 1
      continue
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char
      pos += 1
      continue
    }
    if (char === '(') depth += 1
    if (char === ')') depth = Math.max(0, depth - 1)
    if (depth === 0 && /\s/.test(char)) {
      let look = pos
      while (look < constraints.length && /\s/.test(constraints[look])) look += 1
      const rest = constraints.slice(look)
      const word = /^[A-Za-z_][A-Za-z0-9_]*/.exec(rest)?.[0]?.toUpperCase()
      if (word && (STOP_WORDS.has(word) || word === 'CHARACTER')) {
        // NULL as a standalone default is treated as no explicit default
        break
      }
    }
    pos += 1
  }
  const value = constraints.slice(start, pos).trim()
  if (!value || value.toUpperCase() === 'NULL') return undefined
  return value
}

function parseOnAction(tail: string, action: 'DELETE' | 'UPDATE'): string | undefined {
  const match = new RegExp(`ON\\s+${action}\\s+(CASCADE|SET\\s+NULL|SET\\s+DEFAULT|RESTRICT|NO\\s+ACTION)`, 'i').exec(tail)
  return match ? match[1].replace(/\s+/g, ' ').toUpperCase() : undefined
}

function parseReferences(constraints: string): { refTable: string; refColumns: string[]; onDelete?: string; onUpdate?: string } | undefined {
  const match = /\bREFERENCES\b/i.exec(constraints)
  if (!match) return undefined
  let pos = match.index + match[0].length
  const qualified = readQualifiedName(constraints, pos)
  pos = qualified.end
  while (pos < constraints.length && /\s/.test(constraints[pos])) pos += 1
  let refColumns: string[] = []
  if (constraints[pos] === '(') {
    const close = findMatchingParen(constraints, pos)
    if (close > pos) {
      refColumns = splitTopLevel(constraints.slice(pos + 1, close)).map((item) => stripQuotes(item.trim()))
      pos = close + 1
    }
  }
  const tail = constraints.slice(pos)
  return {
    refTable: qualified.name,
    refColumns: refColumns.length ? refColumns : ['id'],
    onDelete: parseOnAction(tail, 'DELETE'),
    onUpdate: parseOnAction(tail, 'UPDATE'),
  }
}

function parseCheckExpression(input: string): string | undefined {
  const match = /\bCHECK\s*\(/i.exec(input)
  if (!match) return undefined
  const open = match.index + match[0].length - 1
  const close = findMatchingParen(input, open)
  if (close < 0) return undefined
  return input.slice(open + 1, close).trim()
}

function parseGenerated(input: string): { expression: string; stored?: boolean } | undefined {
  const match = /\bGENERATED\s+(?:ALWAYS\s+)?AS\s*\(/i.exec(input) ?? /(?:^|\s)AS\s*\(/i.exec(input)
  if (!match) return undefined
  const open = match.index + match[0].length - 1
  const close = findMatchingParen(input, open)
  if (close < 0) return undefined
  const expression = input.slice(open + 1, close).trim()
  const tail = input.slice(close + 1)
  const stored = /\bSTORED\b|\bPERSISTED\b/i.test(tail) ? true : /\bVIRTUAL\b/i.test(tail) ? false : undefined
  return { expression, stored }
}

type ParseContext = {
  dbms: DbmsId
  tables: UnifiedTable[]
  enums: UnifiedEnum[]
  views: UnifiedView[]
  features: PreservedFeature[]
  preserved: string[]
  warnings: string[]
  pendingAlters: string[]
  pendingIndexes: Array<{ unique: boolean; name: string; tableName: string; columns: string[]; expressions: string[]; predicate?: string; kind: UnifiedIndex['kind']; method?: string }>
}

function feature(ctx: ParseContext, location: string, key: string, detail: string, raw?: string) {
  ctx.features.push({ id: uid('feat'), location, feature: key, detail, raw, sourceDbms: ctx.dbms })
}

function parseColumn(ctx: ParseContext, table: UnifiedTable, definition: string, columnIndex: number): UnifiedColumn | undefined {
  let pos = 0
  while (pos < definition.length && /\s/.test(definition[pos])) pos += 1
  const identifier = readIdentifier(definition, pos)
  if (!identifier.value) return undefined
  const name = identifier.value
  const rest = definition.slice(identifier.end).trim()
  if (!rest) {
    ctx.warnings.push(`Column "${table.name}.${name}" has no data type.`)
    return undefined
  }
  const { typeRaw, constraints } = parseColumnType(rest)
  const canonical: CanonicalType = parseCanonical(typeRaw || 'TEXT', ctx.dbms)
  const inlineRef = parseReferences(constraints)
  const isPk = /\bPRIMARY\s+KEY\b/i.test(constraints)
  const notNull = /\bNOT\s+NULL\b/i.test(constraints)
  const isUnique = /\bUNIQUE\b/i.test(constraints)
  const identityClause = /\bGENERATED\s+(?:ALWAYS|BY\s+DEFAULT)\s+(?:ON\s+NULL\s+)?AS\s+IDENTITY\b/i
  const autoIncrement = /\bAUTO_INCREMENT\b|\bAUTOINCREMENT\b/i.test(constraints)
    || /\bIDENTITY\s*(?:\([^)]*\))?/i.test(constraints)
    || identityClause.test(constraints)
    || ['serial', 'bigserial', 'smallserial'].includes(canonical.variant ?? '')
  let identity: { seed: number; increment: number } | undefined
  const identityMatch = /\bIDENTITY\s*\(\s*(-?\d+)\s*,\s*(-?\d+)\s*\)/i.exec(constraints) ?? /\bIDENTITY\s*\(\s*\)/i.exec(constraints)
  if (identityMatch) {
    const seed = identityMatch[1] ? Number.parseInt(identityMatch[1], 10) : 1
    const increment = identityMatch[2] ? Number.parseInt(identityMatch[2], 10) : 1
    identity = { seed: Number.isFinite(seed) ? seed : 1, increment: Number.isFinite(increment) ? increment : 1 }
  } else if (autoIncrement) {
    identity = { seed: 1, increment: 1 }
  }
  const generated = parseGenerated(constraints)
  // "GENERATED BY DEFAULT AS IDENTITY" contains the word DEFAULT but is not a column default.
  const defaultMatch = extractDefault(constraints.replace(/\bGENERATED\s+(?:ALWAYS|BY\s+DEFAULT)\s+(?:ON\s+NULL\s+)?AS\s+IDENTITY\b/ig, ''))
  const check = parseCheckExpression(constraints)
  const commentMatch = /\bCOMMENT\s+'((?:''|\\.|[^'])*)'/i.exec(constraints)
  const collateMatch = /\bCOLLATE\s+([A-Za-z0-9_]+)/i.exec(constraints)
  const charsetMatch = /(?:CHARACTER\s+SET|CHARSET)\s*=?\s*([A-Za-z0-9_]+)/i.exec(constraints)
  const onUpdateMatch = /\bON\s+UPDATE\s+([A-Za-z_][A-Za-z0-9_]*(?:\([^)]*\))?)/i.exec(constraints)

  const metadata: Record<string, unknown> = {}
  if (onUpdateMatch) {
    metadata.onUpdate = onUpdateMatch[1]
    feature(ctx, `${table.name}.${name}`, 'column.onUpdate', 'ON UPDATE clause is not portable across DBMS.', onUpdateMatch[0])
  }
  if (canonical.kind === 'enum' && canonical.variant === 'set') {
    feature(ctx, `${table.name}.${name}`, 'column.set', 'Multi-valued SET type has no direct equivalent.', typeRaw)
  }
  if (canonical.kind === 'unknown') {
    feature(ctx, `${table.name}.${name}`, 'column.unknownType', `Data type "${typeRaw}" is not recognised by the type mapper; raw definition is preserved.`, typeRaw)
  }
  if (collateMatch) metadata.collation = collateMatch[1]
  if (charsetMatch) metadata.charset = charsetMatch[1]
  if (autoIncrement && canonical.variant?.includes('serial')) metadata.serial = true

  const column: UnifiedColumn = {
    id: `${table.id}_col_${columnIndex}_${name}`,
    name,
    dataType: canonical.kind === 'enum' ? typeRaw.replace(/\s+/g, ' ').trim() : typeRaw.toUpperCase().replace(/\s+/g, ' '),
    canonicalType: canonical,
    originalType: typeRaw,
    nullable: isPk ? false : !notNull,
    primaryKey: isPk || undefined,
    unique: isUnique || undefined,
    autoIncrement: autoIncrement || undefined,
    identity,
    default: defaultMatch,
    generated,
    check,
    enumValues: canonical.kind === 'enum' ? canonical.enumValues : undefined,
    comment: commentMatch ? commentMatch[1].replace(/''/g, "'") : undefined,
    collation: collateMatch?.[1],
    charset: charsetMatch?.[1],
    metadata: Object.keys(metadata).length ? metadata : undefined,
  }

  if (inlineRef) {
    table.foreignKeys.push({
      id: uid('fk'),
      name: `fk_${table.name}_${name}_${inlineRef.refTable}`,
      columns: [name],
      refTable: inlineRef.refTable,
      refColumns: inlineRef.refColumns,
      onDelete: inlineRef.onDelete,
      onUpdate: inlineRef.onUpdate,
    })
    column.metadata = { ...(column.metadata ?? {}), references: inlineRef.refTable }
  }
  if (isPk) {
    if (!table.primaryKey.includes(name)) table.primaryKey.push(name)
  }
  if (isUnique) {
    table.uniques.push({ id: uid('uniq'), columns: [name] })
  }
  return column
}

function parseTableDefinition(ctx: ParseContext, table: UnifiedTable, definition: string, columnCounter: { value: number }) {
  const trimmed = definition.trim()
  if (!trimmed) return
  if (/^(CONSTRAINT\b|PRIMARY\s+KEY\b|FOREIGN\s+KEY\b|UNIQUE\b|CHECK\b|(FULLTEXT|SPATIAL)?\s*(KEY|INDEX)\b)/i.test(trimmed)) {
    let rest = trimmed
    let constraintName: string | undefined
    const constraintMatch = /^CONSTRAINT\s+/i.exec(rest)
    if (constraintMatch) {
      const identifier = readIdentifier(rest, constraintMatch[0].length)
      constraintName = identifier.value || undefined
      rest = rest.slice(identifier.end).trim()
    }
    const pkMatch = /^PRIMARY\s+KEY\s*\(([^)]*)\)/i.exec(rest)
    if (pkMatch) {
      const cols = splitTopLevel(pkMatch[1]).map((item) => stripQuotes(item.trim())).filter(Boolean)
      for (const col of cols) if (!table.primaryKey.includes(col)) table.primaryKey.push(col)
      return
    }
    const fkMatch = /^FOREIGN\s+KEY\s*(?:([A-Za-z0-9_`"[\]]+)\s*)?\(([^)]*)\)\s*REFERENCES\s+([\s\S]+)$/i.exec(rest)
    if (fkMatch) {
      const cols = splitTopLevel(fkMatch[2]).map((item) => stripQuotes(item.trim())).filter(Boolean)
      const ref = parseReferences(`REFERENCES ${fkMatch[3]}`)
      if (cols.length && ref) {
        table.foreignKeys.push({
          id: uid('fk'),
          name: constraintName ?? `fk_${table.name}_${cols.join('_')}_${ref.refTable}`,
          columns: cols,
          refTable: ref.refTable,
          refColumns: ref.refColumns,
          onDelete: ref.onDelete,
          onUpdate: ref.onUpdate,
        })
      }
      return
    }
    const uniqueMatch = /^UNIQUE(?:\s+KEY|\s+INDEX)?\s*(?:([A-Za-z0-9_`"[\]]+)\s*)?\(([^)]*)\)/i.exec(rest)
    if (uniqueMatch) {
      const cols = splitTopLevel(uniqueMatch[2]).map((item) => stripQuotes(item.trim())).filter(Boolean)
      if (cols.length) {
        table.uniques.push({ id: uid('uniq'), name: constraintName ?? (stripQuotes(uniqueMatch[1] ?? '') || undefined), columns: cols })
        if (cols.length === 1) {
          const col = table.columns.find((item) => item.name === cols[0])
          if (col) col.unique = true
        }
      }
      return
    }
    const checkMatch = /^CHECK\s*\(/i.exec(rest)
    if (checkMatch) {
      const open = checkMatch[0].length - 1
      const close = findMatchingParen(rest, open)
      if (close > open) {
        table.checks.push({ id: uid('chk'), name: constraintName, expression: rest.slice(open + 1, close).trim() })
      }
      return
    }
    const indexMatch = /^(FULLTEXT|SPATIAL)?\s*(?:KEY|INDEX)?\s*(?:([A-Za-z0-9_`"[\]]+)\s*)?\(([^)]*)\)/i.exec(rest)
    if (indexMatch) {
      const kindRaw = (indexMatch[1] ?? '').toUpperCase()
      const kind: UnifiedIndex['kind'] = kindRaw === 'FULLTEXT' ? 'fulltext' : kindRaw === 'SPATIAL' ? 'spatial' : 'btree'
      const idxName = stripQuotes(indexMatch[2] ?? '') || `idx_${table.name}_${table.indexes.length + 1}`
      const parts = splitTopLevel(indexMatch[3])
      const columns: string[] = []
      const expressions: string[] = []
      for (const part of parts) {
        const clean = part.trim().replace(/\s+(ASC|DESC)$/i, '')
        if (/^[A-Za-z_][A-Za-z0-9_$#]*$/.test(clean) || /^[`"[].*[`"\]]$/.test(clean)) {
          columns.push(stripQuotes(clean))
        } else {
          expressions.push(clean)
        }
      }
      table.indexes.push({ id: uid('idx'), name: idxName, columns, expressions: expressions.length ? expressions : undefined, kind })
      if (kind === 'fulltext' || kind === 'spatial') {
        feature(ctx, table.name, `index.${kind}`, `${kindRaw} index "${idxName}" needs a DBMS-specific indexing strategy.`, trimmed)
      }
      return
    }
    ctx.warnings.push(`Unrecognised table constraint in ${table.name}: ${trimmed}`)
    return
  }
  const column = parseColumn(ctx, table, trimmed, columnCounter.value)
  columnCounter.value += 1
  if (column) table.columns.push(column)
}

function applyTableTail(ctx: ParseContext, table: UnifiedTable, tail: string) {
  if (!tail) return
  const engine = /\bENGINE\s*=\s*([A-Za-z0-9_]+)/i.exec(tail)?.[1]
  const charset = /\b(?:DEFAULT\s+)?(?:CHARACTER\s+SET|CHARSET)\s*=?\s*([A-Za-z0-9_]+)/i.exec(tail)?.[1]
  const collation = /\bCOLLATE\s*=?\s*([A-Za-z0-9_]+)/i.exec(tail)?.[1]
  const autoInc = /\bAUTO_INCREMENT\s*=\s*(\d+)/i.exec(tail)?.[1]
  const comment = /\bCOMMENT\s*=\s*'((?:''|\\.|[^'])*)'/i.exec(tail)?.[1]
  const metadata: Record<string, unknown> = {}
  if (engine) {
    metadata.engine = engine
    feature(ctx, table.name, 'table.engine', `Storage engine "${engine}" is DBMS-specific and preserved in metadata.`, tail.trim())
  }
  if (charset) {
    metadata.charset = charset
    feature(ctx, table.name, 'table.charset', `Character set "${charset}" cannot be reproduced automatically.`, tail.trim())
  }
  if (collation) {
    metadata.collation = collation
    feature(ctx, table.name, 'table.collation', `Collation "${collation}" cannot be reproduced automatically.`, tail.trim())
  }
  if (autoInc) metadata.autoIncrementStart = Number.parseInt(autoInc, 10)
  if (/WITHOUT\s+ROWID/i.test(tail)) metadata.withoutRowid = true
  if (/\bSTRICT\b/i.test(tail)) metadata.strict = true
  if (/PARTITION\s+BY/i.test(tail)) {
    metadata.partitioning = tail.trim()
    feature(ctx, table.name, 'table.partitioning', 'Table partitioning clause is preserved but not converted.', tail.trim())
  }
  if (comment) table.comment = comment.replace(/''/g, "'")
  if (Object.keys(metadata).length) table.metadata = { ...(table.metadata ?? {}), ...metadata }
}

function parseCreateTable(ctx: ParseContext, statement: string): UnifiedTable | undefined {
  const head = /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:TEMPORARY\s+|UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?/i.exec(statement)
  if (!head) return undefined
  const qualified = readQualifiedName(statement, head[0].length)
  if (!qualified.name) return undefined
  let pos = qualified.end
  while (pos < statement.length && /\s/.test(statement[pos])) pos += 1
  if (statement[pos] === '.') {
    pos += 1
    const next = readQualifiedName(statement, pos)
    qualified.name = next.name || qualified.name
    pos = next.end
    while (pos < statement.length && /\s/.test(statement[pos])) pos += 1
  }
  if (statement[pos] !== '(') {
    ctx.preserved.push(statement)
    ctx.warnings.push(`CREATE TABLE ${qualified.name} has no column list and was preserved as raw SQL.`)
    return undefined
  }
  const close = findMatchingParen(statement, pos)
  if (close < 0) {
    ctx.warnings.push(`Could not parse CREATE TABLE ${qualified.name}: unbalanced parentheses.`)
    return undefined
  }
  const body = statement.slice(pos + 1, close)
  const tail = statement.slice(close + 1).replace(/;\s*$/, '').trim()
  const table: UnifiedTable = {
    id: uid('tbl'),
    name: qualified.name,
    schema: qualified.schema,
    columns: [],
    primaryKey: [],
    foreignKeys: [],
    uniques: [],
    checks: [],
    indexes: [],
    metadata: {},
  }
  const columnCounter = { value: 0 }
  for (const definition of splitTopLevel(body)) parseTableDefinition(ctx, table, definition, columnCounter)
  applyTableTail(ctx, table, tail)
  for (const pk of table.primaryKey) {
    const col = table.columns.find((item) => item.name === pk)
    if (col) {
      col.primaryKey = true
      col.nullable = false
    }
  }
  for (const column of table.columns) {
    if (column.primaryKey && !table.primaryKey.includes(column.name)) table.primaryKey.push(column.name)
    if (column.unique && !table.uniques.some((u) => u.columns.length === 1 && u.columns[0] === column.name)) {
      table.uniques.push({ id: uid('uniq'), columns: [column.name] })
    }
    const fkColumns = table.foreignKeys.filter((fk) => fk.columns.includes(column.name))
    if (fkColumns.length) {
      column.metadata = { ...(column.metadata ?? {}), foreignKey: true }
    }
  }
  // enum (e.g. PostgreSQL custom type) will be resolved after all statements are parsed
  return table
}

function parseCreateType(ctx: ParseContext, statement: string) {
  const match = /^CREATE\s+TYPE\s+(?:IF\s+NOT\s+EXISTS\s+)?/i.exec(statement)
  if (!match) return
  const qualified = readQualifiedName(statement, match[0].length)
  const rest = statement.slice(qualified.end).trim()
  const enumMatch = /^AS\s+ENUM\s*\(([\s\S]*)\)\s*;?$/i.exec(rest)
  if (enumMatch && qualified.name) {
    ctx.enums.push({ name: qualified.name, values: parseEnumValues(enumMatch[1]) })
    return
  }
  ctx.preserved.push(statement)
  if (qualified.name) feature(ctx, qualified.name, 'type.custom', 'Custom type definition is preserved but not converted.', statement)
}

function parseCreateIndex(ctx: ParseContext, statement: string) {
  const match = /^CREATE\s+(UNIQUE\s+)?(?:(BTREE|HASH|FULLTEXT|SPATIAL)\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?/i.exec(statement)
  if (!match) return
  const unique = Boolean(match[1])
  const prefixKind = (match[2] ?? '').toUpperCase()
  const nameResult = readIdentifier(statement, match[0].length)
  let pos = nameResult.end
  while (pos < statement.length && /\s/.test(statement[pos])) pos += 1
  const onMatch = /^ON\b/i.exec(statement.slice(pos))
  if (!onMatch) return
  pos += onMatch[0].length
  const tableRef = readQualifiedName(statement, pos)
  pos = tableRef.end
  while (pos < statement.length && /\s/.test(statement[pos])) pos += 1
  let method: string | undefined
  const usingMatch = /^USING\s+([A-Za-z0-9_]+)\s*/i.exec(statement.slice(pos))
  if (usingMatch) {
    method = usingMatch[1].toLowerCase()
    pos += usingMatch[0].length
  }
  while (pos < statement.length && /\s/.test(statement[pos])) pos += 1
  if (statement[pos] !== '(') return
  const close = findMatchingParen(statement, pos)
  if (close < 0) return
  const rawParts = splitTopLevel(statement.slice(pos + 1, close))
  const columns: string[] = []
  const expressions: string[] = []
  for (const rawPart of rawParts) {
    const clean = rawPart.trim().replace(/\s+(ASC|DESC)(\s+NULLS\s+(FIRST|LAST))?$/i, '')
    if (/^[A-Za-z_][A-Za-z0-9_$#]*$/.test(clean) || /^[`"[].*[`"\]]$/.test(clean)) columns.push(stripQuotes(clean))
    else expressions.push(clean)
  }
  const tail = statement.slice(close + 1).replace(/;\s*$/, '').trim()
  let predicate: string | undefined
  const whereMatch = /\bWHERE\s+([\s\S]+)$/i.exec(tail)
  if (whereMatch) predicate = whereMatch[1].trim()
  const kind: UnifiedIndex['kind'] = prefixKind === 'FULLTEXT' ? 'fulltext' : prefixKind === 'SPATIAL' ? 'spatial' : prefixKind === 'HASH' ? 'hash' : 'btree'
  if (kind === 'fulltext' || kind === 'spatial') {
    feature(ctx, `${tableRef.name}.${nameResult.value}`, `index.${kind}`, `${prefixKind} index needs a DBMS-specific indexing strategy.`, statement)
  }
  ctx.pendingIndexes.push({ unique, name: nameResult.value || `idx_${tableRef.name}_${ctx.pendingIndexes.length + 1}`, tableName: tableRef.name, columns, expressions, predicate, kind, method })
}

function applyPending(ctx: ParseContext) {
  for (const pending of ctx.pendingIndexes) {
    const table = ctx.tables.find((item) => item.name === pending.tableName)
    if (!table) {
      ctx.warnings.push(`Index ${pending.name} references unknown table ${pending.tableName}.`)
      continue
    }
    table.indexes.push({
      id: uid('idx'),
      name: pending.name,
      columns: pending.columns,
      expressions: pending.expressions.length ? pending.expressions : undefined,
      unique: pending.unique || undefined,
      method: pending.method,
      kind: pending.kind,
      predicate: pending.predicate,
      metadata: pending.predicate ? { partial: true } : undefined,
    })
  }
  for (const statement of ctx.pendingAlters) {
    const match = /^ALTER\s+TABLE\s+(?:ONLY\s+)?/i.exec(statement)
    if (!match) continue
    const qualified = readQualifiedName(statement, match[0].length)
    const table = ctx.tables.find((item) => item.name === qualified.name)
    if (!table) continue
    const rest = statement.slice(qualified.end).trim()
    const addMatch = /^ADD\s+([\s\S]+)$/i.exec(rest)
    if (!addMatch) {
      ctx.preserved.push(statement)
      continue
    }
    let addBody = addMatch[1].trim()
    const constraintMatch = /^CONSTRAINT\s+/i.exec(addBody)
    let constraintName: string | undefined
    if (constraintMatch) {
      const identifier = readIdentifier(addBody, constraintMatch[0].length)
      constraintName = identifier.value || undefined
      addBody = addBody.slice(identifier.end).trim()
    }
    const fkMatch = /^FOREIGN\s+KEY\s*\(([^)]*)\)\s*REFERENCES\s+([\s\S]+)$/i.exec(addBody)
    if (fkMatch) {
      const cols = splitTopLevel(fkMatch[1]).map((item) => stripQuotes(item.trim())).filter(Boolean)
      const ref = parseReferences(`REFERENCES ${fkMatch[2]}`)
      if (cols.length && ref) {
        table.foreignKeys.push({
          id: uid('fk'),
          name: constraintName ?? `fk_${table.name}_${cols.join('_')}_${ref.refTable}`,
          columns: cols,
          refTable: ref.refTable,
          refColumns: ref.refColumns,
          onDelete: ref.onDelete,
          onUpdate: ref.onUpdate,
        })
        for (const colName of cols) {
          const col = table.columns.find((item) => item.name === colName)
          if (col) col.metadata = { ...(col.metadata ?? {}), foreignKey: true }
        }
      }
      continue
    }
    const pkMatch = /^PRIMARY\s+KEY\s*\(([^)]*)\)/i.exec(addBody)
    if (pkMatch) {
      const cols = splitTopLevel(pkMatch[1]).map((item) => stripQuotes(item.trim())).filter(Boolean)
      for (const colName of cols) {
        if (!table.primaryKey.includes(colName)) table.primaryKey.push(colName)
        const col = table.columns.find((item) => item.name === colName)
        if (col) {
          col.primaryKey = true
          col.nullable = false
        }
      }
      continue
    }
    const uniqueMatch = /^UNIQUE\s*(?:\(([^)]*)\)|\s+([A-Za-z0-9_]+)\s*\(([^)]*)\))/i.exec(addBody)
    if (uniqueMatch) {
      const rawCols = uniqueMatch[1] ?? uniqueMatch[3] ?? ''
      const cols = splitTopLevel(rawCols).map((item) => stripQuotes(item.trim())).filter(Boolean)
      if (cols.length) table.uniques.push({ id: uid('uniq'), name: constraintName, columns: cols })
      continue
    }
    const checkExpr = parseCheckExpression(addBody)
    if (checkExpr !== undefined) {
      table.checks.push({ id: uid('chk'), name: constraintName, expression: checkExpr })
      continue
    }
    ctx.preserved.push(statement)
  }
}

function parseCreateView(ctx: ParseContext, statement: string) {
  const match = /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:MATERIALIZED\s+|TEMP(?:ORARY)?\s+)?VIEW\s+(?:IF\s+NOT\s+EXISTS\s+)?/i.exec(statement)
  if (!match) return false
  const qualified = readQualifiedName(statement, match[0].length)
  const asIndex = /\bAS\b/i.exec(statement.slice(qualified.end))
  if (!qualified.name || !asIndex) {
    ctx.preserved.push(statement)
    return true
  }
  const definition = statement.slice(qualified.end + asIndex.index + asIndex[0].length).trim()
  ctx.views.push({ id: uid('view'), name: qualified.name, definition })
  return true
}

export function parseSql(sql: string, dbms?: DbmsId): ParseResult {
  const detectedDbms = detectDbms(sql)
  const dialect = dbms ?? detectedDbms
  const statements = splitStatements(sql)
  const ctx: ParseContext = {
    dbms: dialect,
    tables: [],
    enums: [],
    views: [],
    features: [],
    preserved: [],
    warnings: [],
    pendingAlters: [],
    pendingIndexes: [],
  }

  for (const statement of statements) {
    const trimmed = statement.trim()
    if (!trimmed) continue
    if (/^CREATE\s+(?:OR\s+REPLACE\s+)?(?:TEMPORARY\s+|UNLOGGED\s+)?TABLE\b/i.test(trimmed)) {
      const table = parseCreateTable(ctx, trimmed)
      if (table) ctx.tables.push(table)
      continue
    }
    if (/^CREATE\s+TYPE\b/i.test(trimmed)) {
      parseCreateType(ctx, trimmed)
      continue
    }
    if (/^CREATE\s+(?:UNIQUE\s+)?(?:(?:BTREE|HASH|FULLTEXT|SPATIAL)\s+)?INDEX\b/i.test(trimmed)) {
      parseCreateIndex(ctx, trimmed)
      continue
    }
    if (/^ALTER\s+TABLE\b/i.test(trimmed)) {
      ctx.pendingAlters.push(trimmed)
      continue
    }
    if (parseCreateView(ctx, trimmed)) continue
    if (/^(INSERT|UPDATE|DELETE|SELECT|SET|USE|PRAGMA|BEGIN|COMMIT|START\s+TRANSACTION|LOCK|UNLOCK|DROP|COMMENT\s+ON|CREATE\s+(?:SCHEMA|DATABASE|SEQUENCE|EXTENSION|TRIGGER|FUNCTION|PROCEDURE|ROLE|USER|INDEX\s+ON))\b/i.test(trimmed)) {
      if (!/^(INSERT|UPDATE|DELETE|SELECT|SET|USE|PRAGMA|BEGIN|COMMIT|START\s+TRANSACTION|LOCK|UNLOCK)\b/i.test(trimmed)) {
        ctx.preserved.push(trimmed)
        if (/^CREATE\s+(?:TRIGGER|FUNCTION|PROCEDURE|SEQUENCE)\b/i.test(trimmed)) {
          const kind = /^CREATE\s+(\w+)/i.exec(trimmed)?.[1]?.toLowerCase() ?? 'object'
          feature(ctx, kind, `statement.${kind}`, `CREATE ${kind.toUpperCase()} statement is preserved but not converted.`, trimmed)
        }
      }
      continue
    }
    ctx.preserved.push(trimmed)
    ctx.warnings.push(`Unrecognised SQL statement was preserved: ${trimmed.slice(0, 80)}`)
  }

  applyPending(ctx)

  // Resolve custom enum references (PostgreSQL CREATE TYPE ... AS ENUM)
  for (const table of ctx.tables) {
    for (const column of table.columns) {
      if (column.canonicalType?.kind === 'unknown') {
        const rawType = stripQuotes(column.dataType.split('.').pop() ?? column.dataType)
        const enumDef = ctx.enums.find((item) => item.name.toLowerCase() === rawType.toLowerCase())
        if (enumDef) {
          column.canonicalType = {
            kind: 'enum',
            enumValues: enumDef.values,
            raw: column.originalType ?? column.dataType,
            variant: enumDef.name,
          }
          column.enumValues = enumDef.values
          column.dataType = enumDef.name
        }
      }
    }
  }

  // de-duplicate tables by name
  const seen = new Set<string>()
  const tables = ctx.tables.filter((table) => {
    const key = table.name.toLowerCase()
    if (seen.has(key)) {
      ctx.warnings.push(`Duplicate table "${table.name}" ignored.`)
      return false
    }
    seen.add(key)
    return true
  })

  const model: UnifiedDatabaseModel = {
    id: uid('model'),
    name: 'Imported schema',
    dbms: dialect,
    tables,
    views: ctx.views,
    enums: ctx.enums,
    conceptual: { entities: [], associations: [], businessRules: [] },
    logical: { entities: [], relations: [] },
    metadata: {
      sourceSql: sql,
      sourceDbms: dialect,
      unsupported: ctx.features,
      preservedStatements: ctx.preserved,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  }

  return { model, detectedDbms, warnings: ctx.warnings, statements: statements.length }
}
