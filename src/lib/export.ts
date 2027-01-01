/**
 * Xuất nội dung làm việc ra HTML, PNG và PDF — không cần thư viện ngoài.
 *
 *  · HTML: sao chép vùng làm việc kèm toàn bộ CSS cùng nguồn, nên tệp mở độc
 *    lập trong trình duyệt vẫn giữ đúng bố cục và màu sắc.
 *  · PNG:  vẽ vùng làm việc (hoặc sơ đồ dựng sẵn dưới dạng SVG) lên canvas.
 *    Sơ đồ được dựng lại theo kích thước thật nên ảnh không bị cắt.
 *  · PDF:  chia ảnh thành các trang A4 ngang, nhúng ảnh JPEG vào tệp PDF.
 */

export type ExportFormat = 'html' | 'png' | 'pdf'

/** Sơ đồ đã dựng sẵn ở dạng SVG — dùng cho ảnh/PDF không phụ thuộc khung nhìn. */
export type DiagramSvg = {
  svg: string
  width: number
  height: number
}

export type ExportSource = {
  /** Tiêu đề tài liệu (thẻ <title> và tiêu đề PDF). */
  title: string
  /** Tên tệp không gồm phần mở rộng. */
  filename: string
  /** Vùng nội dung DOM cần xuất. */
  element?: HTMLElement | null
  /** Trả về sơ đồ dưới dạng SVG; ưu tiên dùng cho PNG/PDF khi có. */
  diagram?: () => DiagramSvg | null
}

const PAGE_WIDTH = 842 // A4 ngang, đơn vị point
const PAGE_HEIGHT = 595
const PAGE_MARGIN = 24

/* ------------------------------------------------------------------ tiện ích */

export function slugifyFilename(name: string): string {
  const slug = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
  return slug || 'usad-sql-studio'
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 2000)
}

/** CSS của mọi stylesheet cùng nguồn; stylesheet khác nguồn (Google Fonts) bị bỏ qua. */
function collectStyles(): string {
  const parts: string[] = []
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList | null = null
    try {
      rules = sheet.cssRules
    } catch {
      rules = null
    }
    if (!rules) continue
    for (const rule of Array.from(rules)) parts.push(rule.cssText)
  }
  return parts.join('\n')
}

type ThemeSnapshot = { theme: string; accent: string; dark: boolean }

function readTheme(): ThemeSnapshot {
  const root = document.documentElement
  const shell = document.querySelector<HTMLElement>('.app-shell')
  return {
    theme: root.dataset.theme ?? (shell?.classList.contains('dark-theme') ? 'dark' : 'light'),
    accent: root.dataset.accent ?? shell?.dataset.accent ?? 'cobalt',
    dark: root.dataset.theme === 'dark' || Boolean(shell?.classList.contains('dark-theme')),
  }
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/* --------------------------------------------------------------------- HTML */

/** Tạo tài liệu HTML độc lập: CSS nhúng + đúng bộ thuộc tính theme/accent. */
export function buildHtmlDocument(title: string, body: string, extraStyle = ''): string {
  const theme = readTheme()
  const styles = collectStyles()
  return `<!doctype html>
<html lang="vi" data-theme="${theme.dark ? 'dark' : 'light'}" data-accent="${escapeHtml(theme.accent)}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
${styles}
${extraStyle}
html, body { height: auto; min-height: 0; overflow: auto; }
body { margin: 0; padding: 24px; background: var(--background-app); color: var(--text-primary); font-family: var(--font-sans); }
.export-frame { max-width: 1180px; margin: 0 auto; }
.export-doc-title { margin: 0 0 16px; font-size: 18px; font-weight: 700; letter-spacing: -0.01em; }
.export-doc-meta { margin: -10px 0 16px; color: var(--text-secondary); font-size: 12px; }
</style>
</head>
<body>
<div class="app-shell${theme.dark ? ' dark-theme' : ''}" data-accent="${escapeHtml(theme.accent)}" style="display:block;height:auto;overflow:visible;background:transparent">
<div class="export-frame">
<h1 class="export-doc-title">${escapeHtml(title)}</h1>
<p class="export-doc-meta">${escapeHtml(new Date().toLocaleString('vi-VN'))}</p>
${body}
</div>
</div>
</body>
</html>
`
}

export function exportHtml(source: ExportSource): string {
  const diagram = source.diagram?.() ?? null
  const theme = readTheme()
  let body = ''
  if (source.element) {
    const clone = source.element.cloneNode(true) as HTMLElement
    clone.style.height = 'auto'
    clone.style.maxHeight = 'none'
    clone.style.overflow = 'visible'
    body = clone.outerHTML
  } else if (diagram) {
    body = `<div class="export-diagram" style="background:${theme.dark ? '#141a20' : '#fcfdfe'};border:1px solid var(--border-default);border-radius:6px;padding:16px;overflow:auto">${diagram.svg}</div>`
  }
  const html = buildHtmlDocument(source.title, body)
  const filename = `${source.filename}.html`
  downloadBlob(new Blob([html], { type: 'text/html;charset=utf-8' }), filename)
  return filename
}

/* ------------------------------------------------------------- raster (PNG) */

const SVG_NS = 'http://www.w3.org/2000/svg'

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.decoding = 'async'
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('image'))
    image.src = src
  })
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => window.requestAnimationFrame(() => resolve()))
}

