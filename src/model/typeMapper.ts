import type { DbmsId } from './dbms'
import type { CanonicalType } from './types'

function parseArgs(args: string): string[] {
  return args.split(',').map((part) => part.trim()).filter(Boolean)
}

function numericArgs(args: string): { precision?: number; scale?: number } {
  const parts = parseArgs(args)
  const precision = parts[0] !== undefined ? Number.parseInt(parts[0], 10) : undefined
  const scale = parts[1] !== undefined ? Number.parseInt(parts[1], 10) : undefined
  return {
    precision: Number.isFinite(precision) ? precision : undefined,
    scale: Number.isFinite(scale) ? scale : undefined,
  }
}

export function parseEnumValues(args: string): string[] {
  const values: string[] = []
  const regex = /'((?:''|\\.|[^'])*)'/g
  let match: RegExpExecArray | null
  while ((match = regex.exec(args)) !== null) {
    values.push(match[1].replace(/''/g, "'").replace(/\\'/g, "'").replace(/\\\\/g, '\\'))
  }
  return values
}

export function parseCanonical(rawType: string, dbms?: DbmsId, enumValues?: string[]): CanonicalType {
  const raw = (rawType || '').trim().replace(/\s+/g, ' ')
  const upper = raw.toUpperCase()

  const enumMatch = raw.match(/^(ENUM|SET)\s*\(([\s\S]*)\)\s*$/i)
  if (enumMatch) {
    const values = enumValues ?? parseEnumValues(enumMatch[2])
    return {
      kind: 'enum',
      enumValues: values,
      raw,
      variant: enumMatch[1].toLowerCase(),
    }
  }

  const unsigned = /\bUNSIGNED\b/.test(upper)
  let baseWithArgs = upper.replace(/\bUNSIGNED\b/g, '').replace(/\bZEROFILL\b/g, '').replace(/\s+/g, ' ').trim()
  let args = ''
  const parenIndex = baseWithArgs.indexOf('(')
  if (parenIndex >= 0) {
    const closeIndex = baseWithArgs.lastIndexOf(')')
    args = baseWithArgs.slice(parenIndex + 1, closeIndex >= 0 ? closeIndex : undefined).trim()
    baseWithArgs = `${baseWithArgs.slice(0, parenIndex)} ${baseWithArgs.slice(closeIndex + 1)}`.trim()
  }
  const base = baseWithArgs.replace(/\s+/g, ' ').trim()

  const result = (kind: CanonicalType['kind'], extra: Partial<CanonicalType> = {}): CanonicalType => ({
    kind,
    raw,
    unsigned: unsigned || undefined,
    ...extra,
  })

  // timestamp / time precision and time zone
  if (/^TIMESTAMP(?:\(\d+\))?(?: WITH(?:OUT)? TIME ZONE)?$/.test(base) || /^TIMESTAMPTZ$/.test(base) || /^DATETIMEOFFSET$/.test(base)) {
    const withTz = /WITH TIME ZONE|TIMESTAMPTZ|DATETIMEOFFSET/.test(base)
    return result('timestamp', { withTimeZone: withTz, variant: base })
  }
  if (/^TIME(?:\(\d+\))?(?: WITH(?:OUT)? TIME ZONE)?$/.test(base)) {
    return result('time', { withTimeZone: /WITH TIME ZONE/.test(base), variant: base })
  }
  if (/^DATETIME2?$/.test(base) || base === 'SMALLDATETIME') return result('datetime', { variant: base })
  if (base === 'DATE') return result('date')

  if (base === 'BOOLEAN' || base === 'BOOL') return result('boolean')
  if (base === 'BIT') {
    const bits = args ? Number.parseInt(args, 10) : 1
    return result('boolean', { variant: bits === 1 ? 'bit1' : 'bit' })
  }
  if (/^TINYINT(?:\(\d+\))?$/.test(base)) {
    const len = args ? Number.parseInt(args, 10) : undefined
    if (len === 1 && (dbms === 'mysql' || dbms === 'mariadb' || !dbms)) return result('boolean', { variant: 'tinyint1' })
    return result('tinyint', { length: len })
  }
  if (/^(SMALLINT|INT2)$/.test(base)) return result('smallint')
  if (/^(MEDIUMINT|INT|INTEGER|INT4)$/.test(base)) return result('integer')
  if (/^(BIGINT|INT8)$/.test(base)) return result('bigint')
  if (base === 'YEAR') return result('smallint', { variant: 'year' })
  if (/^(DECIMAL|DEC|NUMERIC|NUMBER|FIXED|MONEY|SMALLMONEY)$/.test(base)) {
    const { precision, scale } = numericArgs(args)
    return result('decimal', { precision, scale, variant: base })
  }
  if (/^(FLOAT|REAL|FLOAT4|BINARY_FLOAT)$/.test(base)) {
    const { precision } = numericArgs(args)
    return result('float', { precision })
  }
  if (/^(DOUBLE|DOUBLE PRECISION|FLOAT8|BINARY_DOUBLE)$/.test(base)) return result('double')
  if (/^(CHAR|CHARACTER|NCHAR|NATIONAL CHAR|NATIONAL CHARACTER)$/.test(base)) {
    const length = args ? Number.parseInt(args, 10) : undefined
    return result('char', { length: Number.isFinite(length) ? length : undefined })
  }
  if (/^(VARCHAR|CHARACTER VARYING|NVARCHAR|NATIONAL CHARACTER VARYING|VARCHAR2|NVARCHAR2|SYSNAME)$/.test(base)) {
    const length = args && args.toUpperCase() !== 'MAX' ? Number.parseInt(args, 10) : undefined
    return result('varchar', { length: Number.isFinite(length) ? length : undefined, variant: args.toUpperCase() === 'MAX' ? 'max' : base })
  }
  if (/^(TEXT|TINYTEXT|MEDIUMTEXT|LONGTEXT|NTEXT|CLOB|NCLOB|LONG)$/.test(base)) {
    return result('text', { variant: base })
  }
  if (base === 'JSON' || base === 'JSONB') {
    return result('json', { variant: base === 'JSONB' ? 'jsonb' : 'json' })
  }
  if (base === 'UUID' || base === 'UNIQUEIDENTIFIER') return result('uuid', { variant: base })
  if (/^(BLOB|TINYBLOB|MEDIUMBLOB|LONGBLOB|BYTEA|IMAGE)$/.test(base)) {
    return result('blob', { variant: base })
  }
  if (/^(BINARY|VARBINARY|RAW|LONG RAW)$/.test(base)) {
    const length = args && args.toUpperCase() !== 'MAX' ? Number.parseInt(args, 10) : undefined
    return result('binary', { length: Number.isFinite(length) ? length : undefined, variant: args.toUpperCase() === 'MAX' ? 'max' : base })
  }
  if (base === 'XML' || base === 'XMLTYPE') return result('xml')
  if (/^INTERVAL/.test(base)) return result('interval', { variant: base })
  if (/^SERIAL$/.test(base)) return result('integer', { variant: 'serial' })
  if (/^BIGSERIAL$/.test(base)) return result('bigint', { variant: 'bigserial' })
  if (/^SMALLSERIAL$/.test(base)) return result('smallint', { variant: 'smallserial' })

  return result('unknown', { variant: base })
}

type RenderOptions = {
  enumName?: string
  enumValues?: string[]
}

export function renderType(type: CanonicalType, target: DbmsId, options: RenderOptions = {}): string {
  const length = type.length
  const precision = type.precision
  const scale = type.scale
  const unsigned = type.unsigned && (target === 'mysql' || target === 'mariadb') ? ' UNSIGNED' : ''
  const values = options.enumValues ?? type.enumValues ?? []
  const enumList = values.map((value) => `'${value.replace(/'/g, "''")}'`).join(', ')

  switch (type.kind) {
    case 'boolean':
      if (target === 'mysql' || target === 'mariadb') return 'TINYINT(1)'
      if (target === 'sqlite') return 'INTEGER'
      if (target === 'sqlserver') return 'BIT'
      if (target === 'oracle') return 'NUMBER(1)'
      return 'BOOLEAN'
    case 'tinyint':
      if (target === 'mysql' || target === 'mariadb') return `TINYINT${length ? `(${length})` : ''}${unsigned}`
      if (target === 'oracle') return 'NUMBER(3)'
      return target === 'sqlserver' ? 'SMALLINT' : 'SMALLINT'
    case 'smallint':
      if (target === 'mysql' || target === 'mariadb') return `SMALLINT${unsigned}`
      if (target === 'postgresql') return 'SMALLINT'
      if (target === 'sqlite') return 'INTEGER'
      if (target === 'sqlserver') return 'SMALLINT'
      return 'NUMBER(5)'
    case 'integer':
      if (target === 'mysql' || target === 'mariadb') return `INT${unsigned}`
      if (target === 'postgresql') return 'INTEGER'
      if (target === 'sqlite') return 'INTEGER'
      if (target === 'sqlserver') return 'INT'
      return 'NUMBER(10)'
    case 'bigint':
      if (target === 'mysql' || target === 'mariadb') return `BIGINT${unsigned}`
      if (target === 'postgresql') return 'BIGINT'
      if (target === 'sqlite') return 'INTEGER'
      if (target === 'sqlserver') return 'BIGINT'
      return 'NUMBER(19)'
    case 'decimal': {
      const p = precision
      const s = scale
      const suffix = p !== undefined ? `(${p}${s !== undefined ? `, ${s}` : ''})` : ''
      if (target === 'mysql' || target === 'mariadb') return `DECIMAL${suffix}${unsigned}`
      if (target === 'postgresql') return `NUMERIC${suffix}`
      if (target === 'sqlite') return `NUMERIC${suffix}`
      if (target === 'sqlserver') return `DECIMAL${suffix}`
      return `NUMBER${suffix}`
    }
    case 'float':
      if (target === 'mysql' || target === 'mariadb') return `FLOAT${unsigned}`
      if (target === 'postgresql') return 'REAL'
      if (target === 'sqlite') return 'REAL'
      if (target === 'sqlserver') return 'REAL'
      return 'BINARY_FLOAT'
    case 'double':
      if (target === 'mysql' || target === 'mariadb') return `DOUBLE${unsigned}`
      if (target === 'postgresql') return 'DOUBLE PRECISION'
      if (target === 'sqlite') return 'REAL'
      if (target === 'sqlserver') return 'FLOAT'
      return 'BINARY_DOUBLE'
    case 'char': {
      const n = length ?? 1
      if (target === 'sqlserver') return `NCHAR(${n})`
      if (target === 'sqlite') return 'TEXT'
      if (target === 'oracle') return `CHAR(${n})`
      if (target === 'postgresql') return `CHAR(${n})`
      return `CHAR(${n})`
    }
    case 'varchar': {
      const n = length
      if (target === 'sqlite') return 'TEXT'
      if (target === 'oracle') return n && n > 4000 ? 'CLOB' : `VARCHAR2(${n ?? 255})`
      if (target === 'sqlserver') return `NVARCHAR(${n ?? (type.variant === 'max' ? 'MAX' : 255)})`
      if (target === 'postgresql') return `VARCHAR(${n ?? 255})`
      return `VARCHAR(${n ?? 255})${unsigned}`
    }
    case 'text':
      if (target === 'mysql' || target === 'mariadb') return type.unsigned ? 'LONGTEXT' : 'LONGTEXT'
      if (target === 'postgresql') return 'TEXT'
      if (target === 'sqlite') return 'TEXT'
      if (target === 'sqlserver') return 'NVARCHAR(MAX)'
      return 'CLOB'
    case 'binary':
      if (target === 'mysql' || target === 'mariadb') return `VARBINARY(${length ?? 255})`
      if (target === 'postgresql') return 'BYTEA'
      if (target === 'sqlite') return 'BLOB'
      if (target === 'sqlserver') return `VARBINARY(${length ?? 'MAX'})`
      return `RAW(${length ?? 16})`
    case 'blob':
      if (target === 'mysql' || target === 'mariadb') return 'LONGBLOB'
      if (target === 'postgresql') return 'BYTEA'
      if (target === 'sqlite') return 'BLOB'
      if (target === 'sqlserver') return 'VARBINARY(MAX)'
      return 'BLOB'
    case 'date':
      return 'DATE'
    case 'time':
      if (target === 'mysql' || target === 'mariadb') return 'TIME'
      if (target === 'postgresql') return 'TIME'
      if (target === 'sqlite') return 'TEXT'
      if (target === 'sqlserver') return 'TIME'
      return 'VARCHAR2(8)'
    case 'datetime':
      if (target === 'mysql' || target === 'mariadb') return 'DATETIME'
      if (target === 'postgresql') return 'TIMESTAMP'
      if (target === 'sqlite') return 'TEXT'
      if (target === 'sqlserver') return 'DATETIME2'
      return 'TIMESTAMP'
    case 'timestamp':
      if (target === 'mysql' || target === 'mariadb') return 'TIMESTAMP'
      if (target === 'postgresql') return type.withTimeZone ? 'TIMESTAMPTZ' : 'TIMESTAMP'
      if (target === 'sqlite') return 'TEXT'
      if (target === 'sqlserver') return type.withTimeZone ? 'DATETIMEOFFSET' : 'DATETIME2'
      return type.withTimeZone ? 'TIMESTAMP WITH TIME ZONE' : 'TIMESTAMP'
    case 'json':
      if (target === 'mysql') return 'JSON'
      if (target === 'mariadb') return 'LONGTEXT'
      if (target === 'postgresql') return 'JSONB'
      if (target === 'sqlite') return 'TEXT'
      if (target === 'sqlserver') return 'NVARCHAR(MAX)'
      return 'CLOB'
    case 'uuid':
      if (target === 'mysql' || target === 'mariadb') return 'CHAR(36)'
      if (target === 'postgresql') return 'UUID'
      if (target === 'sqlite') return 'TEXT'
      if (target === 'sqlserver') return 'UNIQUEIDENTIFIER'
      return 'RAW(16)'
    case 'enum':
      if (target === 'mysql' || target === 'mariadb') return `ENUM(${enumList})`
      if (target === 'postgresql' && options.enumName) return options.enumName
      if (target === 'postgresql') return 'VARCHAR(255)'
      if (target === 'sqlite') return 'TEXT'
      if (target === 'sqlserver') return 'NVARCHAR(255)'
      return 'VARCHAR2(255)'
    case 'xml':
      if (target === 'postgresql') return 'XML'
      if (target === 'sqlserver') return 'XML'
      if (target === 'oracle') return 'XMLTYPE'
      if (target === 'sqlite') return 'TEXT'
      return 'LONGTEXT'
    case 'interval':
      if (target === 'postgresql') return 'INTERVAL'
      if (target === 'oracle') return 'INTERVAL DAY TO SECOND'
      if (target === 'sqlite') return 'TEXT'
      if (target === 'sqlserver') return 'VARCHAR(64)'
      return 'VARCHAR(64)'
    case 'unknown':
    default:
      return type.raw || 'TEXT'
  }
}

export function canonicalKindLabel(kind: CanonicalType['kind']): string {
  return kind.toUpperCase()
}

export function normalizeTypeDisplay(value: string): string {
  return value.toUpperCase().replace(/\s+/g, ' ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').replace(/\s*,\s*/g, ', ').trim()
}
