import test from 'node:test'
import assert from 'node:assert/strict'
import { createSuite, registerUser } from './helpers.ts'
import { MAX_TEXT_BYTES, libraryStorageStats } from '../worker/repo/files.ts'
import type { Env } from '../worker/types.ts'

/** Bộ test Kho SQL: metadata và nội dung tệp đều nằm trong D1 (không còn R2). */

const SQL = "CREATE TABLE don_hang (id INTEGER PRIMARY KEY, ten TEXT);\nINSERT INTO don_hang (ten) VALUES ('Báo cáo');\n"
const HTML = '<!doctype html><html><body><h1>Báo cáo</h1><p>12 bản ghi</p></body></html>'
const JSON_DOC = '{"tables":["don_hang"],"rows":12}'
const CSV = 'id,ten\n1,Báo cáo\n'
const MD = '# Ghi chú\n\n- một\n- hai\n'
const TXT = 'ghi chú nhanh\n'
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

function upload(
  client: { upload: (path: string, body: BodyInit, headers?: Record<string, string>) => Promise<any> },
  format: string,
  name: string,
  body: Uint8Array | string,
) {
  const query = `?format=${encodeURIComponent(format)}&name=${encodeURIComponent(name)}`
  const payload = typeof body === 'string' ? body : body as unknown as BodyInit
  return client.upload(`/api/files${query}`, payload, { 'content-type': 'application/octet-stream' })
}

/** Đọc thẳng cột `content` trong D1 để chắc chắn nội dung nằm ở database. */
async function contentColumn(env: Env, fileId: string): Promise<string | null> {
  const row = await env.DB.prepare('SELECT content FROM library_files WHERE id = ?')
    .bind(fileId).first<{ content: string | null }>()
  return row?.content ?? null
}

async function userIdOf(env: Env, email: string): Promise<string> {
  const row = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first<{ id: string }>()
  assert.ok(row?.id, `không tìm thấy người dùng ${email}`)
  return String(row?.id)
}