/** Vẽ một SVG độc lập lên canvas (không dùng foreignObject → canvas không bị nhiễm). */
async function rasterizeSvg(diagram: DiagramSvg, scale: number): Promise<HTMLCanvasElement> {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(diagram.width * scale))
  canvas.height = Math.max(1, Math.round(diagram.height * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('canvas')
  const image = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(diagram.svg)}`)
  context.fillStyle = readTheme().dark ? '#141a20' : '#ffffff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas
}

/**
 * Vẽ một vùng DOM lên canvas: nhân bản nút, nhúng CSS cùng nguồn vào
 * `foreignObject` rồi vẽ SVG kết quả. Kích thước lấy theo nội dung thật
 * (`scrollWidth/scrollHeight`) nên phần cuộn ngang/dọc vẫn vào ảnh.
 */
async function rasterizeElement(element: HTMLElement, scale: number): Promise<HTMLCanvasElement> {
  const width = Math.max(element.scrollWidth, element.offsetWidth, 320)
  const height = Math.max(element.scrollHeight, element.offsetHeight, 200)
  const theme = readTheme()
  const clone = element.cloneNode(true) as HTMLElement
  clone.style.width = `${width}px`
  clone.style.height = 'auto'
  clone.style.maxHeight = 'none'
  clone.style.overflow = 'visible'

  // XHTML: nhân bản được tuần tự hoá theo cú pháp XML để nằm hợp lệ trong foreignObject,
  // còn CSS được bọc CDATA để các ký tự `&` / `>` không phá tài liệu.
  const cloneMarkup = new XMLSerializer().serializeToString(clone)
  const hostStyle =
    `display:block;height:auto;min-height:0;overflow:visible;width:${width}px;` +
    `padding:16px;background:var(--background-app);color:var(--text-primary)`
  const markup =
    `<div xmlns="http://www.w3.org/1999/xhtml" class="app-shell${theme.dark ? ' dark-theme' : ''}" ` +
    `data-accent="${theme.accent}" style="${hostStyle}">` +
    `<style><![CDATA[${collectStyles()}]]></style>${cloneMarkup}</div>`

  const svg =
    `<svg xmlns="${SVG_NS}" width="${width + 32}" height="${height + 32}" viewBox="0 0 ${width + 32} ${height + 32}">` +
    `<foreignObject x="0" y="0" width="${width + 32}" height="${height + 32}">${markup}</foreignObject></svg>`

  // SVG phải nằm trong DOM khi tính font/kích thước; giữ ẩn để không nhấp nháy.
  await nextFrame()
  const image = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round((width + 32) * scale))
  canvas.height = Math.max(1, Math.round((height + 32) * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('canvas')
  context.fillStyle = theme.dark ? '#0f1419' : '#f4f6f9'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas
}

export async function rasterizeSource(source: ExportSource, scale = 2): Promise<HTMLCanvasElement> {
  const diagram = source.diagram?.() ?? null
  if (diagram) return rasterizeSvg(diagram, scale)
  if (source.element) return rasterizeElement(source.element, scale)
  throw new Error('empty')
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('blob'))), type, quality)
  })
}

export async function exportPng(source: ExportSource): Promise<string> {
  const { blob, filename } = await buildExportFile('png', source)
  downloadBlob(blob, filename)
  return filename
}

/* ---------------------------------------------------------------------- PDF */

type PdfPage = {
  /** Ảnh JPEG của trang. */
  bytes: Uint8Array
  pixelWidth: number
  pixelHeight: number
  /** Kích thước đặt trên trang, đơn vị point. */
  drawWidth: number
  drawHeight: number
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = window.atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

async function canvasToJpegBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  // Nền trắng: PDF không có khái niệm trong suốt ngoài trang.
  const flat = document.createElement('canvas')
  flat.width = canvas.width
  flat.height = canvas.height
  const context = flat.getContext('2d')
  if (!context) throw new Error('canvas')
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, flat.width, flat.height)
  context.drawImage(canvas, 0, 0)
  const dataUrl = flat.toDataURL('image/jpeg', 0.94)
  return base64ToBytes(dataUrl.slice(dataUrl.indexOf(',') + 1))
}

/** Chia canvas thành các trang A4 ngang: vừa chiều rộng, cắt dọc khi cần. */
async function slicePages(canvas: HTMLCanvasElement): Promise<PdfPage[]> {
  const contentWidth = PAGE_WIDTH - PAGE_MARGIN * 2
  const contentHeight = PAGE_HEIGHT - PAGE_MARGIN * 2
  const scale = contentWidth / canvas.width
  const scaledHeight = canvas.height * scale
  const pageCount = Math.max(1, Math.ceil(scaledHeight / contentHeight))
  const sliceHeightPx = contentHeight / scale
  const pages: PdfPage[] = []

  for (let index = 0; index < pageCount; index += 1) {
    const sourceY = Math.round(index * sliceHeightPx)
    const sourceHeight = Math.min(Math.round(sliceHeightPx), canvas.height - sourceY)
    if (sourceHeight <= 0) break
    const slice = document.createElement('canvas')
    slice.width = canvas.width
    slice.height = sourceHeight
    const context = slice.getContext('2d')
    if (!context) throw new Error('canvas')
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, slice.width, slice.height)
    context.drawImage(canvas, 0, sourceY, canvas.width, sourceHeight, 0, 0, canvas.width, sourceHeight)
    pages.push({
      bytes: await canvasToJpegBytes(slice),
      pixelWidth: slice.width,
      pixelHeight: slice.height,
      drawWidth: contentWidth,
      drawHeight: sourceHeight * scale,
    })
  }
  return pages
}

/** Dựng tệp PDF 1.4 tối giản: mỗi trang là một ảnh JPEG (DCTDecode). */
export function buildPdf(pages: PdfPage[]): Blob {
  const encoder = new TextEncoder()
  const chunks: Uint8Array[] = []
  const offsets: number[] = []
  let cursor = 0

  const push = (part: string | Uint8Array) => {
    const bytes = typeof part === 'string' ? encoder.encode(part) : part
    chunks.push(bytes)
    cursor += bytes.length
  }
  const beginObject = (id: number) => {
    offsets[id] = cursor
    push(`${id} 0 obj\n`)
  }

  push('%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n')

  const pageObjectIds = pages.map((_, index) => 3 + index * 3)
  beginObject(1)
  push('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n')
  beginObject(2)
  push(`<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>\nendobj\n`)

  pages.forEach((page, index) => {
    const pageId = 3 + index * 3
    const contentId = pageId + 1
    const imageId = pageId + 2
    const x = PAGE_MARGIN
    const y = PAGE_HEIGHT - PAGE_MARGIN - page.drawHeight

    beginObject(pageId)
    push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] ` +
        `/Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`,
    )

    const stream = `q ${page.drawWidth.toFixed(2)} 0 0 ${page.drawHeight.toFixed(2)} ${x} ${y.toFixed(2)} cm /Im0 Do Q\n`
    beginObject(contentId)
    push(`<< /Length ${encoder.encode(stream).length} >>\nstream\n`)
    push(stream)
    push('endstream\nendobj\n')

    beginObject(imageId)
    push(
      `<< /Type /XObject /Subtype /Image /Width ${page.pixelWidth} /Height ${page.pixelHeight} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.bytes.length} >>\nstream\n`,
    )
    push(page.bytes)
    push('\nendstream\nendobj\n')
  })

  const xrefOffset = cursor
  const size = 3 + pages.length * 3
  let xref = `xref\n0 ${size}\n0000000000 65535 f \n`
  for (let id = 1; id < size; id += 1) {
    xref += `${String(offsets[id] ?? 0).padStart(10, '0')} 00000 n \n`
  }
  push(xref)
  push(`trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`)

  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const output = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.length
  }
  return new Blob([output], { type: 'application/pdf' })
}

