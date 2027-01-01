/* Kiểm tra nhanh hai phần thuần của tính năng Xuất: dựng SVG sơ đồ và dựng tệp PDF. */
import assert from 'node:assert/strict'
import { buildDiagramSvg } from '../src/lib/diagramExport.ts'
import { buildPdf } from '../src/lib/export.ts'

const nodes = [
  {
    id: 'users',
    position: { x: 90, y: 70 },
    measured: { width: 244, height: 140 },
    data: {
      name: 'users',
      columns: [
        { name: 'id', type: 'INT', key: 'PK' },
        { name: 'email', type: 'VARCHAR(255)' },
      ],
    },
  },
  {
    id: 'orders',
    position: { x: 640, y: 210 },
    measured: { width: 244, height: 163 },
    data: {
      name: 'orders',
      columns: [
        { name: 'id', type: 'INT', key: 'PK' },
        { name: 'user_id', type: 'INT', key: 'FK' },
        { name: 'total', type: 'DECIMAL(10,2)' },
      ],
    },
  },
]
const edges = [{ id: 'users-orders', source: 'users', target: 'orders', label: '1:N' }]

const diagram = buildDiagramSvg(nodes, edges, false)
assert.ok(diagram, 'sơ đồ phải dựng được')
assert.ok(diagram.width > 244, 'khung bao phải rộng hơn một bảng')
assert.ok(diagram.svg.startsWith('<svg'), 'phải là SVG')
assert.ok(diagram.svg.includes('users') && diagram.svg.includes('orders'), 'phải có tên cả hai bảng')
assert.ok(diagram.svg.includes('user_id'), 'phải có tên cột')
assert.ok(diagram.svg.includes('<path'), 'phải có đường quan hệ')
assert.ok(diagram.svg.includes('1:N'), 'phải có nhãn bản số')
console.log(`diagram svg ok: ${diagram.width}×${diagram.height}`)

// PDF: hai trang với bytes JPEG giả.
const pages = [0, 1].map(() => ({
  bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
  pixelWidth: 1588,
  pixelHeight: 1123,
  drawWidth: 794,
  drawHeight: 561,
}))
const blob = buildPdf(pages)
const text = Buffer.from(await blob.arrayBuffer()).toString('latin1')
assert.ok(text.startsWith('%PDF-1.4'), 'phải có tiêu đề PDF')
assert.ok(text.includes('/Count 2'), 'Pages phải có 2 trang')
assert.ok(text.includes('/Filter /DCTDecode'), 'ảnh phải nhúng JPEG')
assert.ok(text.trimEnd().endsWith('%%EOF'), 'phải kết thúc bằng %%EOF')

// Kiểm tra bảng xref trỏ đúng tới từng object.
const startxref = Number(text.slice(text.lastIndexOf('startxref') + 9).trim().split('\n')[0])
assert.ok(text.slice(startxref, startxref + 4) === 'xref', 'startxref phải trỏ tới bảng xref')
for (const match of text.slice(startxref).matchAll(/^(\d{10}) 00000 n $/gm)) {
  const offset = Number(match[1])
  assert.ok(/^\d+ 0 obj/.test(text.slice(offset, offset + 12)), `offset ${offset} phải trỏ tới một object`)
}
console.log(`pdf ok: ${text.length} bytes, xref @${startxref}`)

