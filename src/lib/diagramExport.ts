import type { DiagramSvg } from './export'

/**
 * Dựng sơ đồ CSDL thành SVG độc lập để xuất ảnh/PDF.
 *
 * Vì SVG được vẽ lại từ dữ liệu — không chụp khung nhìn — ảnh luôn chứa **toàn
 * bộ** sơ đồ kể cả khi nó lớn hơn màn hình. Cùng một hàm dùng cho cả ảnh PNG,
 * PDF và HTML.
 */

export type DiagramNodeInput = {
  id: string
  position: { x: number; y: number }
  width?: number
  height?: number
  measured?: { width?: number; height?: number }
  data: {
    name?: string
    description?: string
    columns?: Array<{ name: string; type?: string; key?: string; unique?: boolean }>
    attributes?: Array<{ name: string; type?: string; key?: string }>
    kind?: string
    badge?: string
  }
}

export type DiagramEdgeInput = {
  id: string
  source: string
  target: string
  label?: string
  data?: { route?: Array<{ x: number; y: number }> }
}

const NODE_WIDTH = 244
const HEADER_HEIGHT = 32
const ROW_HEIGHT = 23
const PADDING = 40

const MONO = "'JetBrains Mono', 'Cascadia Mono', Consolas, monospace"
const SANS = "'Inter', 'Be Vietnam Pro', 'Segoe UI', system-ui, sans-serif"

const palette = {
  light: {
    canvas: '#fcfdfe',
    surface: '#ffffff',
    headFill: '#f8fafc',
    border: '#cdd4dd',
    ink: '#10151c',
    inkMuted: '#5f6b7a',
    edge: '#9aa7b6',
    edgeLabel: '#4a5563',
    labelFill: '#ffffff',
  },
  dark: {
    canvas: '#141a20',
    surface: '#161c23',
    headFill: '#1b2129',
    border: '#36424f',
    ink: '#edf1f6',
    inkMuted: '#8794a4',
    edge: '#4a596b',
    edgeLabel: '#a3aebd',
    labelFill: '#161c23',
  },
} as const

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

type Box = { x: number; y: number; width: number; height: number }

function boxOf(node: DiagramNodeInput): Box {
  const rows = node.data.columns?.length ?? node.data.attributes?.length ?? 0
  const width = node.measured?.width ?? node.width ?? NODE_WIDTH
  const height = node.measured?.height ?? node.height ?? HEADER_HEIGHT + rows * ROW_HEIGHT + 6
  return { x: node.position.x, y: node.position.y, width, height }
}

/** Đầu mút mặc định của đường quan hệ: cạnh phải bảng nguồn → cạnh trái bảng đích. */
function edgeAnchor(from: Box, to: Box): Array<{ x: number; y: number }> {
  const forward = to.x + to.width / 2 >= from.x + from.width / 2
  return [
    { x: forward ? from.x + from.width : from.x, y: from.y + from.height / 2 },
    { x: forward ? to.x : to.x + to.width, y: to.y + to.height / 2 },
  ]
}

function pathOf(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) return ''
  const [first, ...rest] = points
  let path = `M ${first.x.toFixed(1)} ${first.y.toFixed(1)}`
  for (const point of rest) path += ` L ${point.x.toFixed(1)} ${point.y.toFixed(1)}`
  return path
}

function midpoint(points: Array<{ x: number; y: number }>): { x: number; y: number } {
  if (points.length === 0) return { x: 0, y: 0 }
  if (points.length === 1) return points[0]
  const middle = Math.floor(points.length / 2)
  const a = points[middle - 1]
  const b = points[middle]
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}

