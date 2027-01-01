import type { Env } from '../types.ts'
import { bytesToBase64 } from './crypto.ts'
import { nowSeconds } from './http.ts'

/**
 * Cấu hình OAuth cho bốn nhà cung cấp phổ biến.
 *
 * Mã nguồn ở đây là phần chuẩn bị kết nối: khi chưa có client id/secret thật,
 * provider được coi là CHƯA cấu hình, nút đăng nhập bị ẩn và API trả
 * `not_configured` — không có credential giả nào được tạo ra.
 */

export type OAuthProviderId = 'google' | 'facebook' | 'github' | 'discord'

export type OAuthProviderInfo = {
  id: OAuthProviderId
  label: string
  authorizeUrl: string
  tokenUrl: string
  scope: string
  /** PKCE S256; Facebook không hỗ trợ PKCE nên chỉ dùng state. */
  usesPkce: boolean
  clientIdKey: keyof Env
  clientSecretKey: keyof Env
}

export const OAUTH_PROVIDERS: OAuthProviderInfo[] = [
  {
    id: 'google',
    label: 'Google',
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    scope: 'openid email profile',
    usesPkce: true,
    clientIdKey: 'GOOGLE_CLIENT_ID',
    clientSecretKey: 'GOOGLE_CLIENT_SECRET',
  },
  {
    id: 'github',
    label: 'GitHub',
    authorizeUrl: 'https://github.com/login/oauth/authorize',
    tokenUrl: 'https://github.com/login/oauth/access_token',
    scope: 'read:user user:email',
    usesPkce: true,
    clientIdKey: 'GITHUB_CLIENT_ID',
    clientSecretKey: 'GITHUB_CLIENT_SECRET',
  },
  {
    id: 'discord',
    label: 'Discord',
    authorizeUrl: 'https://discord.com/api/oauth2/authorize',
    tokenUrl: 'https://discord.com/api/oauth2/token',
    scope: 'identify email',
    usesPkce: true,
    clientIdKey: 'DISCORD_CLIENT_ID',
    clientSecretKey: 'DISCORD_CLIENT_SECRET',
  },
  {
    id: 'facebook',
    label: 'Facebook',
    authorizeUrl: 'https://www.facebook.com/v19.0/dialog/oauth',
    tokenUrl: 'https://graph.facebook.com/v19.0/oauth/access_token',
    scope: 'email public_profile',
    usesPkce: false,
    clientIdKey: 'FACEBOOK_CLIENT_ID',
    clientSecretKey: 'FACEBOOK_CLIENT_SECRET',
  },
]

export function oauthProvider(id: string): OAuthProviderInfo | null {
  return OAUTH_PROVIDERS.find((item) => item.id === id) ?? null
}

export type OAuthCredentials = { clientId: string; clientSecret: string }

/** Chỉ coi là đã cấu hình khi có ĐỦ cả client id lẫn client secret. */
export function oauthCredentials(env: Env, info: OAuthProviderInfo): OAuthCredentials | null {
  const clientId = String(env[info.clientIdKey] ?? '').trim()
  const clientSecret = String(env[info.clientSecretKey] ?? '').trim()
  if (!clientId || !clientSecret) return null
  return { clientId, clientSecret }
}

export function listOAuthProviders(env: Env): Array<{ id: OAuthProviderId; label: string; configured: boolean }> {
  return OAUTH_PROVIDERS.map((info) => ({
    id: info.id,
    label: info.label,
    configured: Boolean(oauthCredentials(env, info)),
  }))
}

