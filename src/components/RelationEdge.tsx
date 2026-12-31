import { useContext } from 'react'
import { BaseEdge, EdgeLabelRenderer, getSmoothStepPath, type EdgeProps } from '@xyflow/react'
import { X } from 'lucide-react'
import { EdgeActionsContext } from './edgeActions'
import { useI18n } from '../i18n'
import type { RelationEdge as RelationEdgeType } from '../types'

export function RelationEdge({
  id,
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
}: EdgeProps<RelationEdgeType>) {
  const { t } = useI18n()
  const actions = useContext(EdgeActionsContext)
  const [path, labelX, labelY] = getSmoothStepPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    borderRadius: 18,
    offset: 26,
  })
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
