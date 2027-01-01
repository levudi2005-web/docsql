import type { Env } from '../types.ts'
import { generateToken } from '../lib/crypto.ts'
import { nowSeconds } from '../lib/http.ts'

/**
 * Kho SQL — thư viện tệp văn bản của người dùng.
 *
 * Toàn bộ dữ liệu nằm ở D1 (`library_files`): metadata để tìm kiếm / đổi tên /
 * phân trang, còn nội dung văn bản ở cột `content`. Không còn Cloudflare R2 nên
 * không có đối tượng ngoài database nào để đồng bộ.
 *
 * Giới hạn: D1 cho tối đa 2 MB mỗi dòng, nên mỗi tệp văn bản bị chặn ở
 * `MAX_TEXT_BYTES` (512 KB) — đủ cho script SQL, JSON, CSV, Markdown, HTML nhỏ
 * và luôn chừa khoảng trống an toàn cho các cột metadata khác. Tệp nhị phân
 * (PNG/PDF) KHÔNG được lưu ở đây: chúng được tạo và tải về ngay trong trình
 * duyệt.
 */

export type FileFormat = 'sql' | 'txt' | 'json' | 'csv' | 'md' | 'html'

/** Định dạng chỉ còn trong dữ liệu cũ (nội dung từng nằm ở R2) — chỉ đọc/xoá. */
export type LegacyFileFormat = 'png' | 'pdf'

/** Giới hạn nội dung mỗi tệp — an toàn dưới ngưỡng 2 MB/dòng của D1. */
export const MAX_TEXT_BYTES = 512 * 1024

export const FILE_FORMATS: Record<FileFormat, { mime: string; ext: string; maxBytes: number; label: string }> = {
  sql: { mime: 'application/sql; charset=utf-8', ext: 'sql', maxBytes: MAX_TEXT_BYTES, label: 'SQL' },
  txt: { mime: 'text/plain; charset=utf-8', ext: 'txt', maxBytes: MAX_TEXT_BYTES, label: 'TXT' },
  json: { mime: 'application/json; charset=utf-8', ext: 'json', maxBytes: MAX_TEXT_BYTES, label: 'JSON' },
  csv: { mime: 'text/csv; charset=utf-8', ext: 'csv', maxBytes: MAX_TEXT_BYTES, label: 'CSV' },
  md: { mime: 'text/markdown; charset=utf-8', ext: 'md', maxBytes: MAX_TEXT_BYTES, label: 'Markdown' },
  html: { mime: 'text/html; charset=utf-8', ext: 'html', maxBytes: MAX_TEXT_BYTES, label: 'HTML' },
}

export const MAX_FILES_PER_USER = 200

export function isFileFormat(value: string): value is FileFormat {
  return value === 'sql' || value === 'txt' || value === 'json'
    || value === 'csv' || value === 'md' || value === 'html'
}

export type LibraryFileRow = {
  id: string
  owner_id: string
  name: string
  format: FileFormat | LegacyFileFormat
  mime: string
  size_bytes: number
  source: string | null
  preview: string | null
  created_at: number
  updated_at: number
  /** 1 nếu dòng còn nội dung trong D1; 0 với dòng cũ (nội dung từng ở R2). */
  has_content: number
}

export type FileListRow = LibraryFileRow

/** Cột metadata — KHÔNG bao giờ kèm `content` để danh sách không kéo theo tệp lớn. */
const METADATA_COLUMNS = 'id, owner_id, name, format, mime, size_bytes, source, preview, created_at, updated_at, '
  + '(content IS NOT NULL) AS has_content'

function likePattern(query: string): string {
  return `%${query.replace(/[%_]/g, (match) => `\\${match}`)}%`
}

export async function listFiles(
  env: Env,
  ownerId: string,
  options: { query?: string; format?: string; limit?: number; offset?: number } = {},
): Promise<{ rows: FileListRow[]; total: number }> {
  const limit = Math.min(Math.max(options.limit ?? 40, 1), 100)
  const offset = Math.max(options.offset ?? 0, 0)
  const clauses = ['owner_id = ?']
  const params: unknown[] = [ownerId]

  const query = (options.query ?? '').trim()
  if (query) {
    clauses.push("name LIKE ? ESCAPE '\\'")
    params.push(likePattern(query))
  }
  if (options.format && isFileFormat(options.format)) {
    clauses.push('format = ?')
    params.push(options.format)
  }
  const where = clauses.join(' AND ')

  const totalRow = await env.DB.prepare(`SELECT COUNT(*) AS total FROM library_files WHERE ${where}`)
    .bind(...params).first<{ total: number }>()
  const rows = await env.DB.prepare(
    `SELECT ${METADATA_COLUMNS} FROM library_files WHERE ${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?`,
  ).bind(...params, limit, offset).all<FileListRow>()

  return { rows: rows.results, total: Number(totalRow?.total ?? 0) }
}

