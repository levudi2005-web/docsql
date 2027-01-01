import test from 'node:test'
import assert from 'node:assert/strict'
import { createSuite, registerUser } from './helpers.ts'
import { FakeR2 } from './d1-sqlite.ts'
import type { Env } from '../worker/types.ts'

const HTML = new TextEncoder().encode('<!doctype html><html><body><h1>Báo cáo</h1><p>12 bản ghi</p></body></html>')
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
const PDF = new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n')

/** Bộ test có R2 giả lập để lưu tệp xuất thật (upload → R2 → tải lại). */
function suiteWithR2() {
  const r2 = new FakeR2()
  const suite = createSuite({ R2: r2 as unknown as Env['R2'] })
  return { ...suite, r2 }
}

async function userIdOf(env: Env, email: string): Promise<string> {
  const row = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first<{ id: string }>()
  assert.ok(row?.id, `không tìm thấy người dùng ${email}`)
  return String(row?.id)
}

function upload(
  client: { upload: (path: string, body: BodyInit, headers?: Record<string, string>) => Promise<any> },
  format: string,
  name: string,
  body: Uint8Array,
) {
  const query = `?format=${encodeURIComponent(format)}&name=${encodeURIComponent(name)}`
  return client.upload(`/api/files${query}`, body as unknown as BodyInit, { 'content-type': 'application/octet-stream' })
}

test('FIL 1. Lưu tệp HTML/PNG/PDF rồi tải lại đúng nội dung và đúng header an toàn', async () => {
  const { env, r2 } = suiteWithR2()
  const user = await registerUser(env, 'files-user@example.com')

  const html = await upload(user.client, 'html', 'Báo cáo đơn hàng', HTML)
  assert.equal(html.status, 201, JSON.stringify(html.body))
  const fileId = String(html.body.file.id)
  assert.match(fileId, /^fil_/)
  assert.equal(html.body.file.format, 'html')
  assert.equal(html.body.file.mime, 'text/html; charset=utf-8')
  assert.equal(html.body.file.sizeBytes, HTML.byteLength)
  assert.equal(html.body.file.name, 'Báo cáo đơn hàng.html')
  assert.equal(html.body.file.contentUrl, `/api/files/${fileId}/content`)
  assert.match(String(html.body.file.preview), /Báo cáo/)
  assert.ok(!String(html.body.file.preview).includes('<h1>'), 'preview chỉ là chữ, không phải HTML')

  const png = await upload(user.client, 'png', 'erd.png', PNG)
  assert.equal(png.status, 201, JSON.stringify(png.body))
  assert.equal(png.body.file.mime, 'image/png')

  const pdf = await upload(user.client, 'pdf', 'bao-cao', PDF)
  assert.equal(pdf.status, 201, JSON.stringify(pdf.body))
  assert.equal(pdf.body.file.name, 'bao-cao.pdf')

  assert.equal(r2.size(), 3, 'nội dung nằm ở R2, không nhúng vào D1')

  const content = await user.client.get(`/api/files/${fileId}/content?inline=1`)
  assert.equal(content.status, 200)
  assert.equal(content.raw.headers.get('content-type'), 'text/html; charset=utf-8')
  assert.equal(content.raw.headers.get('x-content-type-options'), 'nosniff')
  assert.match(String(content.raw.headers.get('content-security-policy')), /sandbox/)
  // HTML không bao giờ được mở inline (chỉ tải xuống) để tránh XSS.
  assert.match(String(content.raw.headers.get('content-disposition')), /^attachment;/)
  assert.equal(content.body.raw, new TextDecoder().decode(HTML))

  const pngContent = await user.client.get(`/api/files/${png.body.file.id}/content?inline=1`)
  assert.equal(pngContent.status, 200)
  assert.match(String(pngContent.raw.headers.get('content-disposition')), /^inline; filename="erd\.png"/)
})

