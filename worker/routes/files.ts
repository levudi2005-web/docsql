import type { RouteContext } from '../types.ts'
import { auditEvent } from '../lib/audit.ts'
import { guardUser } from '../lib/guards.ts'
import { clampInt, errorResponse, jsonResponse, readJson, stringField } from '../lib/http.ts'
import {
  FILE_FORMATS,
  MAX_FILES_PER_USER,
  countFilesForOwner,
  createFile,
  deleteFile,
  findFile,
  findFileContent,
  isFileFormat,
  listFiles,
  oldestFileForOwner,
  renameFile,
  type FileFormat,
  type LibraryFileRow,
} from '../repo/files.ts'

/**
 * Kho SQL của người dùng — tệp văn bản nhỏ (SQL, TXT, JSON, CSV, Markdown, HTML).
 *
 * Cả metadata lẫn nội dung nằm trong D1 (`library_files.content`), không dùng
 * Cloudflare R2. Mọi thao tác đều kiểm tra quyền sở hữu ở backend (`owner_id` =
 * chủ phiên) — không tin id hay tên tệp do client gửi.
 *
 * Tệp nhị phân (PNG/PDF) không được lưu ở đây: chúng được tạo và tải về ngay
 * trong trình duyệt. Dòng cũ (từ thời còn R2) vẫn xem/đổi tên/xoá được nhưng
 * không còn nội dung để tải.
 */

const MAX_NAME = 120

function fileView(row: LibraryFileRow): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    format: row.format,
    mime: row.mime,
    sizeBytes: row.size_bytes,
    source: row.source,
    preview: row.preview,
    hasContent: Boolean(row.has_content),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    contentUrl: `/api/files/${row.id}/content`,
  }
}

/** Tên tệp an toàn cho header (chỉ ASCII in được, không có dấu ngoặc kép). */
function asciiName(name: string): string {
  return name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '').slice(0, MAX_NAME) || 'file'
}

/** Đuôi tệp của một định dạng (dòng cũ `png`/`pdf` giữ nguyên đuôi của chính nó). */
function extOf(format: LibraryFileRow['format']): string {
  return isFileFormat(format) ? FILE_FORMATS[format].ext : format
}

/** Bỏ ký tự đường dẫn / điều khiển và bảo đảm có đuôi đúng định dạng. */
function sanitizeFileName(raw: string, ext: string): string {
  const base = raw
    .replace(/[\\/:*?"<>|]/g, ' ')
    // oxlint-disable-next-line eslint/no-control-regex -- cố ý: loại ký tự điều khiển khỏi tên tệp
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NAME)
  const name = base || `sql-studio-${Date.now()}`
  return /\.[a-z0-9]{2,5}$/i.test(name) ? name : `${name}.${ext}`
}

/**
 * Chỉ nhận văn bản UTF-8: giải mã nghiêm ngặt (byte không hợp lệ ⇒ null) và
 * chặn byte NUL — dấu hiệu của tệp nhị phân. Nội dung nhị phân không được lưu
 * vào D1 vì mỗi dòng chỉ tối đa 2 MB.
 */
function decodeText(bytes: Uint8Array): string | null {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return text.includes('\u0000') ? null : text
  } catch {
    return null
  }
}

/** Kiểm tra nội dung khớp định dạng khai báo để không lưu tệp "đội lốt". */
function contentMatches(format: FileFormat, content: string): boolean {
  if (format === 'html') {
    const head = content.slice(0, 1024).toLowerCase()
    return head.includes('<!doctype html') || head.includes('<html') || head.includes('<')
  }
  if (format === 'json') {
    try {
      JSON.parse(content)
      return true
    } catch {
      return false
    }
  }
  return true
}

/** Đoạn chữ xem trước (HTML: bỏ thẻ; văn bản khác: gộp khoảng trắng). */
function textPreview(format: FileFormat, content: string): string | null {
  const head = content.slice(0, 4_000)
  const text = (format === 'html'
    ? head
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
    : head
  ).replace(/\s+/g, ' ').trim()
  return text.slice(0, 600) || null
}

/** GET /api/files — danh sách tệp của tôi (tìm kiếm + lọc theo định dạng). */
export async function handleListFiles(ctx: RouteContext): Promise<Response> {
  const guarded = await guardUser(ctx)
  if (!guarded.ok) return guarded.response

  const params = ctx.url.searchParams
  const query = (params.get('q') ?? '').trim().slice(0, 80)
  const format = params.get('format') ?? ''
  const limit = clampInt(params.get('limit'), 40, 1, 100)
  const offset = clampInt(params.get('offset'), 0, 0, 10_000)

  const { rows, total } = await listFiles(ctx.env, guarded.session.userId, { query, format, limit, offset })
  const used = await countFilesForOwner(ctx.env, guarded.session.userId)
  return jsonResponse({
    files: rows.map(fileView),
    total,
    limit,
    offset,
    quota: { used, max: MAX_FILES_PER_USER },
  })
}

/**
 * POST /api/files?name=…&format=sql|txt|json|csv|md|html&source=… — lưu tệp văn
 * bản vào kho. Thân yêu cầu là đúng nội dung tệp (UTF-8), không bọc JSON/base64.
 * Nội dung được ghi thẳng vào D1 (`library_files.content`).
 */
