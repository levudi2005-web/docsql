import { useContext, useMemo } from 'react'
import { BaseEdge, EdgeLabelRenderer, getSmoothStepPath, useEdges, useNodes, useReactFlow, type EdgeProps, type Node } from '@xyflow/react'
import { X } from 'lucide-react'
import { EdgeActionsContext } from './edgeActions'
import { useI18n } from '../i18n'
import {
  anchorRoute,
  crossingHopsCached,
  pointAlongPath,
  roundedPath,
  routeOrthogonal,
  type Box,
  type Polyline,
  type PortSide,
  type RoutePoint,
} from '../model/routing'
import type { RelationEdge as RelationEdgeType } from '../types'

type RoutedGeometry = { path: string; labelX: number; labelY: number }
type Anchor = { point: RoutePoint; side: PortSide }
type EdgeGeometry = {
  id: string
  source: string
  target: string
  sourceHandle?: string | null
  targetHandle?: string | null
  data?: { route?: RoutePoint[] }
}

/** Just enough of the React Flow internals to read the exact handle positions. */
type HandleBound = { id?: string | null; x: number; y: number; width: number; height: number; position?: string }
type InternalShape = {
  internals?: {
    positionAbsolute?: { x: number; y: number }
    handleBounds?: { source?: HandleBound[] | null; target?: HandleBound[] | null } | null
  }
}
type StoreShape = { getInternalNode?: (nodeId: string) => unknown }

/** React Flow stores the side of the handle as a Position; the router only needs the direction. */
function portSide(position: string | undefined): PortSide {
  if (position === 'left') return 'left'
  if (position === 'top') return 'top'
  if (position === 'bottom') return 'bottom'
  return 'right'
}

function nodeBox(node: Node): Box {
  return {
    x: node.position.x,
    y: node.position.y,
    width: node.measured?.width ?? node.width ?? 288,
    height: node.measured?.height ?? node.height ?? 120,
  }
}

/** Exact centre of any handle on any card — the same point React Flow hands to the edge. */
function handleAnchor(store: StoreShape, nodeId: string, handleId: string | null | undefined, side: 'source' | 'target'): Anchor | null {
  const node = store.getInternalNode?.(nodeId) as InternalShape | undefined
  const bounds = side === 'source' ? node?.internals?.handleBounds?.source : node?.internals?.handleBounds?.target
  const list = bounds ?? []
  const handle = (handleId ? list.find((item) => item.id === handleId) : undefined) ?? list[0]
  const origin = node?.internals?.positionAbsolute
  if (!handle || !origin) return null
  return {
    point: {
      x: Math.round(origin.x + handle.x + handle.width / 2),
      y: Math.round(origin.y + handle.y + handle.height / 2),
    },
    side: portSide(handle.position),
  }
}

/**
 * The polyline a wire follows: engine route first, live router second.
 * Returns null when neither applies, so the caller can fall back to a plain step path.
 */
function polylineFor(
  edge: EdgeGeometry,
  store: StoreShape,
  boxes: Box[],
  own?: { source: Anchor; target: Anchor },
): RoutePoint[] | null {
  const source = own?.source ?? handleAnchor(store, edge.source, edge.sourceHandle, 'source')
  const target = own?.target ?? handleAnchor(store, edge.target, edge.targetHandle, 'target')
  if (!source || !target) return null
  const route = edge.data?.route
  if (route && route.length > 0) return anchorRoute(route, source.point, target.point)
  if (boxes.length > 1) {
    const points = routeOrthogonal(source.point, target.point, boxes, source.side, target.side)
    if (points) return points
  }
  return null
}

export function RelationEdge({
  id,
  source,
  target,
  sourceHandleId,
  targetHandleId,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  label,
  selected,
  markerEnd,
  style,
  data,
}: EdgeProps<RelationEdgeType>) {
  const { t } = useI18n()
  const actions = useContext(EdgeActionsContext)
  const nodes = useNodes()
  const edges = useEdges()
  const flow = useReactFlow()
  const geometry = useMemo<RoutedGeometry>(() => {
    const store = flow as unknown as StoreShape
    const boxes = nodes.map(nodeBox)
    const sourceAnchor: Anchor = { point: { x: Math.round(sourceX), y: Math.round(sourceY) }, side: portSide(sourcePosition) }
    const targetAnchor: Anchor = { point: { x: Math.round(targetX), y: Math.round(targetY) }, side: portSide(targetPosition) }
    const own = polylineFor(
      { id, source, target, sourceHandle: sourceHandleId, targetHandle: targetHandleId, data },
      store,
      boxes,
      { source: sourceAnchor, target: targetAnchor },
    )
    if (own) {
      // Collect every wire so crossings can be marked, then bridge the ones that belong to this one.
      const polylines: Polyline[] = [{ id, points: own }]
      for (const edge of edges as EdgeGeometry[]) {
        if (edge.id === id) continue
        const points = polylineFor(edge, store, boxes)
        if (points) polylines.push({ id: edge.id, points })
      }
      const hops = crossingHopsCached(polylines)[id] ?? []
      const middle = pointAlongPath(own)
      return { path: roundedPath(own, 16, hops), labelX: middle.x, labelY: middle.y }
    }
    // Last resort: a clean step path through the middle.
    const [path, labelX, labelY] = getSmoothStepPath({
      sourceX: sourceAnchor.point.x,
      sourceY: sourceAnchor.point.y,
      sourcePosition,
      targetX: targetAnchor.point.x,
      targetY: targetAnchor.point.y,
      targetPosition,
      borderRadius: 18,
      offset: 26,
    })
    return { path, labelX, labelY }
  }, [data, edges, flow, id, nodes, source, sourceHandleId, sourcePosition, sourceX, sourceY, target, targetHandleId, targetPosition, targetX, targetY])
  const { path, labelX, labelY } = geometry
  const cardinality = typeof label === 'string' ? label : ''
  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} style={style} interactionWidth={24} />
      {cardinality && (
        <EdgeLabelRenderer>
          <div
            className={`edge-badge ${selected ? 'edge-badge-selected' : ''}`}
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
          >
            <span className="edge-badge-text">{cardinality}</span>
            {actions.onDelete && (
              <button
                type="button"
                className="edge-badge-delete nodrag nopan"
                title={t('dz.removeRelationship')}
                aria-label={t('dz.removeRelationship')}
                onClick={(event) => {
                  event.stopPropagation()
                  actions.onDelete?.(id)
                }}
              >
                <X size={11} />
              </button>
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  )
}
