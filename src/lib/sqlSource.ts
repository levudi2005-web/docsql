/**
 * Shared rules for every place that takes SQL in: the editor source block in the
 * SQL Playground and the multi-way import dialog in the Database Designer. Both
 * enforce the same size ceiling and the same accepted extensions, so a file that
 * loads in one place loads in the other.
 */

export const MAX_FILE_BYTES = 1_000_000
export const ACCEPTED_EXTENSION = /\.(sql|ddl|txt|pgsql|mysql|tsql)$/i
export const ACCEPT_ATTRIBUTE = '.sql,.ddl,.txt,.pgsql,.mysql,.tsql,text/plain'

export function countLines(text: string): number {
  return text.split(/\r\n|\r|\n/).length
}

/** Text files are readable when the browser labels them text or the name ends in a SQL extension. */
export function isReadableSqlFile(file: File): boolean {
  return file.type.startsWith('text/') || file.type === 'application/sql' || ACCEPTED_EXTENSION.test(file.name)
}
