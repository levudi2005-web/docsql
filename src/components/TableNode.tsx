import { Handle, Position, type NodeProps } from '@xyflow/react'
import { KeyRound } from 'lucide-react'
import type { TableNodeType } from '../types'

export function TableNode({ data, selected }: NodeProps<TableNodeType>) {
  return (
    <div className={`table-node ${selected ? 'table-node-selected' : ''}`}>
      <Handle type="target" position={Position.Left} className="table-handle" />
      <div className="table-node-head">
        <div className="table-icon"><KeyRound size={14} /></div>
        <strong>{data.name}</strong>
        <span className="table-count">{data.columns.length}</span>
      </div>
      <div className="node-columns">
        {data.columns.map((column) => (
          <div className="node-column" key={column.name}>
            <span className={`column-key ${column.key ? 'column-key-visible' : ''}`}>
              {column.key ?? ''}
            </span>
            <span className="node-column-name">{column.name}</span>
            <span className="node-column-type">{column.type}</span>
          </div>
        ))}
      </div>
      <Handle type="source" position={Position.Right} className="table-handle" />
    </div>
  )
}
