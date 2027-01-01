/**
 * Kho SQL của người dùng — lớp gọi API cho `/api/files`.
 *
 * Nội dung tệp văn bản (SQL, TXT, JSON, CSV, Markdown, HTML) nằm trong D1 cùng
 * metadata; backend kiểm tra quyền sở hữu theo phiên nên giao diện chỉ cần gửi
 * đúng tệp và tên hiển thị. Không dùng Cloudflare R2 nên không có tệp nhị phân
 * (PNG/PDF) nào được lưu ở đây.
 */

import { ApiError, apiRequest, readCookie } from './api'

export type LibraryFileFormat = 'sql' | 'txt' | 'json' | 'csv' | 'md' | 'html'

/** Định dạng chỉ còn trong dữ liệu cũ (từng lưu ở R2) — xem/xoá được, không tải được. */
export type LibraryLegacyFormat = 'png' | 'pdf'

export type LibraryFile = {
  id: string
  name: string
  format: LibraryFileFormat | LibraryLegacyFormat
  mime: string
  sizeBytes: number
  source: string | null
  preview: string | null
  /** `false` với tệp cũ: nội dung từng nằm ở R2 nên không còn để tải. */
  hasContent: boolean
  createdAt: number
  updatedAt: number
  contentUrl: string
}

export type LibraryFileList = {
  files: LibraryFile[]
  total: number
  limit: number
  offset: number
  quota: { used: number; max: number }
}

export type UploadInput = {
  file: Blob
  name: string
  format: LibraryFileFormat
  source?: string
}

const extByFormat: Record<LibraryFileFormat, string> = {
  sql: 'sql',
  txt: 'txt',
  json: 'json',
  csv: 'csv',
  md: 'md',
  html: 'html',
}

export const fileFormats: readonly LibraryFileFormat[] = ['sql', 'txt', 'json', 'csv', 'md', 'html']

/** Định dạng suy ra từ tên tệp (dùng cho tệp người dùng chọn từ máy). */
export function formatFromName(name: string): LibraryFileFormat | null {
  const ext = name.toLowerCase().match(/\.([a-z0-9]{2,5})$/)?.[1] ?? ''
  if (ext === 'html' || ext === 'htm') return 'html'
  if (ext === 'sql' || ext === 'ddl') return 'sql'
  if (ext === 'txt') return 'txt'
  if (ext === 'json') return 'json'
  if (ext === 'csv') return 'csv'
  if (ext === 'md' || ext === 'markdown') return 'md'
  return null
}

/** Kiểu MIME tương ứng định dạng — dùng khi tải tệp từ máy lên. */
export function mimeForFormat(format: LibraryFileFormat): string {
  if (format === 'html') return 'text/html'
  if (format === 'json') return 'application/json'
  if (format === 'csv') return 'text/csv'
  if (format === 'md') return 'text/markdown'
  if (format === 'sql') return 'application/sql'
  return 'text/plain'
}

/** Nhãn định dạng hiển thị trên huy hiệu của kho. */
export function labelForFormat(format: LibraryFile['format']): string {
  return format === 'md' ? 'MD' : format.toUpperCase()
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** Danh sách tệp của tôi (tìm kiếm, lọc định dạng, phân trang). */
export function listFiles(
  options: { query?: string; format?: LibraryFileFormat | 'all'; limit?: number; offset?: number } = {},
): Promise<LibraryFileList> {
  const params = new URLSearchParams()
  if (options.query?.trim()) params.set('q', options.query.trim())
  if (options.format && options.format !== 'all') params.set('format', options.format)
  if (options.limit) params.set('limit', String(options.limit))
  if (options.offset) params.set('offset', String(options.offset))
  const search = params.toString()
  return apiRequest<LibraryFileList>(`/api/files${search ? `?${search}` : ''}`)
}

/**
 * Lưu tệp xuất vào kho. Thân yêu cầu là đúng nội dung tệp (nhị phân) nên
 * không dùng `apiRequest` (hàm đó luôn JSON hoá thân yêu cầu).
 */
export async function uploadFile({ file, name, format, source }: UploadInput): Promise<LibraryFile> {
  const params = new URLSearchParams({ format, name })
  if (source) params.set('source', source)

  const headers: Record<string, string> = {
    accept: 'application/json',
    'content-type': file.type || mimeForFormat(format),
  }
  const csrf = readCookie('docsql_user_csrf')
  if (csrf) headers['x-csrf-token'] = csrf

  let response: Response
  try {
    response = await fetch(`/api/files?${params.toString()}`, {
      method: 'POST',
      headers,
      credentials: 'same-origin',
      body: file,
    })
  } catch {
    throw new ApiError('network_error', 0, 'network_error')
  }

  const text = await response.text()
  let payload: Record<string, unknown> | null = null
  try {
    payload = text ? (JSON.parse(text) as Record<string, unknown>) : {}
  } catch {
    payload = null
  }
  if (!payload) throw new ApiError('api_unavailable', response.status, 'api_unavailable')
  if (!response.ok) {
    const error = (payload.error ?? {}) as { code?: string; message?: string }
    throw new ApiError(error.code ?? 'internal_error', response.status, error.message ?? 'request_failed')
  }
  return payload.file as LibraryFile
}

/** Tải đúng nội dung tệp về máy (dùng cho nút Tải xuống trong kho). */
export async function downloadFile(file: LibraryFile): Promise<void> {
  const response = await fetch(file.contentUrl, { credentials: 'same-origin' })
  if (!response.ok) throw new ApiError('not_found', response.status, 'download_failed')
  const blob = await response.blob()
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = file.name
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 2000)
}

export function renameFile(id: string, name: string): Promise<{ file: LibraryFile }> {
  return apiRequest<{ file: LibraryFile }>(`/api/files/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: { name },
    csrf: 'user',
  })
}

export function deleteFile(id: string): Promise<{ ok: boolean }> {
  return apiRequest<{ ok: boolean }>(`/api/files/${encodeURIComponent(id)}`, { method: 'DELETE', csrf: 'user' })
}

/**
 * Lưu một Blob xuất được vào kho với tên đã bỏ phần mở rộng; backend tự thêm
 * đuôi đúng định dạng.
 */
export function saveExportToLibrary(
  blob: Blob,
  baseName: string,
  format: LibraryFileFormat,
  source?: string,
): Promise<LibraryFile> {
  const suffix = `.${extByFormat[format]}`
  const name = baseName.toLowerCase().endsWith(suffix) ? baseName.slice(0, -suffix.length) : baseName
  return uploadFile({ file: blob, name, format, source })
}