/** Metadata một tệp (không kèm nội dung). */
export async function findFile(env: Env, id: string): Promise<LibraryFileRow | null> {
  return env.DB.prepare(`SELECT ${METADATA_COLUMNS} FROM library_files WHERE id = ?`)
    .bind(id).first<LibraryFileRow>()
}

/**
 * Nội dung văn bản của một tệp. Lọc luôn theo `owner_id` để dù bên gọi có quên
 * kiểm tra quyền sở hữu thì D1 vẫn không trả dữ liệu của người khác.
 * Trả `null` khi tệp không tồn tại, không thuộc chủ sở hữu hoặc là dòng cũ
 * không còn nội dung.
 */
export async function findFileContent(env: Env, id: string, ownerId: string): Promise<string | null> {
  const row = await env.DB.prepare('SELECT content FROM library_files WHERE id = ? AND owner_id = ?')
    .bind(id, ownerId).first<{ content: string | null }>()
  return row?.content ?? null
}

export async function countFilesForOwner(env: Env, ownerId: string): Promise<number> {
  const row = await env.DB.prepare('SELECT COUNT(*) AS total FROM library_files WHERE owner_id = ?')
    .bind(ownerId).first<{ total: number }>()
  return Number(row?.total ?? 0)
}

export type CreateFileInput = {
  ownerId: string
  name: string
  format: FileFormat
  /** Nội dung văn bản đã kiểm tra UTF-8 và đã chặn ở `MAX_TEXT_BYTES`. */
  content: string
  sizeBytes: number
  source?: string | null
  preview?: string | null
}

export async function createFile(env: Env, input: CreateFileInput): Promise<LibraryFileRow> {
  const now = nowSeconds()
  const id = `fil_${generateToken(12)}`
  const spec = FILE_FORMATS[input.format]
  const sizeBytes = Math.max(0, Math.trunc(input.sizeBytes))
  await env.DB.prepare(
    'INSERT INTO library_files (id, owner_id, name, format, mime, size_bytes, content, source, preview, created_at, updated_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(
    id,
    input.ownerId,
    input.name.slice(0, 120),
    input.format,
    spec.mime,
    sizeBytes,
    input.content,
    input.source ?? null,
    input.preview ?? null,
    now,
    now,
  ).run()

  return {
    id,
    owner_id: input.ownerId,
    name: input.name.slice(0, 120),
    format: input.format,
    mime: spec.mime,
    size_bytes: sizeBytes,
    source: input.source ?? null,
    preview: input.preview ?? null,
    created_at: now,
    updated_at: now,
    has_content: 1,
  }
}

export async function renameFile(env: Env, id: string, name: string): Promise<LibraryFileRow | null> {
  await env.DB.prepare('UPDATE library_files SET name = ?, updated_at = ? WHERE id = ?')
    .bind(name.slice(0, 120), nowSeconds(), id).run()
  return findFile(env, id)
}

export async function deleteFile(env: Env, id: string): Promise<void> {
  await env.DB.prepare('DELETE FROM library_files WHERE id = ?').bind(id).run()
}

/** Tệp nháp cũ nhất của người dùng (dùng khi vượt hạn mức số tệp). */
export async function oldestFileForOwner(env: Env, ownerId: string): Promise<LibraryFileRow | null> {
  return env.DB.prepare(`SELECT ${METADATA_COLUMNS} FROM library_files WHERE owner_id = ? ORDER BY updated_at ASC LIMIT 1`)
    .bind(ownerId).first<LibraryFileRow>()
}

export type LibraryStorageStats = {
  /** Tổng số tệp trong Kho SQL (mọi tài khoản). */
  count: number
  /** Tổng dung lượng nội dung đang nằm trong D1 (byte). */
  contentBytes: number
  /** Số dòng cũ không còn nội dung (từng lưu ở R2). */
  legacy: number
}

/** Số liệu Kho SQL cho trang Quản trị → Lưu trữ (chỉ đếm, không trả nội dung). */
export async function libraryStorageStats(env: Env): Promise<LibraryStorageStats> {
  const row = await env.DB.prepare(
    'SELECT COUNT(*) AS total, '
    + 'COALESCE(SUM(CASE WHEN content IS NULL THEN 0 ELSE size_bytes END), 0) AS bytes, '
    + 'COALESCE(SUM(CASE WHEN content IS NULL THEN 1 ELSE 0 END), 0) AS legacy '
    + 'FROM library_files',
  ).first<{ total: number; bytes: number; legacy: number }>()
  return {
    count: Number(row?.total ?? 0),
    contentBytes: Number(row?.bytes ?? 0),
    legacy: Number(row?.legacy ?? 0),
  }
}