test('FIL 2. Danh sách, tìm kiếm, lọc định dạng và hạn mức hiển thị đúng', async () => {
  const { env } = suiteWithR2()
  const user = await registerUser(env, 'files-list@example.com')

  await upload(user.client, 'html', 'Đơn hàng tháng 1', HTML)
  await upload(user.client, 'pdf', 'Đơn hàng tháng 2', PDF)
  await upload(user.client, 'png', 'Sơ đồ ERD', PNG)

  const all = await user.client.get('/api/files')
  assert.equal(all.status, 200)
  assert.equal(all.body.total, 3)
  assert.equal(all.body.files.length, 3)
  assert.equal(all.body.quota.used, 3)
  assert.equal(all.body.quota.max, 200)
  assert.equal(all.body.storageAvailable, true)

  const byQuery = await user.client.get(`/api/files?q=${encodeURIComponent('Đơn hàng')}`)
  assert.equal(byQuery.body.total, 2)

  const byFormat = await user.client.get('/api/files?format=pdf')
  assert.equal(byFormat.body.total, 1)
  assert.equal(byFormat.body.files[0].format, 'pdf')

  const paged = await user.client.get('/api/files?limit=2&offset=2')
  assert.equal(paged.body.files.length, 1)
  assert.equal(paged.body.total, 3)

  // Ký tự đại diện của LIKE không được biến thành truy vấn quét toàn bộ.
  const wildcard = await user.client.get('/api/files?q=%25')
  assert.equal(wildcard.body.total, 0)
})

test('FIL 3. Tệp của mỗi người dùng được cô lập hoàn toàn', async () => {
  const { env, r2 } = suiteWithR2()
  const alice = await registerUser(env, 'alice-files@example.com')
  const bob = await registerUser(env, 'bob-files@example.com')

  const uploaded = await upload(alice.client, 'html', 'Của Alice', HTML)
  assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body))
  const fileId = String(uploaded.body.file.id)

  assert.equal((await bob.client.get('/api/files')).body.total, 0)
  assert.equal((await bob.client.get(`/api/files/${fileId}/content`)).status, 404)
  assert.equal((await bob.client.patch(`/api/files/${fileId}`, { name: 'chiếm đoạt' })).status, 404)
  assert.equal((await bob.client.delete(`/api/files/${fileId}`)).status, 404)
  assert.equal((await bob.client.get('/api/files')).body.quota.used, 0)

  // Tệp của Alice vẫn nguyên vẹn sau các lượt gọi trên.
  const still = await alice.client.get(`/api/files/${fileId}/content`)
  assert.equal(still.status, 200)
  assert.equal((await alice.client.get('/api/files')).body.files[0].name, 'Của Alice.html')
  assert.equal(r2.size(), 1)
})

test('FIL 4. Từ chối tệp rỗng, quá lớn, sai định dạng hoặc sai chữ ký', async () => {
  const { env, r2 } = suiteWithR2()
  const user = await registerUser(env, 'files-invalid@example.com')

  const empty = await upload(user.client, 'html', 'rong', new Uint8Array(0))
  assert.equal(empty.status, 400)
  assert.equal(empty.body.error.message, 'empty_file')

  const badFormat = await upload(user.client, 'exe', 'doc.exe', HTML)
  assert.equal(badFormat.status, 400)
  assert.equal(badFormat.body.error.message, 'format_invalid')

  // Khai là PDF nhưng nội dung là HTML.
  const mismatch = await upload(user.client, 'pdf', 'gia-mao.pdf', HTML)
  assert.equal(mismatch.status, 400)
  assert.equal(mismatch.body.error.message, 'file_signature_mismatch')

  // Khai là PNG nhưng nội dung là PDF.
  const mismatchPng = await upload(user.client, 'png', 'gia-mao.png', PDF)
  assert.equal(mismatchPng.status, 400)
  assert.equal(mismatchPng.body.error.message, 'file_signature_mismatch')

  // HTML vượt 2MB bị chặn.
  const big = new Uint8Array(2_000_001)
  big.set(HTML.subarray(0, 64))
  const tooLarge = await upload(user.client, 'html', 'qua-lon', big)
  assert.equal(tooLarge.status, 413)
  assert.equal(tooLarge.body.error.message, 'file_too_large')

  assert.equal(r2.size(), 0, 'không có gì được ghi vào R2 khi bị từ chối')
  assert.equal((await user.client.get('/api/files')).body.total, 0)
  const auditSaved = await env.DB.prepare("SELECT COUNT(*) AS total FROM audit_logs WHERE action = 'file.saved'")
    .first<{ total: number }>()
  assert.equal(Number(auditSaved?.total), 0)
})

