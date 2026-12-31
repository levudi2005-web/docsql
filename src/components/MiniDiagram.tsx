import { useMemo } from 'react'
import {
  Background,
  BackgroundVariant,
  MarkerType,
  ReactFlow,
  ReactFlowProvider,
  type Node,
  type NodeTypes,
} from '@xyflow/react'
import { ConceptNode } from './ConceptNode'
import { diagramEdgeTypes } from './edgeTypes'
import { TableNode } from './TableNode'
import { buildViewDiagram, type ModelView } from '../model/bridge'
import type { UnifiedDatabaseModel } from '../model/types'

const miniNodeTypes: NodeTypes = { table: TableNode, concept: ConceptNode }
const miniEdgeOptions = { type: 'relation', markerEnd: { type: MarkerType.ArrowClosed } }

type MiniDiagramProps = {
  model: UnifiedDatabaseModel
  view: ModelView
}

function MiniFlow({ model, view }: MiniDiagramProps) {
  const diagram = useMemo(() => buildViewDiagram(model, view), [model, view])
  return (
    <div className={`mini-diagram mini-diagram-${view}`}>
      <ReactFlow
        nodes={diagram.nodes as Node[]}
        edges={diagram.edges}
        nodeTypes={miniNodeTypes}
        edgeTypes={diagramEdgeTypes}
        fitView
        fitViewOptions={{ padding: 0.18 }}
        minZoom={0.15}
        maxZoom={1.2}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        panOnDrag
        zoomOnScroll={false}
        zoomOnDoubleClick={false}
        preventScrolling={false}
        defaultEdgeOptions={miniEdgeOptions}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={18} size={1} />
      </ReactFlow>
    </div>
  )
}

export function MiniDiagram({ model, view }: MiniDiagramProps) {
  return (
    <ReactFlowProvider>
      <MiniFlow model={model} view={view} />
    </ReactFlowProvider>
  )
}
