import ELK from 'elkjs/lib/elk.bundled.js'
import type { ConceptNodeData } from './bridge'
import type { TableData } from '../types'

export type LayoutNode = {
  id: string
  position: { x: number; y: number }
  data: unknown
}

function nodeSize(node: LayoutNode): { width: number; height: number } {
  const data = node.data as Partial<TableData & ConceptNodeData> | undefined
  const rows = Array.isArray(data?.columns)
    ? data.columns.length
    : Array.isArray(data?.attributes)
      ? data.attributes.length
      : 0
  const isConcept = Array.isArray(data?.attributes) && !Array.isArray(data?.columns)
  const width = isConcept ? 276 : 288
  // Matches the rendered card: 44px header + 6px paddings + one 28px row per column (plus 2px gaps).
  const height = 58 + Math.max(rows, 1) * 30 + (data?.description ? 22 : 0)
  return { width, height }
}

let elkInstance: InstanceType<typeof ELK> | null = null

export async function layoutWithElk<T extends LayoutNode>(
  nodes: T[],
  edges: Array<{ id: string; source: string; target: string }>,
  direction: 'RIGHT' | 'DOWN' = 'RIGHT',
): Promise<T[]> {
  if (nodes.length === 0) return nodes
  if (!elkInstance) elkInstance = new ELK()
  const nodeIds = new Set(nodes.map((node) => node.id))
  try {
    const graph = {
      id: 'root',
      layoutOptions: {
        'elk.algorithm': 'layered',
        'elk.direction': direction,
        'elk.edgeRouting': 'ORTHOGONAL',
        'elk.spacing.nodeNode': '64',
        'elk.spacing.edgeNode': '32',
        'elk.spacing.edgeEdge': '22',
        'elk.layered.spacing.nodeNodeBetweenLayers': '150',
        'elk.layered.spacing.edgeNodeBetweenLayers': '44',
        'elk.layered.spacing.edgeEdgeBetweenLayers': '26',
        'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
        'elk.layered.layering.strategy': 'NETWORK_SIMPLEX',
        'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
        'elk.layered.nodePlacement.bk.fixedAlignment': 'BALANCED',
        'elk.padding': '[top=44,left=44,bottom=44,right=44]',
      },
      children: nodes.map((node) => ({ id: node.id, ...nodeSize(node) })),
      edges: edges
        .filter((edge) => nodeIds.has(edge.source) && nodeIds.has(edge.target) && edge.source !== edge.target)
        .map((edge) => ({ id: edge.id, sources: [edge.source], targets: [edge.target] })),
    }
    const layout = await elkInstance.layout(graph)
    const positions = new Map<string, { x: number; y: number }>()
    for (const child of layout.children ?? []) {
      if (typeof child.x === 'number' && typeof child.y === 'number') {
        positions.set(child.id, { x: Math.round(child.x), y: Math.round(child.y) })
      }
    }
    return nodes.map((node) => {
      const position = positions.get(node.id)
      return position ? { ...node, position } : node
    })
  } catch {
    return nodes
  }
}
