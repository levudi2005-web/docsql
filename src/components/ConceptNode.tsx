import { Handle, Position, type NodeProps } from '@xyflow/react'
import { Boxes, Database, FileInput, FileOutput, Workflow } from 'lucide-react'
import { CONCEPT_PORT_COUNT, conceptPortId, conceptPortTop } from '../model/handles'
import type { ConceptNodeType } from '../model/bridge'

const ports = Array.from({ length: CONCEPT_PORT_COUNT }, (_, index) => index)

export function ConceptNode({ data, selected }: NodeProps<ConceptNodeType>) {
  const Icon = data.kind === 'entity'
    ? Boxes
    : data.kind === 'process'
      ? Workflow
      : data.kind === 'dataStore'
        ? Database
        : data.kind === 'external'
          ? FileInput
          : FileOutput
  return (
    <div className={`concept-node concept-${data.kind} ${selected ? 'table-node-selected' : ''}`}>
      {ports.map((index) => (
        <Handle
          key={`target_port_${index}`}
          type="target"
          position={Position.Left}
          id={conceptPortId('target', index)}
          style={{ top: conceptPortTop(index) }}
          className="table-handle"
          isConnectable={false}
        />
      ))}
      <div className="concept-node-head">
        <span className="concept-node-icon"><Icon size={14} /></span>
        <strong>{data.name}</strong>
        {data.badge && <span className="concept-badge">{data.badge}</span>}
      </div>
      {data.description && <p className="concept-description">{data.description}</p>}
      {data.attributes.length > 0 && (
        <div className="concept-attributes">
          {data.attributes.map((attribute) => (
            <div className="concept-attribute" key={attribute.name}>
              <span className={`column-key ${attribute.key ? 'column-key-visible' : ''}`}>{attribute.key ?? ''}</span>
              <span className="node-column-name">{attribute.name}</span>
              {attribute.type && <span className="node-column-type">{attribute.type}</span>}
            </div>
          ))}
        </div>
      )}
      {ports.map((index) => (
        <Handle
          key={`source_port_${index}`}
          type="source"
          position={Position.Right}
          id={conceptPortId('source', index)}
          style={{ top: conceptPortTop(index) }}
          className="table-handle"
          isConnectable={false}
        />
      ))}
    </div>
  )
}
