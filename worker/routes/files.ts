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
  isFileFormat,
  listFiles,
  oldestFileForOwner,
  renameFile,
  type FileFormat,
  type LibraryFileRow,
} from '../repo/files.ts'

/**
 * Kho tệp xuất của người dùng.
 *
 * Nội dung tệp nằm ở R2, metadata ở D1. Mọi thao tác đều kiểm tra quyền sở hữu
 * ở backend (`owner_id` = chủ phiên) — không tin id hay tên tệp do client gửi.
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
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    contentUrl: `/api/files/${row.id}/content`,
  }
}

/** Tên tệp an toàn cho header (chỉ ASCII in được, không có dấu ngoặc kép). */
function asciiName(name: string): string {
  return name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '').slice(0, MAX_NAME) || 'file'
}

/** Bỏ ký tự đường dẫn / điều khiển và bảo đảm có đuôi đúng định dạng. */
function sanitizeFileName(raw: string, format: FileFormat): string {
  const base = raw
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NAME)
  const name = base || `sql-studio-${Date.now()}`
  return /\.[a-z0-9]{2,5}$/i.test(name) ? name : `${name}.${FILE_FORMATS[format].ext}`
}

/** Kiểm tra "chữ ký" tệp để không lưu nhầm nội dung khác định dạng khai báo. */
function signatureMatches(format: FileFormat, bytes: Uint8Array): boolean {
  if (format === 'png') return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
  if (format === 'pdf') return new TextDecoder().decode(bytes.slice(0, 5)) === '%PDF-'
  const head = new TextDecoder().decode(bytes.slice(0, 512)).toLowerCase()
  return head.includes('<!doctype html') || head.includes('<html') || head.includes('<')
}

function textPreview(format: FileFormat, bytes: Uint8Array): string | null {
  if (format !== 'html') return null
  // Chỉ giữ phần chữ để hiển thị trước; không lưu toàn bộ nội dung vào D1.
  const text = new TextDecoder().decode(bytes.slice(0, 4_000))
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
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
    storageAvailable: Boolean(ctx.env.R2?.put && ctx.env.R2?.get),
  })
}

/**
 * POST /api/files?name=…&format=html|png|pdf&source=… — lưu tệp xuất vào kho.
 * Thân yêu cầu là đúng nội dung tệp (nhị phân), không bọc JSON/base64.
 */
export async function handleUploadFile(ctx: RouteContext): Promise<Response> {
  const guarded = await guardUser(ctx)
  if (!guarded.ok) return guarded.response

  const r2 = ctx.env.R2
  if (!r2?.put || !r2?.get) return errorResponse('storage_unavailable', { message: 'r2_not_bound' })

  const formatRaw = (ctx.url.searchParams.get('format') ?? '').toLowerCase()
  if (!isFileFormat(formatRaw)) return errorResponse('bad_request', { message: 'format_invalid' })
  const spec = FILE_FORMATS[formatRaw]

  const bytes = new Uint8Array(await ctx.request.arrayBuffer())
  if (!bytes.byteLength) return errorResponse('bad_request', { message: 'empty_file' })
  if (bytes.byteLength > spec.maxBytes) {
    return errorResponse('bad_request', { status: 413, message: 'file_too_large' })
  }
  if (!signatureMatches(formatRaw, bytes)) {
    return errorResponse('bad_request', { message: 'file_signature_mismatch' })
  }

  const ownerId = guarded.session.userId
  const name = sanitizeFileName(ctx.url.searchParams.get('name') ?? '', formatRaw)
  const source = (ctx.url.searchParams.get('source') ?? '').slice(0, 40) || null

  // Hạn mức số tệp: vượt thì bỏ tệp cũ nhất của chính người dùng (không đụng tệp người khác).
  const used = await countFilesForOwner(ctx.env, ownerId)
  if (used >= MAX_FILES_PER_USER) {
    const oldest = await oldestFileForOwner(ctx.env, ownerId)
    if (oldest) {
      await deleteFile(ctx.env, oldest.id)
      try {
        await r2.delete(oldest.storage_key)
      } catch {
        // bỏ qua: metadata đã xoá
      }
    }
  }

  const row = await createFile(ctx.env, {
    ownerId,
    name,
    format: formatRaw,
    sizeBytes: bytes.byteLength,
    source,
    preview: textPreview(formatRaw, bytes),
  })

  try {
    await r2.put(row.storage_key, bytes, { httpMetadata: { contentType: spec.mime } })
  } catch {
    await deleteFile(ctx.env, row.id)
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

  const r2 = ctx.env.R2
  if (!r2?.get) return errorResponse('storage_unavailable', { message: 'r2_not_bound' })
  const object = await r2.get(row.storage_key)
  if (!object) return errorResponse('not_found', { message: 'file_content_missing' })

  const inline = ctx.url.searchParams.get('inline') === '1' && row.format !== 'html'
  const headers: Record<string, string> = {
    'content-type': row.mime,
    'content-length': String(row.size_bytes),
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
    'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${asciiName(row.name)}"; filename*=UTF-8''${encodeURIComponent(row.name)}`,
    // Tệp do người dùng tạo: chặn mọi script nếu trình duyệt mở trực tiếp.
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
    'x-frame-options': 'SAMEORIGIN',
  }
  return new Response(object.body as BodyInit, { status: 200, headers })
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

  const updated = await renameFile(ctx.env, existing.id, sanitizeFileName(raw, existing.format))
  if (!updated) return errorResponse('not_found')
  return jsonResponse({ file: fileView(updated) })
}

/** DELETE /api/files/:id — xoá tệp khỏi kho và khỏi R2. */
export async function handleDeleteFile(ctx: RouteContext): Promise<Response> {
  const guarded = await guardUser(ctx)
  if (!guarded.ok) return guarded.response

  const existing = await findFile(ctx.env, ctx.params.id)
  if (!existing || existing.owner_id !== guarded.session.userId) return errorResponse('not_found')

  await deleteFile(ctx.env, existing.id)
  try {
    await ctx.env.R2?.delete(existing.storage_key)
  } catch {
    // metadata đã xoá; đối tượng mồ côi sẽ được dọn sau
  }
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