test('FIL 1. Lưu tệp văn bản vào D1 rồi tải lại đúng nội dung và đúng header an toàn', async () => {
  const { env } = createSuite()
  const user = await registerUser(env, 'files-user@example.com')

  const sql = await upload(user.client, 'sql', 'Báo cáo đơn hàng', utf8(SQL))
  assert.equal(sql.status, 201, JSON.stringify(sql.body))
  const fileId = String(sql.body.file.id)
  assert.match(fileId, /^fil_/)
  assert.equal(sql.body.file.format, 'sql')
  assert.equal(sql.body.file.mime, 'application/sql; charset=utf-8')
  assert.equal(sql.body.file.sizeBytes, utf8(SQL).byteLength)
  assert.equal(sql.body.file.name, 'Báo cáo đơn hàng.sql')
  assert.equal(sql.body.file.contentUrl, `/api/files/${fileId}/content`)
  assert.equal(sql.body.file.hasContent, true)
  assert.match(String(sql.body.file.preview), /don_hang/)

  // Nội dung nằm trong cột `content` của D1, không có khoá lưu trữ ngoài nào.
  assert.equal(await contentColumn(env, fileId), SQL)

  const html = await upload(user.client, 'html', 'bao-cao.html', utf8(HTML))
  assert.equal(html.status, 201, JSON.stringify(html.body))
  assert.equal(html.body.file.mime, 'text/html; charset=utf-8')
  assert.ok(!String(html.body.file.preview).includes('<h1>'), 'preview chỉ là chữ, không phải HTML')

  const json = await upload(user.client, 'json', 'so-do', utf8(JSON_DOC))
  assert.equal(json.status, 201, JSON.stringify(json.body))
  assert.equal(json.body.file.name, 'so-do.json')

  for (const [format, body, name] of [
    ['csv', CSV, 'bang.csv'],
    ['md', MD, 'ghi-chu.md'],
    ['txt', TXT, 'nhanh.txt'],
  ] as const) {
    const saved = await upload(user.client, format, name, utf8(body))
    assert.equal(saved.status, 201, JSON.stringify(saved.body))
    assert.equal(await contentColumn(env, String(saved.body.file.id)), body)
  }

  const content = await user.client.get(`/api/files/${fileId}/content`)
  assert.equal(content.status, 200)
  assert.equal(content.raw.headers.get('content-type'), 'application/sql; charset=utf-8')
  assert.equal(content.raw.headers.get('x-content-type-options'), 'nosniff')
  assert.match(String(content.raw.headers.get('content-security-policy')), /sandbox/)

test('FIL 2. Danh sách, tìm kiếm, lọc định dạng và hạn mức hiển thị đúng', async () => {
  const { env } = createSuite()
  const user = await registerUser(env, 'files-list@example.com')

  await upload(user.client, 'sql', 'Đơn hàng tháng 1', utf8(SQL))
  await upload(user.client, 'json', 'Đơn hàng tháng 2', utf8(JSON_DOC))
  await upload(user.client, 'csv', 'Sơ đồ ERD', utf8(CSV))

  const all = await user.client.get('/api/files')
  assert.equal(all.status, 200)
  assert.equal(all.body.total, 3)
  assert.equal(all.body.files.length, 3)
  assert.equal(all.body.quota.used, 3)
  assert.equal(all.body.quota.max, 200)
  assert.equal(all.body.files.every((file: any) => file.hasContent === true), true)
  assert.equal('storageAvailable' in all.body, false, 'không còn cờ phụ thuộc R2')
  assert.equal('content' in all.body.files[0], false, 'danh sách không kéo theo nội dung tệp')

  const byQuery = await user.client.get(`/api/files?q=${encodeURIComponent('Đơn hàng')}`)
  assert.equal(byQuery.body.total, 2)

  const byFormat = await user.client.get('/api/files?format=json')
  assert.equal(byFormat.body.total, 1)
  assert.equal(byFormat.body.files[0].format, 'json')

  const paged = await user.client.get('/api/files?limit=2&offset=2')
  assert.equal(paged.body.files.length, 1)
  assert.equal(paged.body.total, 3)

  // Ký tự đại diện của LIKE không được biến thành truy vấn quét toàn bộ.
  const wildcard = await user.client.get('/api/files?q=%25')
  assert.equal(wildcard.body.total, 0)
})

test('FIL 3. Tệp của mỗi người dùng được cô lập hoàn toàn', async () => {
  const { env } = createSuite()
  const alice = await registerUser(env, 'alice-files@example.com')
  const bob = await registerUser(env, 'bob-files@example.com')

  const uploaded = await upload(alice.client, 'sql', 'Của Alice', utf8(SQL))
  assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body))
  const fileId = String(uploaded.body.file.id)

  assert.equal((await bob.client.get('/api/files')).body.total, 0)

test('FIL 4. Từ chối tệp rỗng, quá lớn, nhị phân, sai định dạng hoặc sai nội dung', async () => {
  const { env } = createSuite()
  const user = await registerUser(env, 'files-invalid@example.com')

  const empty = await upload(user.client, 'sql', 'rong', new Uint8Array(0))
  assert.equal(empty.status, 400)
  assert.equal(empty.body.error.message, 'empty_file')

  // PNG/PDF không còn được nhận: kho chỉ giữ văn bản trong D1.
  for (const legacy of ['png', 'pdf']) {
    const rejected = await upload(user.client, legacy, `cu.${legacy}`, utf8(TXT))
    assert.equal(rejected.status, 400)
    assert.equal(rejected.body.error.message, 'format_invalid')
  }

  const badFormat = await upload(user.client, 'exe', 'doc.exe', utf8(TXT))
  assert.equal(badFormat.status, 400)
  assert.equal(badFormat.body.error.message, 'format_invalid')

  // Byte không phải UTF-8 (đầu tệp PNG) ⇒ không phải văn bản.
  const binary = await upload(user.client, 'txt', 'anh.png', PNG_BYTES)
  assert.equal(binary.status, 400)
  assert.equal(binary.body.error.message, 'file_not_text')

  // Ký tự NUL cũng là dấu hiệu tệp nhị phân.
  const withNul = await upload(user.client, 'txt', 'nul.txt', utf8('abc\u0000def'))
  assert.equal(withNul.status, 400)
  assert.equal(withNul.body.error.message, 'file_not_text')

  // Khai là HTML nhưng nội dung không có thẻ nào.
  const mismatchHtml = await upload(user.client, 'html', 'gia-mao.html', utf8('chỉ là chữ thường'))
  assert.equal(mismatchHtml.status, 400)
  assert.equal(mismatchHtml.body.error.message, 'file_signature_mismatch')

  // Khai là JSON nhưng không phân tích được.
  const mismatchJson = await upload(user.client, 'json', 'hong.json', utf8('{khong-phai-json'))
  assert.equal(mismatchJson.status, 400)
  assert.equal(mismatchJson.body.error.message, 'file_signature_mismatch')

  // Vượt 512 KB bị chặn trước khi ghi D1.
  const tooLarge = await upload(user.client, 'txt', 'qua-lon.txt', new Uint8Array(MAX_TEXT_BYTES + 1).fill(0x61))
  assert.equal(tooLarge.status, 413)
  assert.equal(tooLarge.body.error.message, 'file_too_large')

  assert.equal((await user.client.get('/api/files')).body.total, 0, 'không có gì được ghi vào D1 khi bị từ chối')
  const auditSaved = await env.DB.prepare("SELECT COUNT(*) AS total FROM audit_logs WHERE action = 'file.saved'")
    .first<{ total: number }>()
  assert.equal(Number(auditSaved?.total), 0)
})


test('FIL 6. Vượt 200 tệp thì tệp cũ nhất của chính người dùng bị thay thế', async () => {
  const { env } = createSuite()
  const user = await registerUser(env, 'files-quota@example.com')
  const other = await registerUser(env, 'files-quota-other@example.com')
  const ownerId = await userIdOf(env, 'files-quota@example.com')
  const otherId = await userIdOf(env, 'files-quota-other@example.com')

  const insert = (id: string, owner: string, name: string, updatedAt: number) =>
    env.DB.prepare(
      'INSERT INTO library_files (id, owner_id, name, format, mime, size_bytes, content, created_at, updated_at) '
      + "VALUES (?, ?, ?, 'sql', 'application/sql; charset=utf-8', 10, ?, ?, ?)",
    ).bind(id, owner, name, 'SELECT 1;', updatedAt, updatedAt).run()

  // 200 tệp của người dùng này (tệp cũ nhất là fil_seed_000) + 1 tệp của người khác.
  for (let i = 0; i < 200; i += 1) {
    const id = `fil_seed_${String(i).padStart(3, '0')}`
    await insert(id, ownerId, `tệp ${i}.sql`, 1_000 + i)
  }
  await insert('fil_other_keep', otherId, 'của người khác.sql', 5)

  const uploaded = await upload(user.client, 'sql', 'tệp mới nhất', utf8(SQL))
  assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body))

  const list = await user.client.get('/api/files')
  assert.equal(list.body.total, 200, 'luôn giữ tối đa 200 tệp mỗi người')
  assert.equal(list.body.quota.used, 200)

  const evicted = await env.DB.prepare('SELECT id FROM library_files WHERE id = ?')
    .bind('fil_seed_000').first<{ id: string }>()

test('FIL 7. Dòng cũ từ thời R2 vẫn xem/đổi tên/xoá được nhưng báo rõ là mất nội dung', async () => {
  const { env } = createSuite()
  const user = await registerUser(env, 'files-legacy@example.com')
  const ownerId = await userIdOf(env, 'files-legacy@example.com')

  // Dòng cũ: `content` là NULL (nội dung từng nằm ở R2 và không chép về được).
  await env.DB.prepare(
    'INSERT INTO library_files (id, owner_id, name, format, mime, size_bytes, content, created_at, updated_at) '
    + "VALUES ('fil_legacy_png', ?, 'so-do-cu.png', 'png', 'image/png', 4096, NULL, 100, 100)",
  ).bind(ownerId).run()

  const list = await user.client.get('/api/files')
  assert.equal(list.status, 200)
  assert.equal(list.body.total, 1)
  assert.equal(list.body.files[0].format, 'png')
  assert.equal(list.body.files[0].hasContent, false, 'UI dựa vào cờ này để tắt nút tải xuống')

  const download = await user.client.get('/api/files/fil_legacy_png/content')
  assert.equal(download.status, 404)
  assert.equal(download.body.error.code, 'not_found')
  assert.equal(download.body.error.message, 'file_content_missing')

  // Đổi tên vẫn giữ đúng đuôi của định dạng cũ.
  const renamed = await user.client.patch('/api/files/fil_legacy_png', { name: 'sơ đồ cũ' })
  assert.equal(renamed.status, 200)
  assert.match(String(renamed.body.file.name), /\.png$/)

  // Thống kê cho trang quản trị: đếm riêng số dòng không còn nội dung.
  const statsAfterLegacy = await libraryStorageStats(env)
  assert.equal(statsAfterLegacy.count, 1)
  assert.equal(statsAfterLegacy.legacy, 1)
  assert.equal(statsAfterLegacy.contentBytes, 0)

  const saved = await upload(user.client, 'txt', 'moi.txt', utf8(TXT))
  assert.equal(saved.status, 201, JSON.stringify(saved.body))
  const stats = await libraryStorageStats(env)
  assert.equal(stats.count, 2)
  assert.equal(stats.legacy, 1)
  assert.equal(stats.contentBytes, utf8(TXT).byteLength)

  const removed = await user.client.delete('/api/files/fil_legacy_png')
  assert.equal(removed.status, 200)
  assert.equal((await libraryStorageStats(env)).legacy, 0)
})

test('FIL 8. Đổi tên và xoá tệp trong D1 và ghi audit', async () => {
  const { env } = createSuite()
  const user = await registerUser(env, 'files-rename@example.com')

  const uploaded = await upload(user.client, 'sql', 'truy-van-cu', utf8(SQL))
  assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body))
  const fileId = String(uploaded.body.file.id)
  assert.equal(await contentColumn(env, fileId), SQL, 'nội dung đã ghi vào D1')

  const empty = await user.client.patch(`/api/files/${fileId}`, { name: '   ' })
  assert.equal(empty.status, 400)
  assert.equal(empty.body.error.message, 'name_required')

  const renamed = await user.client.patch(`/api/files/${fileId}`, { name: 'Báo cáo quý 4' })
  assert.equal(renamed.status, 200)
  assert.equal(renamed.body.file.name, 'Báo cáo quý 4.sql')
  assert.equal(await contentColumn(env, fileId), SQL, 'đổi tên không đụng tới nội dung')

  // Ký tự đường dẫn bị loại bỏ, đuôi tệp vẫn đúng định dạng.
  const sanitized = await user.client.patch(`/api/files/${fileId}`, { name: '../etc/passwd' })
  assert.equal(sanitized.status, 200)
  assert.ok(!String(sanitized.body.file.name).includes('/'))
  assert.match(String(sanitized.body.file.name), /\.sql$/)

  const removed = await user.client.delete(`/api/files/${fileId}`)
  assert.equal(removed.status, 200)
  assert.equal((await user.client.get(`/api/files/${fileId}/content`)).status, 404)
  assert.equal((await user.client.get('/api/files')).body.total, 0)
  assert.equal(await contentColumn(env, fileId), null, 'xoá dòng là xoá luôn nội dung trong D1')

  const audit = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM audit_logs WHERE action = 'file.deleted' AND target_id = ?",
  ).bind(fileId).first<{ total: number }>()
  assert.equal(Number(audit?.total), 1)
})

  assert.equal(evicted, null, 'tệp cũ nhất của tôi đã bị xoá (nội dung đi cùng dòng nên cũng được giải phóng)')

  // Tệp của người dùng khác không bị đụng tới.
  const otherKept = await other.client.get('/api/files')
  assert.equal(otherKept.body.total, 1)
  assert.equal(otherKept.body.files[0].id, 'fil_other_keep')
  assert.equal((await other.client.get('/api/files')).body.quota.used, 1)
})

