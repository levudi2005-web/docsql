/**
 * Social sign-in seam for the SQL library.
 *
 * The exchange of an authorization code for a token needs a server, because it
 * requires the provider's client secret. This module therefore only *starts* the
 * flow: point `VITE_OAUTH_ENDPOINT` at a broker and every provider button hands
 * the browser to `<endpoint>/oauth/<provider>/start`. The broker is expected to
 * verify the identity, create the session and redirect back to `return_to`.
 *
 * Until that endpoint exists the buttons stay usable in sandbox mode: the
 * dialog creates a local account linked to the provider (see `LibraryModal`),
 * so the whole recovery-token flow can be exercised without a backend.
 */

export type ProviderId = 'google' | 'facebook' | 'discord' | 'github'

export type OAuthProvider = {
  id: ProviderId
  /** Brand name — identical in both locales, so it is not translated. */
  label: string
}

export const oauthProviders: readonly OAuthProvider[] = [
  { id: 'google', label: 'Google' },
  { id: 'facebook', label: 'Facebook' },
  { id: 'discord', label: 'Discord' },
  { id: 'github', label: 'GitHub' },
]

/** Base URL of the OAuth broker, or an empty string when none is configured. */
export function oauthEndpoint(): string {
  const value: unknown = import.meta.env.VITE_OAUTH_ENDPOINT
  return typeof value === 'string' ? value.replace(/\/+$/, '') : ''
}

export function oauthConfigured(): boolean {
  return oauthEndpoint().length > 0
}

export function providerById(id: ProviderId): OAuthProvider {
  return oauthProviders.find((provider) => provider.id === id) ?? oauthProviders[0]
}

/**
 * Redirects to the broker's authorization entry point. Returns `false` when no
 * endpoint is configured, so the caller can fall back to the sandbox flow.
 */
export function startOAuth(provider: ProviderId, returnTo: string = window.location.href): boolean {
  const endpoint = oauthEndpoint()
  if (!endpoint) return false
  window.location.assign(`${endpoint}/oauth/${provider}/start?return_to=${encodeURIComponent(returnTo)}`)
  return true
}