test('FIL 5. Vượt 200 tệp thì tệp cũ nhất của chính người dùng bị thay thế', async () => {
  const { env, r2 } = suiteWithR2()
  const user = await registerUser(env, 'files-quota@example.com')
  const other = await registerUser(env, 'files-quota-other@example.com')
  const ownerId = await userIdOf(env, 'files-quota@example.com')
  const otherId = await userIdOf(env, 'files-quota-other@example.com')

  const insert = (id: string, owner: string, name: string, updatedAt: number) =>
    env.DB.prepare(
      'INSERT INTO library_files (id, owner_id, name, format, mime, size_bytes, storage_key, created_at, updated_at) '
      + "VALUES (?, ?, ?, 'html', 'text/html; charset=utf-8', 10, ?, ?, ?)",
    ).bind(id, owner, name, `files/${owner}/${id}.html`, updatedAt, updatedAt).run()

  // 200 tệp của người dùng này (tệp cũ nhất là fil_old_000) + 1 tệp của người khác.
  for (let i = 0; i < 200; i += 1) {
    const id = `fil_seed_${String(i).padStart(3, '0')}`
    await insert(id, ownerId, `tệp ${i}.html`, 1_000 + i)
  }
  await insert('fil_other_keep', otherId, 'của người khác.html', 5)
  await r2.put(`files/${ownerId}/fil_seed_000.html`, HTML)

  const uploaded = await upload(user.client, 'html', 'tệp mới nhất', HTML)
  assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body))

  const list = await user.client.get('/api/files')
  assert.equal(list.body.total, 200, 'luôn giữ tối đa 200 tệp mỗi người')
  assert.equal(list.body.quota.used, 200)

  const evicted = await env.DB.prepare('SELECT id FROM library_files WHERE id = ?')
    .bind('fil_seed_000').first<{ id: string }>()
  assert.equal(evicted, null, 'tệp cũ nhất của tôi đã bị xoá')
  assert.equal(r2.keys().includes(`files/${ownerId}/fil_seed_000.html`), false, 'đối tượng R2 cũng bị xoá')

  // Tệp của người dùng khác không bị đụng tới.
  const otherKept = await other.client.get('/api/files')
  assert.equal(otherKept.body.total, 1)
  assert.equal(otherKept.body.files[0].id, 'fil_other_keep')
  assert.equal((await other.client.get('/api/files')).body.quota.used, 1)
})

test('FIL 6. Chưa gắn R2 ⇒ upload trả 503 rõ ràng, kho vẫn xem được danh sách', async () => {
  const { env } = createSuite()
  const user = await registerUser(env, 'files-no-r2@example.com')

  const blocked = await upload(user.client, 'html', 'khong-luu-duoc', HTML)
  assert.equal(blocked.status, 503)
  assert.equal(blocked.body.error.code, 'storage_unavailable')
  assert.equal(blocked.body.error.message, 'r2_not_bound')

  const list = await user.client.get('/api/files')
  assert.equal(list.status, 200)
  assert.equal(list.body.storageAvailable, false)
  assert.equal(list.body.files.length, 0)
})

test('FIL 7. Đổi tên và xoá tệp cập nhật cả D1 lẫn R2 và ghi audit', async () => {
  const { env, r2 } = suiteWithR2()
  const user = await registerUser(env, 'files-rename@example.com')

  const uploaded = await upload(user.client, 'pdf', 'bao-cao-cu', PDF)
  assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body))
  const fileId = String(uploaded.body.file.id)
  const storageKey = `files/${await userIdOf(env, 'files-rename@example.com')}/${fileId}.pdf`
  assert.ok(r2.keys().includes(storageKey), 'đã ghi nội dung vào R2')

  const empty = await user.client.patch(`/api/files/${fileId}`, { name: '   ' })
  assert.equal(empty.status, 400)
  assert.equal(empty.body.error.message, 'name_required')

  const renamed = await user.client.patch(`/api/files/${fileId}`, { name: 'Báo cáo quý 4' })
  assert.equal(renamed.status, 200)
  assert.equal(renamed.body.file.name, 'Báo cáo quý 4.pdf')

  // Ký tự đường dẫn bị loại bỏ, đuôi tệp vẫn đúng định dạng.
  const sanitized = await user.client.patch(`/api/files/${fileId}`, { name: '../etc/passwd' })
  assert.equal(sanitized.status, 200)
  assert.ok(!String(sanitized.body.file.name).includes('/'))
  assert.match(String(sanitized.body.file.name), /\.pdf$/)

  const removed = await user.client.delete(`/api/files/${fileId}`)
  assert.equal(removed.status, 200)
  assert.equal((await user.client.get(`/api/files/${fileId}/content`)).status, 404)
  assert.equal((await user.client.get('/api/files')).body.total, 0)
  assert.equal(r2.keys().includes(storageKey), false, 'xoá tệp cũng xoá đối tượng R2')

  const audit = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM audit_logs WHERE action = 'file.deleted' AND target_id = ?",
  ).bind(fileId).first<{ total: number }>()
  assert.equal(Number(audit?.total), 1)
})
