import { useCallback, useEffect, useState } from 'react'
import { AlertCircle, Unlink } from 'lucide-react'
import { ProviderIcon } from '../ProviderIcon'
import { useI18n } from '../../i18n'
import { api, formatTimestamp } from '../../lib/api'
import type { ProviderId } from '../../lib/library/oauth'
import { oauthErrorKey, oauthStartUrl, readOAuthError, clearOAuthErrorFromUrl, type OAuthProvider } from './OAuthButtons'

type LinkedIdentity = {
  provider: ProviderId
  email: string | null
  displayName: string | null
  linkedAt: number
  lastLoginAt: number | null
}

type IdentitiesResponse = { identities: LinkedIdentity[]; providers: OAuthProvider[] }

/**
 * Khối "Tài khoản đã liên kết" trong `/dashboard`: liệt kê nhà cung cấp đã gắn,
 * cho phép gắn thêm (`start?link=1`) hoặc bỏ liên kết (DELETE + CSRF).
 * Nhà cung cấp máy chủ chưa cấu hình thì chỉ hiện ghi chú, không có nút bấm.
 */
export function LinkedAccounts() {
  const { t } = useI18n()
  const [identities, setIdentities] = useState<LinkedIdentity[]>([])
  const [providers, setProviders] = useState<OAuthProvider[]>([])
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const load = useCallback(async () => {
    try {
      const result = await api.get<IdentitiesResponse>('/api/auth/oauth/identities')
      setIdentities(result.identities ?? [])
      setProviders(result.providers ?? [])
      setError('')
    } catch {
      setError(t('auth.oauth.loadFailed'))
    } finally {
      setLoaded(true)
    }
  }, [t])

  useEffect(() => {
    void load()
    const code = readOAuthError()
    if (code) {
      setError(t(oauthErrorKey(code)))
      clearOAuthErrorFromUrl()
    }
  }, [load, t])

  const unlink = async (identity: LinkedIdentity) => {
    const provider = providers.find((item) => item.id === identity.provider)
    setBusy(identity.provider)
    setError('')
    try {
      await api.delete(`/api/auth/oauth/identities/${identity.provider}`, 'user')
      setNotice(t('auth.oauth.unlinked', { provider: provider?.label ?? identity.provider }))
      await load()
    } catch {
      setError(t('auth.oauth.linkFailed'))
    } finally {
      setBusy('')
    }
  }

  const linked = new Map(identities.map((identity) => [identity.provider, identity]))
  const available = providers.filter((provider) => provider.configured && !linked.has(provider.id))

  if (!loaded) return null
  if (providers.length === 0 && identities.length === 0) return null

  return (
    <section className="oauth-panel" aria-label={t('auth.oauth.linkedTitle')}>
      <header className="oauth-panel-head">
        <h2>{t('auth.oauth.linkedTitle')}</h2>
        <p>{t('auth.oauth.linkedSub')}</p>
      </header>

      {error && <p className="auth-alert auth-alert-error" role="alert"><AlertCircle size={16} /><span>{error}</span></p>}
      {notice && <p className="auth-alert auth-alert-success" role="status"><AlertCircle size={16} /><span>{notice}</span></p>}

      {identities.length === 0
        ? <p className="oauth-panel-empty">{t('auth.oauth.none')}</p>
        : (
          <ul className="oauth-linked-list">
            {identities.map((identity) => {
              const provider = providers.find((item) => item.id === identity.provider)
              return (
                <li key={identity.provider} className="oauth-linked-item">
                  <ProviderIcon id={identity.provider} size={16} />
                  <div className="oauth-linked-copy">
                    <strong>{provider?.label ?? identity.provider}</strong>
                    <span>{identity.email ?? identity.displayName ?? '—'}</span>
                    <span className="oauth-linked-meta">
                      {t('auth.oauth.linked', { time: formatTimestamp(identity.linkedAt) })}
                      {identity.lastLoginAt ? ` · ${t('auth.oauth.lastLogin', { time: formatTimestamp(identity.lastLoginAt) })}` : ''}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="adm-btn is-ghost is-sm"
                    disabled={busy === identity.provider}
                    onClick={() => void unlink(identity)}
                  >
                    <Unlink size={13} />{t('auth.oauth.unlink')}
                  </button>
                </li>
              )
            })}
          </ul>
        )}

      {available.length > 0 && (
        <div className="oauth-link-row">
          {available.map((provider) => (
            <button
              key={provider.id}
              type="button"
              className="oauth-button"
              onClick={() => { window.location.assign(oauthStartUrl(provider.id, { link: true, redirect: '/dashboard' })) }}
            >
              <ProviderIcon id={provider.id} />
              <span>{t('auth.oauth.link', { provider: provider.label })}</span>
            </button>
          ))}
        </div>
      )}

      {providers.every((provider) => !provider.configured) && (
        <p className="oauth-note">{t('auth.oauth.notConfigured')}</p>
      )}
    </section>
  )
}
