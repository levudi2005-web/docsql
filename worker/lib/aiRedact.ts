/**
 * Kiểm soát dữ liệu ra (egress) trước khi gửi tới nhà cung cấp AI.
 *
 * Nguyên tắc: không dựa vào system prompt để bảo vệ bí mật. Mọi chuỗi có dạng
 * khoá / mật khẩu / cookie / JWT / private key đều bị thay bằng nhãn trước khi
 * rời Worker, và tổng độ dài bị chặn trên.
 */

const PATTERNS: Array<{ pattern: RegExp; replace: string }> = [
  // Private key của PEM (kể cả khoá RSA/EC/OpenSSH).
  { pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, replace: '[REDACTED_PRIVATE_KEY]' },
  // JWT ba phần.
  { pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, replace: '[REDACTED_JWT]' },
  // Bearer / Basic trong header.
  { pattern: /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi, replace: '$1 [REDACTED]' },
  // Khoá theo tiền tố quen thuộc (OpenAI/DeepSeek/Stripe/...).
  { pattern: /\b(?:sk|pk|rk|ghp|gho|xoxb|xoxp)[-_][A-Za-z0-9_-]{8,}/g, replace: '[REDACTED_KEY]' },
  // Cặp khoá = giá trị dạng bí mật.
  {
    pattern: /\b(password|passwd|pwd|secret|token|api[_-]?key|apikey|authorization|cookie|set-cookie|session|credential|private[_-]?key)\b(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]{4,})/gi,
    replace: '$1$2[REDACTED]',
  },
  // Câu lệnh tạo/đổi mật khẩu trong SQL.
  { pattern: /(IDENTIFIED\s+(?:WITH\s+\S+\s+)?BY\s+)('[^']*'|"[^"]*")/gi, replace: '$1[REDACTED]' },
]

/** Thay mọi giá trị giống bí mật trong một chuỗi. */
export function redactSecrets(text: string): string {
  let out = text
  for (const { pattern, replace } of PATTERNS) out = out.replace(pattern, replace)
  return out
}

/** Chuẩn hoá ngữ cảnh do người dùng gửi kèm: cắt dài rồi lọc bí mật. */
export function sanitizeAiInput(text: string, maxLength: number): string {
  if (!text) return ''
  return redactSecrets(text).slice(0, maxLength)
}

/** Danh sách thông điệp đã lọc bí mật, giữ đúng vai trò. */
export function sanitizeMessages<T extends { role: string; content: string }>(messages: T[]): T[] {
  return messages.map((message) => ({ ...message, content: sanitizeAiInput(message.content, 4_000) }))
}
