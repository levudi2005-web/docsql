import ELK from 'elkjs/lib/elk.bundled.js'
import type { ConceptNodeData } from './bridge'
import type { RoutePoint } from './routing'
import type { TableData } from '../types'

export type LayoutNode = {
  id: string
  position: { x: number; y: number }
  data: unknown
}

export type LayoutEdge = { id: string; source: string; target: string }

export type LayoutResult<T> = {
  nodes: T[]
  /** Bend points per edge id, straight from the routing engine. */
  routes: Record<string, RoutePoint[]>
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

type ElkPoint = { x?: number; y?: number }
type ElkSection = { startPoint?: ElkPoint; endPoint?: ElkPoint; bendPoints?: ElkPoint[] }
type ElkEdge = { id?: string; sections?: ElkSection[] }

function toPoint(point: ElkPoint | undefined): RoutePoint | null {
  if (!point || typeof point.x !== 'number' || typeof point.y !== 'number') return null
  return { x: Math.round(point.x), y: Math.round(point.y) }
}

/** Collect the bend points of every section so the edge can be redrawn exactly where ELK routed it. */
function edgeRoute(edge: ElkEdge): RoutePoint[] {
  const points: RoutePoint[] = []
  for (const section of edge.sections ?? []) {
    for (const bend of section.bendPoints ?? []) {
      const point = toPoint(bend)
      if (!point) continue
      const last = points[points.length - 1]
      if (last && last.x === point.x && last.y === point.y) continue
      points.push(point)
    }
  }
  return points
}

let elkInstance: InstanceType<typeof ELK> | null = null

export async function layoutWithElk<T extends LayoutNode>(
  nodes: T[],
  edges: LayoutEdge[],
  direction: 'RIGHT' | 'DOWN' = 'RIGHT',
): Promise<LayoutResult<T>> {
  if (nodes.length === 0) return { nodes, routes: {} }
  if (!elkInstance) elkInstance = new ELK()
  const nodeIds = new Set(nodes.map((node) => node.id))
  const routable = edges.filter((edge) => nodeIds.has(edge.source) && nodeIds.has(edge.target) && edge.source !== edge.target)
  try {
    const graph = {
      id: 'root',
      layoutOptions: {
        'elk.algorithm': 'layered',
        'elk.direction': direction,
        'elk.edgeRouting': 'ORTHOGONAL',
        // Roomier spacing: every relationship gets its own lane between cards.
        'elk.spacing.nodeNode': '76',
        'elk.spacing.edgeNode': '40',
        'elk.spacing.edgeEdge': '26',
        'elk.layered.spacing.nodeNodeBetweenLayers': '190',
        'elk.layered.spacing.edgeNodeBetweenLayers': '52',
        'elk.layered.spacing.edgeEdgeBetweenLayers': '34',
        'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
        'elk.layered.layering.strategy': 'NETWORK_SIMPLEX',
        'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
        'elk.layered.nodePlacement.bk.fixedAlignment': 'BALANCED',
        'elk.padding': '[top=44,left=44,bottom=44,right=44]',
      },
      children: nodes.map((node) => ({ id: node.id, ...nodeSize(node) })),
      edges: routable.map((edge) => ({ id: edge.id, sources: [edge.source], targets: [edge.target] })),
    }
    const layout = await elkInstance.layout(graph)
    const positions = new Map<string, { x: number; y: number }>()
    for (const child of layout.children ?? []) {
      if (typeof child.x === 'number' && typeof child.y === 'number') {
        positions.set(child.id, { x: Math.round(child.x), y: Math.round(child.y) })
      }
    }
    const routes: Record<string, RoutePoint[]> = {}
    for (const edge of (layout.edges ?? []) as ElkEdge[]) {
      if (!edge.id) continue
      const points = edgeRoute(edge)
      if (points.length > 0) routes[edge.id] = points
    }
    return {
      nodes: nodes.map((node) => {
        const position = positions.get(node.id)
        return position ? { ...node, position } : node
      }),
      routes,
    }
  } catch {
    return { nodes, routes: {} }
  }
}
