import { ApiError } from '../lib/api'
import type { TranslationKey } from '../i18n'

const CODE_KEYS: Record<string, TranslationKey> = {
  invalid_credentials: 'auth.err.invalid_credentials',
  email_taken: 'auth.err.email_taken',
  locked: 'auth.err.locked',
  rate_limited: 'auth.err.locked',
  forbidden: 'auth.err.forbidden',
  unauthenticated: 'auth.err.unauthenticated',
  network_error: 'auth.err.network_error',
  api_unavailable: 'auth.err.api_unavailable',
  step_up_required: 'auth.err.stepUpRequired',
  csrf_failed: 'auth.err.csrf',
  secret_not_configured: 'auth.err.secretNotConfigured',
  ai_disabled: 'auth.err.aiDisabled',
  ai_limit_exceeded: 'auth.err.aiLimited',
  ai_not_configured: 'auth.err.aiNotConfigured',
  upstream_error: 'auth.err.upstreamError',
  conflict: 'auth.err.conflict',
  bad_request: 'auth.err.badRequest',
  not_found: 'auth.err.notFound',
}

const MESSAGE_KEYS: Record<string, TranslationKey> = {
  password_too_short: 'auth.err.passwordTooShort',
  password_too_weak: 'auth.err.passwordTooWeak',
  invalid_email: 'auth.err.invalidEmail',
  account_suspended: 'auth.err.suspended',
  admin_login_disabled: 'auth.err.adminDisabled',
  too_many_attempts: 'auth.err.locked',
  recovery_details_incorrect: 'auth.err.recoveryIncorrect',
  reason_required: 'auth.err.reasonRequired',
  confirm_project_name: 'auth.err.badRequest',
  unlock_project_first: 'auth.err.conflict',
  provider_key_missing: 'auth.err.conflict',
  ai_not_ready: 'auth.err.conflict',
  ai_key_encryption_missing: 'auth.err.secretNotConfigured',
  key_revoked: 'auth.err.conflict',
  /* Trùng mã lỗi với một số thông điệp cụ thể của API quản trị. */
  permission_denied: 'auth.err.forbidden',
  cannot_manage_this_account: 'auth.err.forbidden',
}

/**
 * Đổi lỗi API thành khoá i18n. Không bao giờ hiển thị thông điệp thô từ server
 * để tránh lộ chi tiết nội bộ (email tồn tại hay không, khoá đúng bước nào sai…).
 */
export function authErrorKey(error: unknown): TranslationKey {
  if (!(error instanceof ApiError)) return 'auth.err.generic'
  const byMessage = MESSAGE_KEYS[error.message]
  if (byMessage) return byMessage
  return CODE_KEYS[error.code] ?? 'auth.err.generic'
}

export function retrySeconds(error: unknown): number {
  return error instanceof ApiError && error.retryAfter ? Math.ceil(error.retryAfter) : 0
}
