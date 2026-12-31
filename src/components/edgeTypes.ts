import type { EdgeTypes } from '@xyflow/react'
import { RelationEdge } from './RelationEdge'

/** Custom edge renderers shared by the designer canvas and the mini diagram preview. */
export const diagramEdgeTypes: EdgeTypes = { relation: RelationEdge }
