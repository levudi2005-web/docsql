/**
 * Connection points for the diagram.
 *
 * Every column row of a table node carries two handles: a `target` handle on the
 * left edge (the foreign-key side) and a `source` handle on the right edge (the
 * referenced primary-key side). Encoding the column name in the handle id keeps
 * relationships anchored to their own row, so several links between two tables
 * never collapse onto the same point.
 */

export type HandleSide = 'source' | 'target'

export type HandleColumn = { name: string; key?: 'PK' | 'FK' }

export type HandleNode = { id: string; data: { columns?: HandleColumn[] } }

/** Concept cards (MCD / DFD) expose a fixed number of ports spread along their left and right edges. */
export const CONCEPT_PORT_COUNT = 5

export function conceptPortId(side: HandleSide, index: number): string {
  return columnHandleId(side, String(index % CONCEPT_PORT_COUNT))
}

export function conceptPortTop(index: number): string {
  const ratio = ((index % CONCEPT_PORT_COUNT) + 1) / (CONCEPT_PORT_COUNT + 1)
  return `${Math.round(ratio * 100)}%`
}

/** Fan links out over the available ports so several flows never leave from the same point. */
export function distributeConceptPorts<T extends { source: string; target: string }>(edges: T[]): T[] {
  const sources = new Map<string, number>()
  const targets = new Map<string, number>()
  return edges.map((edge) => {
    const sourceIndex = sources.get(edge.source) ?? 0
    sources.set(edge.source, sourceIndex + 1)
    const targetIndex = targets.get(edge.target) ?? 0
    targets.set(edge.target, targetIndex + 1)
    return {
      ...edge,
      sourceHandle: conceptPortId('source', sourceIndex),
      targetHandle: conceptPortId('target', targetIndex),
    }
  })
}

export function columnHandleId(side: HandleSide, columnName: string): string {
  return `${side}:${columnName}`
}

export function parseHandleId(handleId: string | null | undefined): { side: HandleSide; column: string } | null {
  if (!handleId) return null
  const separator = handleId.indexOf(':')
  if (separator < 0) return null
  const side = handleId.slice(0, separator)
  if (side !== 'source' && side !== 'target') return null
  return { side, column: handleId.slice(separator + 1) }
}

/** Pick a handle that really exists on the table, so edges always find a row to anchor to. */
export function resolveColumnHandleId<T extends HandleNode>(
  nodes: T[],
  tableId: string,
  side: HandleSide,
  preferredColumn?: string,
): string | undefined {
  const node = nodes.find((item) => item.id === tableId)
  const columns = node?.data.columns ?? []
  if (columns.length === 0) return undefined
  const wanted = preferredColumn?.trim().toLowerCase()
  const exact = wanted ? columns.find((column) => column.name.toLowerCase() === wanted) : undefined
  const keyed = columns.find((column) => column.key === (side === 'source' ? 'PK' : 'FK'))
  return columnHandleId(side, (exact ?? keyed ?? columns[0]).name)
}
