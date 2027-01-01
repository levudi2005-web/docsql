import type { Env } from '../types.ts'
import { generateToken } from '../lib/crypto.ts'
import { nowSeconds } from '../lib/http.ts'

/**
 * Kho tệp xuất của người dùng ("Kho SQL").
 *
 * Metadata nằm ở D1 (`library_files`) để tìm kiếm / đổi tên / phân trang nhanh;
 * nội dung nằm ở R2 với khoá `files/<ownerId>/<id>.<ext>`. Mọi truy vấn đều lọc
 * theo `owner_id` nên không thể đọc tệp của người khác bằng cách đoán id.
 */

export type FileFormat = 'html' | 'png' | 'pdf'

export const FILE_FORMATS: Record<FileFormat, { mime: string; ext: string; maxBytes: number; label: string }> = {
  html: { mime: 'text/html; charset=utf-8', ext: 'html', maxBytes: 2_000_000, label: 'HTML' },
  png: { mime: 'image/png', ext: 'png', maxBytes: 6_000_000, label: 'PNG' },
  pdf: { mime: 'application/pdf', ext: 'pdf', maxBytes: 6_000_000, label: 'PDF' },
}

export const MAX_FILES_PER_USER = 200

export function isFileFormat(value: string): value is FileFormat {
  return value === 'html' || value === 'png' || value === 'pdf'
}

export type LibraryFileRow = {
  id: string
  owner_id: string
  name: string
  format: FileFormat
  mime: string
  size_bytes: number
  storage_key: string
  source: string | null
  preview: string | null
  created_at: number
  updated_at: number
}

export type FileListRow = LibraryFileRow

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
    `SELECT * FROM library_files WHERE ${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?`,
  ).bind(...params, limit, offset).all<FileListRow>()

  return { rows: rows.results, total: Number(totalRow?.total ?? 0) }
}

export async function findFile(env: Env, id: string): Promise<LibraryFileRow | null> {
  return env.DB.prepare('SELECT * FROM library_files WHERE id = ?').bind(id).first<LibraryFileRow>()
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
  sizeBytes: number
  source?: string | null
  preview?: string | null
}

export async function createFile(env: Env, input: CreateFileInput): Promise<LibraryFileRow> {
  const now = nowSeconds()
  const id = `fil_${generateToken(12)}`
  const spec = FILE_FORMATS[input.format]
  const storageKey = `files/${input.ownerId}/${id}.${spec.ext}`
  await env.DB.prepare(
    'INSERT INTO library_files (id, owner_id, name, format, mime, size_bytes, storage_key, source, preview, created_at, updated_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(
    id,
    input.ownerId,
    input.name.slice(0, 120),
    input.format,
    spec.mime,
    Math.max(0, Math.trunc(input.sizeBytes)),
    storageKey,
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
    size_bytes: Math.max(0, Math.trunc(input.sizeBytes)),
    storage_key: storageKey,
    source: input.source ?? null,
    preview: input.preview ?? null,
    created_at: now,
    updated_at: now,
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
  return env.DB.prepare('SELECT * FROM library_files WHERE owner_id = ? ORDER BY updated_at ASC LIMIT 1')
    .bind(ownerId).first<LibraryFileRow>()
}