export async function exportPdf(source: ExportSource): Promise<string> {
  const { blob, filename } = await buildExportFile('pdf', source)
  downloadBlob(blob, filename)
  return filename
}

/**
 * Dựng tệp xuất nhưng KHÔNG tải về máy — dùng cho “Lưu vào Kho SQL”.
 * Cùng một đường dựng với `exportHtml/exportPng/exportPdf` để tệp trong kho
 * luôn giống hệt tệp tải xuống.
 */
export async function buildExportFile(
  format: ExportFormat,
  source: ExportSource,
): Promise<{ blob: Blob; filename: string }> {
  if (format === 'html') {
    return {
      blob: new Blob([exportHtml(source)], { type: 'text/html;charset=utf-8' }),
      filename: `${source.filename}.html`,
    }
  }
  const canvas = await rasterizeSource(source, 2)
  if (format === 'png') {
    return { blob: await canvasToBlob(canvas, 'image/png'), filename: `${source.filename}.png` }
  }
  return { blob: buildPdf(await slicePages(canvas)), filename: `${source.filename}.pdf` }
}

/** Một lối vào duy nhất cho menu Xuất. */
export async function runExport(format: ExportFormat, source: ExportSource): Promise<string> {
  if (format === 'html') return exportHtml(source)
  if (format === 'png') return exportPng(source)
  return exportPdf(source)
}


