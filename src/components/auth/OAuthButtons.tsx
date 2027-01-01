import { useEffect, useState } from 'react'
import { AlertCircle, LoaderCircle } from 'lucide-react'
import { ProviderIcon } from '../ProviderIcon'
import { useI18n, type TranslationKey } from '../../i18n'
import { api } from '../../lib/api'
import type { ProviderId } from '../../lib/library/oauth'

/** Một nhà cung cấp OAuth kèm cờ cho biết máy chủ đã có client id/secret hay chưa. */
export type OAuthProvider = { id: ProviderId; label: string; configured: boolean }
type ProvidersResponse = { providers: OAuthProvider[]; anyConfigured: boolean; note?: string }

/**
 * Dịch `?oauth_error=<mã>` do worker chuyển về sau khi callback thất bại.
 * Mã lạ đều rơi về thông báo chung để không lộ chi tiết nội bộ.
 */
export function oauthErrorKey(code: string): TranslationKey {
  switch (code) {
    case 'provider_denied':
      return 'auth.oauth.denied'
    case 'email_unverified':
      return 'auth.oauth.unverified'
    case 'identity_taken':
      return 'auth.oauth.identityTaken'
    case 'account_suspended':
      return 'auth.oauth.suspended'
    case 'not_configured':
      return 'auth.oauth.notConfigured'
    case 'login_required':
    case 'state_mismatch':
    case 'state_expired':
    case 'session_mismatch':
    case 'token_exchange_failed':
    case 'profile_unavailable':
      return 'auth.oauth.error'
    default:
      return 'auth.oauth.error'
  }
}

/** Đọc `?oauth_error=` trên URL hiện tại (một lần, khi trang vừa nạp). */
export function readOAuthError(): string {
  if (typeof window === 'undefined') return ''
  return new URLSearchParams(window.location.search).get('oauth_error') ?? ''
}

/** Xoá `?oauth_error=` khỏi URL để thông báo không dính lại khi tải lại trang. */
export function clearOAuthErrorFromUrl() {
  if (typeof window === 'undefined') return
  const url = new URL(window.location.href)
  if (!url.searchParams.has('oauth_error')) return
  url.searchParams.delete('oauth_error')
  window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`)
}

/** URL bắt đầu luồng OAuth; `link=1` dùng khi đã đăng nhập và muốn gắn thêm nhà cung cấp. */
export function oauthStartUrl(provider: ProviderId, options: { link?: boolean; redirect?: string } = {}) {
  const params = new URLSearchParams()
  if (options.redirect) params.set('redirect', options.redirect)
  if (options.link) params.set('link', '1')
  const query = params.toString()
  return `/api/auth/oauth/${provider}/start${query ? `?${query}` : ''}`
}

type OAuthButtonsProps = {
  /** Điều hướng về đâu sau khi đăng nhập xong. */
  redirect?: string
  /** Hiện thông báo lỗi đọc từ `?oauth_error=`. */
  showUrlError?: boolean
}

/**
 * Nút "Tiếp tục với Google/Facebook/Discord/GitHub" cho trang đăng nhập và
 * đăng ký. Danh sách nhà cung cấp lấy từ máy chủ, nhà cung cấp nào chưa có
 * client id/secret thì bị vô hiệu hoá kèm ghi chú — không bấm được vào ngõ cụt.
 */
export function OAuthButtons({ redirect = '/dashboard', showUrlError = true }: OAuthButtonsProps) {
  const { t } = useI18n()
  const [providers, setProviders] = useState<OAuthProvider[]>([])
  const [loadError, setLoadError] = useState('')
  const [loading, setLoading] = useState(true)
  const [urlError] = useState(() => (showUrlError ? readOAuthError() : ''))

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const result = await api.get<ProvidersResponse>('/api/auth/oauth/providers')
        if (cancelled) return
        setProviders(result.providers ?? [])
      } catch {
        if (!cancelled) setLoadError(t('auth.oauth.loadFailed'))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [t])

  useEffect(() => {
    if (urlError) clearOAuthErrorFromUrl()
  }, [urlError])

  if (loading) {
    return (
      <p className="oauth-loading" role="status">
        <LoaderCircle size={14} className="spin" /> {t('auth.oauth.or')}
      </p>
    )
  }
  if (providers.length === 0) return null

  const anyConfigured = providers.some((provider) => provider.configured)

  return (
    <div className="oauth-block">
      {urlError && (
        <p className="auth-alert auth-alert-error" role="alert">
          <AlertCircle size={16} />
          <span>{t(oauthErrorKey(urlError))}</span>
        </p>
      )}
      {loadError && (
        <p className="auth-alert auth-alert-warning" role="status">
          <AlertCircle size={16} />
          <span>{loadError}</span>
        </p>
      )}

      <div className="oauth-divider" aria-hidden="true"><span>{t('auth.oauth.or')}</span></div>

      <div className="oauth-buttons">
        {providers.map((provider) => (
          <button
            key={provider.id}
            type="button"
            className="oauth-button"
            disabled={!provider.configured}
            title={provider.configured ? t('auth.oauth.continue', { provider: provider.label }) : t('auth.oauth.notConfigured')}
            onClick={() => { window.location.assign(oauthStartUrl(provider.id, { redirect })) }}
          >
            <ProviderIcon id={provider.id} />
            <span>{t('auth.oauth.continue', { provider: provider.label })}</span>
          </button>
        ))}
      </div>

      {!anyConfigured && <p className="oauth-note">{t('auth.oauth.notConfigured')}</p>}
    </div>
  )
}
