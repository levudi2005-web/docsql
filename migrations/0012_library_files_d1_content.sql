-- ============================================================================
-- SQL Studio — 0012 Kho SQL lưu nội dung ngay trong D1 (bỏ Cloudflare R2)
--
-- Trước đây `library_files` chỉ giữ metadata, còn nội dung tệp nằm ở R2 theo
-- khoá `files/<ownerId>/<id>.<ext>`. R2 phải bật thẻ thanh toán mới dùng được,
-- nên toàn bộ Kho SQL chuyển sang D1:
--   * thêm cột `content TEXT` — nội dung văn bản (UTF-8) của tệp;
--   * nới CHECK `format` để nhận các định dạng văn bản nhỏ
--     (`sql`, `txt`, `json`, `csv`, `md`, `html`); `png`/`pdf` chỉ còn trong dữ
--     liệu cũ — ứng dụng không nhận tệp nhị phân mới nữa;
--   * bỏ cột `storage_key` vì không còn đối tượng ngoài D1 để trỏ tới.
--
-- Dữ liệu cũ KHÔNG bị xoá: mọi dòng được chép nguyên sang bảng mới, chỉ cột
-- `content` là NULL (nội dung của các dòng đó vốn nằm ở R2 và không lấy lại
-- được khi không dùng R2). API trả `file_content_missing` cho những dòng này
-- thay vì giả vờ thành công.
--
-- SQLite không sửa được CHECK và không DROP được cột có ràng buộc, nên bảng
-- được dựng lại theo cách an toàn: tạo bảng mới → chép dữ liệu → xoá bảng cũ →
-- đổi tên.
--
-- `ai_message_attachments.file_id` trỏ tới `library_files(id)` với ON DELETE SET
-- NULL (xem 0007), và D1 luôn bật `foreign_keys`. Vì vậy `DROP TABLE
-- library_files` sẽ kích hoạt ON DELETE SET NULL trên MỌI bảng còn trỏ tới nó —
-- kể cả bảng mới dựng lại. Nếu chép tệp đính kèm thẳng vào bảng có khoá ngoại
-- rồi mới xoá `library_files`, toàn bộ liên kết `file_id` sẽ thành NULL. Vì thế
-- tệp đính kèm được chép sang bảng tạm KHÔNG có khoá ngoại, xoá bảng cũ, rồi
-- mới tạo bảng đích đầy đủ ràng buộc và chép lại từ bảng tạm.
-- ============================================================================

CREATE TABLE library_files_d1 (
  id          TEXT PRIMARY KEY,
  owner_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  format      TEXT NOT NULL CHECK (format IN ('sql', 'txt', 'json', 'csv', 'md', 'html', 'png', 'pdf')),
  mime        TEXT NOT NULL,
  size_bytes  INTEGER NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
  content     TEXT,
  source      TEXT,
  preview     TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

INSERT INTO library_files_d1
  (id, owner_id, name, format, mime, size_bytes, content, source, preview, created_at, updated_at)
SELECT id, owner_id, name, format, mime, size_bytes, NULL, source, preview, created_at, updated_at
FROM library_files;

-- Bảng tạm không ràng buộc: giữ nguyên `file_id` khi `library_files` bị xoá.
CREATE TABLE ai_message_attachments_stage (
  id         TEXT PRIMARY KEY,
  message_id INTEGER NOT NULL,
  file_id    TEXT,
  kind       TEXT NOT NULL,
  name       TEXT NOT NULL,
  mime       TEXT,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

INSERT INTO ai_message_attachments_stage
  (id, message_id, file_id, kind, name, mime, size_bytes, created_at)
SELECT id, message_id, file_id, kind, name, mime, size_bytes, created_at
FROM ai_message_attachments;

DROP TABLE ai_message_attachments;
DROP TABLE library_files;

ALTER TABLE library_files_d1 RENAME TO library_files;

-- Bảng đích với đủ ràng buộc, chép lại từ bảng tạm (lúc này `library_files`
-- đã là bảng mới nên không còn câu DROP nào kích hoạt ON DELETE SET NULL).
CREATE TABLE ai_message_attachments (
  id         TEXT PRIMARY KEY,
  message_id INTEGER NOT NULL REFERENCES ai_messages (id) ON DELETE CASCADE,
  file_id    TEXT REFERENCES library_files (id) ON DELETE SET NULL,
  kind       TEXT NOT NULL DEFAULT 'text'
             CHECK (kind IN ('text', 'sql', 'json', 'image', 'other')),
  name       TEXT NOT NULL CHECK (LENGTH(TRIM(name)) BETWEEN 1 AND 200),
  mime       TEXT,
  size_bytes INTEGER NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
  created_at INTEGER NOT NULL
);

INSERT INTO ai_message_attachments
  (id, message_id, file_id, kind, name, mime, size_bytes, created_at)
SELECT id, message_id, file_id, kind, name, mime, size_bytes, created_at
FROM ai_message_attachments_stage;

DROP TABLE ai_message_attachments_stage;

CREATE INDEX IF NOT EXISTS idx_library_files_owner ON library_files (owner_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_library_files_name  ON library_files (owner_id, name);
CREATE INDEX IF NOT EXISTS idx_ai_attachments_message ON ai_message_attachments (message_id);
CREATE INDEX IF NOT EXISTS idx_ai_attachments_file ON ai_message_attachments (file_id);