/** base64url(SHA-256(verifier)) cho PKCE S256. */
export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return bytesToBase64(new Uint8Array(digest)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function oauthRedirectUri(env: Env, url: URL, info: OAuthProviderInfo): string {
  const base = String(env.OAUTH_REDIRECT_BASE ?? '').replace(/\/+$/, '') || url.origin
  return `${base}/api/auth/oauth/${info.id}/callback`
}

export function buildAuthorizeUrl(
  info: OAuthProviderInfo,
  credentials: OAuthCredentials,
  options: { redirectUri: string; state: string; codeChallenge?: string },
): string {
  const target = new URL(info.authorizeUrl)
  target.searchParams.set('client_id', credentials.clientId)
  target.searchParams.set('redirect_uri', options.redirectUri)
  target.searchParams.set('response_type', 'code')
  target.searchParams.set('scope', info.scope)
  target.searchParams.set('state', options.state)
  if (info.usesPkce && options.codeChallenge) {
    target.searchParams.set('code_challenge', options.codeChallenge)
    target.searchParams.set('code_challenge_method', 'S256')
  }
  return target.toString()
}

export const OAUTH_STATE_TTL_SECONDS = 600
export const OAUTH_STATE_COOKIE = 'docsql_oauth_state'

export function oauthExpiry(now = nowSeconds()): number {
  return now + OAUTH_STATE_TTL_SECONDS
}

type TokenPayload = { access_token?: string; error?: string; error_description?: string }

/** Đổi authorization code lấy access token. Không log mã hay token. */
export async function exchangeOAuthCode(
  info: OAuthProviderInfo,
  credentials: OAuthCredentials,
  options: { code: string; redirectUri: string; codeVerifier?: string },
): Promise<string | null> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: options.code,
    redirect_uri: options.redirectUri,
    client_id: credentials.clientId,
    client_secret: credentials.clientSecret,
  })
  if (info.usesPkce && options.codeVerifier) body.set('code_verifier', options.codeVerifier)

  try {
    const response = await fetch(info.tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body,
    })
    if (!response.ok) return null
    const data = (await response.json()) as TokenPayload
    return typeof data.access_token === 'string' && data.access_token ? data.access_token : null
  } catch {
    return null
  }
}

export type OAuthProfile = {
  accountId: string
  email: string | null
  emailVerified: boolean
  displayName: string
}

async function getJson<T>(url: string, accessToken: string): Promise<T | null> {
  try {
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json', 'user-agent': 'docsql-sql-studio' },
    })
    if (!response.ok) return null
    return (await response.json()) as T
  } catch {
    return null
  }
}

/** Đọc hồ sơ công khai của người dùng từ provider. */
export async function fetchOAuthProfile(info: OAuthProviderInfo, accessToken: string): Promise<OAuthProfile | null> {
  if (info.id === 'google') {
    const data = await getJson<{ sub?: string; email?: string; email_verified?: boolean; name?: string }>(
      'https://openidconnect.googleapis.com/v1/userinfo', accessToken,
    )
    if (!data?.sub) return null
    return {
      accountId: data.sub,
      email: data.email ?? null,
      emailVerified: data.email_verified === true,
      displayName: data.name ?? data.email?.split('@')[0] ?? 'Google user',
    }
  }

  if (info.id === 'discord') {
    const data = await getJson<{ id?: string; username?: string; global_name?: string; email?: string; verified?: boolean }>(
      'https://discord.com/api/users/@me', accessToken,
    )
    if (!data?.id) return null
    return {
      accountId: data.id,
      email: data.email ?? null,
      emailVerified: data.verified === true,
      displayName: data.global_name || data.username || 'Discord user',
    }
  }

  if (info.id === 'github') {
    const data = await getJson<{ id?: number; login?: string; name?: string; email?: string }>(
      'https://api.github.com/user', accessToken,
    )
    if (!data?.id) return null
    let email = data.email ?? null
    let emailVerified = Boolean(email)
    if (!email) {
      // Chỉ nhận email đã xác thực và đang là primary.
      const emails = await getJson<Array<{ email?: string; primary?: boolean; verified?: boolean }>>(
        'https://api.github.com/user/emails', accessToken,
      )
      const primary = emails?.find((item) => item.primary && item.verified) ?? emails?.find((item) => item.verified)
      if (primary?.email) {
        email = primary.email
        emailVerified = true
      }
    }
    return {
      accountId: String(data.id),
      email,
      emailVerified,
      displayName: data.name || data.login || 'GitHub user',
    }
  }

  const data = await getJson<{ id?: string; name?: string; email?: string }>(
    'https://graph.facebook.com/v19.0/me?fields=id,name,email', accessToken,
  )
  if (!data?.id) return null
  return {
    accountId: data.id,
    email: data.email ?? null,
    emailVerified: Boolean(data.email),
    displayName: data.name || 'Facebook user',
  }
}
