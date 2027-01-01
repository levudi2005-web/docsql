import type { AuditInput, Env } from '../types.ts'
import { nowSeconds } from './http.ts'

/** Bí mật không bao giờ được ghi vào audit log, kể cả khi lọt vào metadata. */
const SECRET_KEY_PATTERN = /(secret|password|passwd|token|hash|pepper|recovery|credential)/i

export function redactMetadata(metadata: Record<string, unknown> | null | undefined): string | null {
  if (!metadata) return null
  const safe: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(metadata)) {
    if (SECRET_KEY_PATTERN.test(key)) continue
    if (typeof value === 'string') safe[key] = value.slice(0, 200)
    else if (typeof value === 'number' || typeof value === 'boolean' || value === null) safe[key] = value
    else if (Array.isArray(value)) safe[key] = value.filter((item) => typeof item === 'string').slice(0, 20)
    else if (typeof value === 'object') safe[key] = redactMetadata(value as Record<string, unknown>)
  }
  return JSON.stringify(safe)
}

/** Ghi audit log. Không bao giờ ném lỗi ra ngoài để không làm gãy luồng chính. */
export async function writeAudit(env: Env, input: AuditInput): Promise<void> {
  try {
    await env.DB.prepare(
      'INSERT INTO audit_logs (created_at, actor_type, actor_id, actor_email, actor_role, category, action, severity, '
      + 'level, target_type, target_id, ip, user_agent, metadata, request_id) '
      + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(
      nowSeconds(),
      input.actorType,
      input.actorId ?? null,
      input.actorEmail ?? null,
      input.actorRole ?? null,
      input.category,
      input.action,
      input.severity ?? 'info',
      levelFor(input),
      input.targetType ?? null,
      input.targetId ?? null,
      input.ip ?? null,
      input.userAgent ? input.userAgent.slice(0, 200) : null,
      redactMetadata(input.metadata),
      input.requestId ? input.requestId.slice(0, 64) : null,
    ).run()
  } catch {
    // Audit là kênh quan sát, không phải điều kiện thành công của nghiệp vụ.
  }
}

/**
 * Ghi audit log kèm `request_id` của yêu cầu HTTP hiện tại để nối sự kiện với
 * dòng `api_request_logs` tương ứng. Mọi route dùng hàm này thay cho `writeAudit`.
 */
export async function auditEvent(
  ctx: { env: Env; requestId?: string },
  input: AuditInput,
): Promise<void> {
  return writeAudit(ctx.env, { ...input, requestId: input.requestId ?? ctx.requestId ?? null })
}

/**
 * Mức của Logs hệ thống: SECURITY cho mọi sự kiện bảo mật, ERROR cho lỗi hệ thống,
 * còn lại suy ra từ severity để log cũ (trước migration 0002) vẫn phân loại đúng.
 */
export function levelFor(input: AuditInput): string {
  if (input.level) return input.level
  if (input.category === 'security') return 'SECURITY'
  if (input.category === 'system') return input.severity === 'critical' ? 'CRITICAL' : 'ERROR'
  if (input.severity === 'critical') return 'CRITICAL'
  if (input.severity === 'warning') return 'WARNING'
  return 'INFO'
}
