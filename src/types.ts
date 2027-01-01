import type { Edge, Node } from '@xyflow/react'
import type { RoutePoint } from './model/routing'

export type Column = {
  name: string
  type: string
  key?: 'PK' | 'FK'
  unique?: boolean
  nullable?: boolean
}

export type TableData = {
  name: string
  description: string
  columns: Column[]
  selected?: boolean
}

export type TableNodeType = Node<TableData, 'table'>
/** `route` holds the bend points the layout engine picked, so the line can follow its own lane. */
export type RelationEdgeData = { label?: string; route?: RoutePoint[] }
export type RelationEdge = Edge<RelationEdgeData>

export type AssistantDatabaseContext = {
  projectName: string
  dialect: string
  tables: Array<{
    id: string
    name: string
    columns: Column[]
  }>
  relationships: Array<{
    id: string
    sourceTable: string
    targetTable: string
    cardinality: string
  }>
  sqlSchema: string
}

export const initialNodes: TableNodeType[] = [
  {
    id: 'users',
    type: 'table',
    position: { x: 90, y: 70 },
    data: {
      name: 'users',
      description: 'Registered customer accounts and profile details.',
      columns: [
        { name: 'id', type: 'INT', key: 'PK' },
        { name: 'email', type: 'VARCHAR(255)', unique: true },
        { name: 'full_name', type: 'VARCHAR(120)' },
        { name: 'created_at', type: 'TIMESTAMP' },
      ],
    },
  },
  {
    id: 'products',
    type: 'table',
    position: { x: 455, y: 45 },
    data: {
      name: 'products',
      description: 'Products available in the online store.',
      columns: [
        { name: 'id', type: 'INT', key: 'PK' },
        { name: 'name', type: 'VARCHAR(180)' },
        { name: 'sku', type: 'VARCHAR(64)', unique: true },
        { name: 'price', type: 'DECIMAL(10,2)' },
        { name: 'stock', type: 'INT' },
      ],
    },
  },
  {
    id: 'orders',
    type: 'table',
    position: { x: 90, y: 360 },
    data: {
      name: 'orders',
      description: 'Customer orders and their current status.',
      columns: [
        { name: 'id', type: 'INT', key: 'PK' },
        { name: 'user_id', type: 'INT', key: 'FK' },
        { name: 'status', type: 'VARCHAR(24)' },
        { name: 'total', type: 'DECIMAL(10,2)' },
        { name: 'created_at', type: 'TIMESTAMP' },
      ],
    },
  },
  {
    id: 'order_items',
    type: 'table',
    position: { x: 455, y: 345 },
    data: {
      name: 'order_items',
      description: 'Line items that make up an order.',
      columns: [
        { name: 'id', type: 'INT', key: 'PK' },
        { name: 'order_id', type: 'INT', key: 'FK' },
        { name: 'product_id', type: 'INT', key: 'FK' },
        { name: 'quantity', type: 'INT' },
        { name: 'unit_price', type: 'DECIMAL(10,2)' },
      ],
    },
  },
  {
    id: 'payments',
    type: 'table',
    position: { x: 820, y: 355 },
    data: {
      name: 'payments',
      description: 'Payment attempts associated with an order.',
      columns: [
        { name: 'id', type: 'INT', key: 'PK' },
        { name: 'order_id', type: 'INT', key: 'FK' },
        { name: 'amount', type: 'DECIMAL(10,2)' },
        { name: 'method', type: 'VARCHAR(32)' },
        { name: 'paid_at', type: 'TIMESTAMP', nullable: true },
      ],
    },
  },
]

export const initialEdges: RelationEdge[] = [
  { id: 'users-orders', source: 'users', target: 'orders', label: '1:N', type: 'relation', animated: false },
  { id: 'orders-items', source: 'orders', target: 'order_items', label: '1:N', type: 'relation' },
  { id: 'products-items', source: 'products', target: 'order_items', label: '1:N', type: 'relation' },
  { id: 'orders-payments', source: 'orders', target: 'payments', label: '1:1', type: 'relation' },
]