export function buildDiagramSvg(
  nodes: DiagramNodeInput[],
  edges: DiagramEdgeInput[],
  dark = false,
): DiagramSvg | null {
  if (nodes.length === 0) return null
  const colors = dark ? palette.dark : palette.light
  const boxes = new Map(nodes.map((node) => [node.id, boxOf(node)]))

  // Đường quan hệ: dùng tuyến đã tính (route) nếu có, nếu không nối giữa hai bảng.
  const lines: Array<{ id: string; label: string; points: Array<{ x: number; y: number }> }> = []
  for (const edge of edges) {
    const from = boxes.get(edge.source)
    const to = boxes.get(edge.target)
    if (!from || !to) continue
    const route = edge.data?.route
    const points = route && route.length > 1 ? route : edgeAnchor(from, to)
    lines.push({ id: edge.id, label: edge.label ?? '', points })
  }

  // Khung bao gồm cả điểm tuyến để đường vòng không bị cắt.
  const xs: number[] = []
  const ys: number[] = []
  for (const box of boxes.values()) {
    xs.push(box.x, box.x + box.width)
    ys.push(box.y, box.y + box.height)
  }
  for (const line of lines) {
    for (const point of line.points) {
      xs.push(point.x)
      ys.push(point.y)
    }
  }
  const minX = Math.min(...xs) - PADDING
  const minY = Math.min(...ys) - PADDING
  const width = Math.max(...xs) - minX + PADDING
  const height = Math.max(...ys) - minY + PADDING

  const parts: string[] = []
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(width)}" height="${Math.round(height)}" ` +
      `viewBox="${minX.toFixed(1)} ${minY.toFixed(1)} ${width.toFixed(1)} ${height.toFixed(1)}" ` +
      `font-family="${escapeXml(SANS)}">`,
  )
  parts.push(
    `<defs><marker id="usad-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">` +
      `<path d="M 0 1 L 10 5 L 0 9 z" fill="${colors.edge}"/></marker></defs>`,
  )
  parts.push(
    `<rect x="${minX.toFixed(1)}" y="${minY.toFixed(1)}" width="${width.toFixed(1)}" height="${height.toFixed(1)}" fill="${colors.canvas}"/>`,
  )

  for (const line of lines) {
    parts.push(
      `<path d="${pathOf(line.points)}" fill="none" stroke="${colors.edge}" stroke-width="1.5" ` +
        `stroke-linejoin="round" stroke-linecap="round" marker-end="url(#usad-arrow)"/>`,
    )
  }

  for (const node of nodes) {
    const box = boxOf(node)
    const rows = node.data.columns ?? node.data.attributes ?? []
    const title = node.data.name ?? node.id
    const left = box.x.toFixed(1)
    const right = (box.x + box.width).toFixed(1)
    const top = box.y.toFixed(1)
    const headBottom = (box.y + HEADER_HEIGHT).toFixed(1)
    parts.push(`<g>`)
    parts.push(
      `<rect x="${left}" y="${top}" width="${box.width.toFixed(1)}" height="${box.height.toFixed(1)}" ` +
        `rx="4" fill="${colors.surface}" stroke="${colors.border}" stroke-width="1"/>`,
    )
    // Dải tiêu đề: chỉ tô phần trên để bo góc trên vẫn giữ.
    parts.push(
      `<path d="M ${left} ${headBottom} L ${left} ${(box.y + 4).toFixed(1)} a 4 4 0 0 1 4 -4 ` +
        `L ${(box.x + box.width - 4).toFixed(1)} ${top} a 4 4 0 0 1 4 4 L ${right} ${headBottom} Z" fill="${colors.headFill}"/>`,
    )
    parts.push(
      `<path d="M ${left} ${headBottom} L ${right} ${headBottom}" stroke="${colors.border}" stroke-width="1"/>`,
    )
    parts.push(
      `<text x="${(box.x + 12).toFixed(1)}" y="${(box.y + 20).toFixed(1)}" font-size="12.5" font-weight="700" ` +
        `font-family="${escapeXml(MONO)}" fill="${colors.ink}">${escapeXml(truncate(title, 28))}</text>`,
    )
    parts.push(
      `<text x="${(box.x + box.width - 12).toFixed(1)}" y="${(box.y + 20).toFixed(1)}" font-size="11" ` +
        `text-anchor="end" fill="${colors.inkMuted}">${rows.length}</text>`,
    )
    rows.forEach((row, index) => {
      const baseline = (box.y + HEADER_HEIGHT + index * ROW_HEIGHT + 16).toFixed(1)
      const key = row.key ?? ''
      parts.push(
        `<text x="${(box.x + 12).toFixed(1)}" y="${baseline}" font-size="9.5" font-weight="700" ` +
          `fill="${key === 'PK' ? colors.ink : colors.inkMuted}">${escapeXml(key)}</text>`,
      )
      parts.push(
        `<text x="${(box.x + 38).toFixed(1)}" y="${baseline}" font-size="11.5" ` +
          `font-family="${escapeXml(MONO)}" fill="${colors.ink}">${escapeXml(truncate(row.name, 24))}</text>`,
      )
      if (row.type) {
        parts.push(
          `<text x="${(box.x + box.width - 12).toFixed(1)}" y="${baseline}" font-size="10.5" text-anchor="end" ` +
            `font-family="${escapeXml(MONO)}" fill="${colors.inkMuted}">${escapeXml(truncate(row.type, 16))}</text>`,
        )
      }
    })
    parts.push('</g>')
  }

  for (const line of lines) {
    if (!line.label) continue
    const center = midpoint(line.points)
    const chipWidth = line.label.length * 6.4 + 12
    parts.push(
      `<rect x="${(center.x - chipWidth / 2).toFixed(1)}" y="${(center.y - 9).toFixed(1)}" ` +
        `width="${chipWidth.toFixed(1)}" height="18" rx="3" fill="${colors.labelFill}" ` +
        `stroke="${colors.border}" stroke-width="1"/>`,
    )
    parts.push(
      `<text x="${center.x.toFixed(1)}" y="${(center.y + 4).toFixed(1)}" font-size="10.5" font-weight="600" ` +
        `text-anchor="middle" fill="${colors.edgeLabel}">${escapeXml(line.label)}</text>`,
    )
  }

  parts.push('</svg>')
  return { svg: parts.join(''), width: Math.round(width), height: Math.round(height) }
}