test('FIL 5. Đúng 512 KB thì lưu được, vượt một byte thì không', async () => {
  const { env } = createSuite()
  const user = await registerUser(env, 'files-limit@example.com')

  const exact = await upload(user.client, 'txt', 'dung-nguong.txt', new Uint8Array(MAX_TEXT_BYTES).fill(0x61))
  assert.equal(exact.status, 201, JSON.stringify(exact.body))
  assert.equal(exact.body.file.sizeBytes, MAX_TEXT_BYTES)

  // Nội dung được đọc lại nguyên vẹn từ D1.
  const back = await user.client.get(`/api/files/${exact.body.file.id}/content`)
  assert.equal(back.status, 200)
  assert.equal(back.body.raw.length, MAX_TEXT_BYTES)
})

  assert.equal((await bob.client.get(`/api/files/${fileId}/content`)).status, 404)
  assert.equal((await bob.client.patch(`/api/files/${fileId}`, { name: 'chiếm đoạt' })).status, 404)
  assert.equal((await bob.client.delete(`/api/files/${fileId}`)).status, 404)
  assert.equal((await bob.client.get('/api/files')).body.quota.used, 0)

  // Tệp của Alice vẫn nguyên vẹn sau các lượt gọi trên.
  const still = await alice.client.get(`/api/files/${fileId}/content`)
  assert.equal(still.status, 200)
  assert.equal(still.body.raw, SQL)
  assert.equal((await alice.client.get('/api/files')).body.files[0].name, 'Của Alice.sql')
})

  assert.match(String(content.raw.headers.get('content-disposition')), /^attachment;/)
  assert.equal(content.raw.headers.get('content-length'), String(utf8(SQL).byteLength))
  assert.equal(content.body.raw, SQL)

  // HTML không bao giờ được mở inline (chỉ tải xuống) để tránh XSS.
  const htmlContent = await user.client.get(`/api/files/${html.body.file.id}/content?inline=1`)
  assert.equal(htmlContent.status, 200)
  assert.match(String(htmlContent.raw.headers.get('content-disposition')), /^attachment;/)
  assert.equal(htmlContent.body.raw, HTML)

  // Văn bản thường thì `?inline=1` được phép xem trước.
  const inline = await user.client.get(`/api/files/${json.body.file.id}/content?inline=1`)
  assert.equal(inline.status, 200)
  assert.match(String(inline.raw.headers.get('content-disposition')), /^inline; filename="so-do\.json"/)
  assert.deepEqual(inline.body, JSON.parse(JSON_DOC))
})
