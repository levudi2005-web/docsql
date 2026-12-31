import { Handle, Position, type NodeProps } from '@xyflow/react'
import { KeyRound } from 'lucide-react'
import { columnHandleId } from '../model/handles'
import type { TableNodeType } from '../types'

export function TableNode({ data, selected, isConnectable }: NodeProps<TableNodeType>) {
  return (
    <div className={`table-node ${selected ? 'table-node-selected' : ''}`}>
      <div className="table-node-head">
        <div className="table-icon"><KeyRound size={14} /></div>
        <strong>{data.name}</strong>
        <span className="table-count">{data.columns.length}</span>
      </div>
      <div className="node-columns">
        {data.columns.map((column) => (
          <div className="node-column" key={column.name}>
            <Handle
              type="target"
              position={Position.Left}
              id={columnHandleId('target', column.name)}
              className={`table-handle table-handle-row ${column.key === 'FK' ? 'table-handle-key' : ''}`}
              isConnectable={isConnectable}
            />
            <span className={`column-key ${column.key ? 'column-key-visible' : ''}`}>
              {column.key ?? ''}
            </span>
            <span className="node-column-name">{column.name}</span>
            <span className="node-column-type">{column.type}</span>
            <Handle
              type="source"
              position={Position.Right}
              id={columnHandleId('source', column.name)}
              className={`table-handle table-handle-row ${column.key === 'PK' ? 'table-handle-key' : ''}`}
              isConnectable={isConnectable}
            />
          </div>
        ))}
      </div>
    </div>
  )
}
