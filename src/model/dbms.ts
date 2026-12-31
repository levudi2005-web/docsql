export type DbmsId = 'mysql' | 'mariadb' | 'postgresql' | 'sqlite' | 'sqlserver' | 'oracle'

export type DbmsInfo = {
  id: DbmsId
  label: string
  short: string
  color: string
  defaultPort?: number
  quote: '`' | '"' | '['
  supports: {
    identity: boolean
    enum: boolean
    nativeJson: boolean
    partialIndex: boolean
    fulltextIndex: boolean
    storedGenerated: boolean
    virtualGenerated: boolean
    unsigned: boolean
    onUpdateTimestamp: boolean
    checks: boolean
    schemas: boolean
  }
  notes: { vi: string; en: string }
}

export const DBMS_ORDER: DbmsId[] = ['mysql', 'mariadb', 'postgresql', 'sqlite', 'sqlserver', 'oracle']

export const DBMS_INFO: Record<DbmsId, DbmsInfo> = {
  mysql: {
    id: 'mysql',
    label: 'MySQL',
    short: 'MY',
    color: '#2f7fb8',
    defaultPort: 3306,
    quote: '`',
    supports: {
      identity: true,
      enum: true,
      nativeJson: true,
      partialIndex: false,
      fulltextIndex: true,
      storedGenerated: true,
      virtualGenerated: true,
      unsigned: true,
      onUpdateTimestamp: true,
      checks: true,
      schemas: false,
    },
    notes: {
      vi: 'Hỗ trợ ENUM, JSON, AUTO_INCREMENT, UNSIGNED và FULLTEXT.',
      en: 'Supports ENUM, JSON, AUTO_INCREMENT, UNSIGNED and FULLTEXT.',
    },
  },
  mariadb: {
    id: 'mariadb',
    label: 'MariaDB',
    short: 'MA',
    color: '#8b5cf6',
    defaultPort: 3306,
    quote: '`',
    supports: {
      identity: true,
      enum: true,
      nativeJson: false,
      partialIndex: false,
      fulltextIndex: true,
      storedGenerated: true,
      virtualGenerated: true,
      unsigned: true,
      onUpdateTimestamp: true,
      checks: true,
      schemas: false,
    },
    notes: {
      vi: 'Tương thích MySQL; JSON là alias của LONGTEXT, hỗ trợ ENUM và FULLTEXT.',
      en: 'MySQL-compatible; JSON is an alias of LONGTEXT, supports ENUM and FULLTEXT.',
    },
  },
  postgresql: {
    id: 'postgresql',
    label: 'PostgreSQL',
    short: 'PG',
    color: '#3b6fb6',
    defaultPort: 5432,
    quote: '"',
    supports: {
      identity: true,
      enum: true,
      nativeJson: true,
      partialIndex: true,
      fulltextIndex: true,
      storedGenerated: true,
      virtualGenerated: false,
      unsigned: false,
      onUpdateTimestamp: false,
      checks: true,
      schemas: true,
    },
    notes: {
      vi: 'Hỗ trợ JSONB, UUID, custom ENUM, partial index, identity và generated column STORED.',
      en: 'Supports JSONB, UUID, custom ENUM, partial indexes, identity and STORED generated columns.',
    },
  },
  sqlite: {
    id: 'sqlite',
    label: 'SQLite',
    short: 'SQ',
    color: '#3f8f8a',
    defaultPort: undefined,
    quote: '"',
    supports: {
      identity: true,
      enum: false,
      nativeJson: false,
      partialIndex: true,
      fulltextIndex: false,
      storedGenerated: true,
      virtualGenerated: true,
      unsigned: false,
      onUpdateTimestamp: false,
      checks: true,
      schemas: false,
    },
    notes: {
      vi: 'Lưu trữ động, AUTOINCREMENT chỉ cho INTEGER PRIMARY KEY, JSON dùng TEXT + JSON1.',
      en: 'Dynamic storage, AUTOINCREMENT only on INTEGER PRIMARY KEY, JSON via TEXT + JSON1.',
    },
  },
  sqlserver: {
    id: 'sqlserver',
    label: 'SQL Server',
    short: 'MS',
    color: '#c0392b',
    defaultPort: 1433,
    quote: '[',
    supports: {
      identity: true,
      enum: false,
      nativeJson: false,
      partialIndex: true,
      fulltextIndex: true,
      storedGenerated: true,
      virtualGenerated: false,
      unsigned: false,
      onUpdateTimestamp: false,
      checks: true,
      schemas: true,
    },
    notes: {
      vi: 'Hỗ trợ IDENTITY, NVARCHAR Unicode, computed column và filtered index.',
      en: 'Supports IDENTITY, Unicode NVARCHAR, computed columns and filtered indexes.',
    },
  },
  oracle: {
    id: 'oracle',
    label: 'Oracle',
    short: 'OR',
    color: '#c7462f',
    defaultPort: 1521,
    quote: '"',
    supports: {
      identity: true,
      enum: false,
      nativeJson: false,
      partialIndex: true,
      fulltextIndex: true,
      storedGenerated: false,
      virtualGenerated: true,
      unsigned: false,
      onUpdateTimestamp: false,
      checks: true,
      schemas: true,
    },
    notes: {
      vi: 'Kiến trúc adapter mở rộng; hỗ trợ NUMBER, VARCHAR2, identity, virtual column và function-based index.',
      en: 'Extensible adapter architecture; supports NUMBER, VARCHAR2, identity, virtual columns and function-based indexes.',
    },
  },
}

export function getDbmsLabel(id: DbmsId): string {
  return DBMS_INFO[id].label
}