export async function handleUploadFile(ctx: RouteContext): Promise<Response> {
  const guarded = await guardUser(ctx)
  if (!guarded.ok) return guarded.response

  const formatRaw = (ctx.url.searchParams.get('format') ?? '').toLowerCase()
  if (!isFileFormat(formatRaw)) return errorResponse('bad_request', { message: 'format_invalid' })
  const spec = FILE_FORMATS[formatRaw]

  const bytes = new Uint8Array(await ctx.request.arrayBuffer())
  if (!bytes.byteLength) return errorResponse('bad_request', { message: 'empty_file' })
  if (bytes.byteLength > spec.maxBytes) {
    return errorResponse('bad_request', { status: 413, message: 'file_too_large' })
  }
  const content = decodeText(bytes)
  if (content === null) return errorResponse('bad_request', { message: 'file_not_text' })
  if (!contentMatches(formatRaw, content)) {
    return errorResponse('bad_request', { message: 'file_signature_mismatch' })
  }

  const ownerId = guarded.session.userId
  const name = sanitizeFileName(ctx.url.searchParams.get('name') ?? '', spec.ext)
  const source = (ctx.url.searchParams.get('source') ?? '').slice(0, 40) || null

  // Hạn mức số tệp: vượt thì bỏ tệp cũ nhất của chính người dùng (không đụng tệp
  // người khác). Nội dung nằm cùng dòng nên xoá dòng là giải phóng dung lượng.
  const used = await countFilesForOwner(ctx.env, ownerId)
  if (used >= MAX_FILES_PER_USER) {
    const oldest = await oldestFileForOwner(ctx.env, ownerId)
    if (oldest) await deleteFile(ctx.env, oldest.id)
  }

  let row: LibraryFileRow
  try {
    row = await createFile(ctx.env, {
      ownerId,
      name,
      format: formatRaw,
      content,
      sizeBytes: bytes.byteLength,
      source,
      preview: textPreview(formatRaw, content),
    })
  } catch {
    // D1 từ chối ghi (ví dụ vượt 2 MB/dòng) — báo lỗi thật, không giả vờ thành công.
    return errorResponse('storage_unavailable', { message: 'upload_failed' })
  }

  await auditEvent(ctx, {
    actorType: 'user',
    actorId: ownerId,
    actorEmail: guarded.session.email,
    category: 'storage',
    action: 'file.saved',
    targetType: 'file',
    targetId: row.id,
    ip: ctx.ip,
    metadata: { format: row.format, sizeBytes: row.size_bytes },
  })

  return jsonResponse({ file: fileView(row) }, { status: 201 })
}

/** GET /api/files/:id/content — tải tệp của tôi. `?inline=1` để xem trước an toàn. */
export async function handleGetFileContent(ctx: RouteContext): Promise<Response> {
  const guarded = await guardUser(ctx)
  if (!guarded.ok) return guarded.response

  const row = await findFile(ctx.env, ctx.params.id)
  if (!row || row.owner_id !== guarded.session.userId) return errorResponse('not_found')

  // Nội dung nằm trong D1; dòng cũ (từ thời R2) không còn nội dung ⇒ báo rõ ràng.
  const content = await findFileContent(ctx.env, row.id, guarded.session.userId)
  if (content === null) return errorResponse('not_found', { message: 'file_content_missing' })

  const inline = ctx.url.searchParams.get('inline') === '1' && row.format !== 'html'
  const body = new TextEncoder().encode(content)
  const headers: Record<string, string> = {
    'content-type': row.mime,
    'content-length': String(body.byteLength),
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
    'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${asciiName(row.name)}"; filename*=UTF-8''${encodeURIComponent(row.name)}`,
    // Tệp do người dùng tạo: chặn mọi script nếu trình duyệt mở trực tiếp.
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
    'x-frame-options': 'SAMEORIGIN',
  }
  return new Response(body, { status: 200, headers })
}

/** PATCH /api/files/:id — đổi tên tệp. */
export async function handleRenameFile(ctx: RouteContext): Promise<Response> {
  const guarded = await guardUser(ctx)
  if (!guarded.ok) return guarded.response

  const existing = await findFile(ctx.env, ctx.params.id)
  if (!existing || existing.owner_id !== guarded.session.userId) return errorResponse('not_found')

  const body = await readJson<Record<string, unknown>>(ctx.request)
  if (!body) return errorResponse('bad_request')
  const raw = stringField(body, 'name', MAX_NAME)
  if (!raw) return errorResponse('bad_request', { message: 'name_required' })

  const updated = await renameFile(ctx.env, existing.id, sanitizeFileName(raw, extOf(existing.format)))
  if (!updated) return errorResponse('not_found')
  return jsonResponse({ file: fileView(updated) })
}

/** DELETE /api/files/:id — xoá tệp khỏi kho (nội dung nằm cùng dòng trong D1). */
export async function handleDeleteFile(ctx: RouteContext): Promise<Response> {
  const guarded = await guardUser(ctx)
  if (!guarded.ok) return guarded.response

  const existing = await findFile(ctx.env, ctx.params.id)
  if (!existing || existing.owner_id !== guarded.session.userId) return errorResponse('not_found')

  await deleteFile(ctx.env, existing.id)
  await auditEvent(ctx, {
    actorType: 'user',
    actorId: guarded.session.userId,
    actorEmail: guarded.session.email,
    category: 'storage',
    action: 'file.deleted',
    targetType: 'file',
    targetId: existing.id,
    ip: ctx.ip,
    metadata: { format: existing.format },
  })
  return jsonResponse({ ok: true })
}

