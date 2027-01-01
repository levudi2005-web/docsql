import { useSyncExternalStore } from 'react'
import {
  PBKDF2_ITERATIONS,
  generateSalt,
  generateSecretToken,
  hashPassword,
  normalizeSecretToken,
  randomBytes,
  sha256Hex,
  subtleAvailable,
  timingSafeEqual,
  toHex,
} from './crypto'
import type { ProviderId } from './oauth'

/**
 * Personal SQL library — local-first.
 *
 * Accounts, the active session and saved queries live in `localStorage`, in the
 * same spirit as `model/projectStore.ts`. The module is written as a service so
 * a real backend only has to reimplement the exported async functions: the UI
 * never touches storage directly and only reads typed `AuthFailure` codes.
 */

export type AccountProvider = ProviderId | 'password'

export type Account = {
  id: string
  username: string
  email: string
  displayName: string
  provider: AccountProvider
  createdAt: string
  /** Absent on accounts created through a provider until a password is set. */
  passwordHash?: string
  passwordSalt?: string
  passwordIterations?: number
  /** SHA-256 of the normalised recovery token — the clear token is never stored. */
  secretTokenHash: string
}

export type LibraryItem = {
  id: string
  ownerId: string
  name: string
  sql: string
  createdAt: string
  updatedAt: string
}

type Session = {
  accountId: string
  issuedAt: string
  expiresAt: string
}

export type LibraryState = {
  version: 1
  accounts: Account[]
  items: LibraryItem[]
  session: Session | null
}

export type AuthFailure =
  | 'required'
  | 'username-format'
  | 'email-format'
  | 'password-weak'
  | 'password-mismatch'
  | 'username-taken'
  | 'email-taken'
  | 'credentials'
  | 'provider-account'
  | 'token-invalid'
  | 'crypto-unavailable'

export type AuthResult =
  | { ok: true; account: Account; secretToken?: string }
  | { ok: false; error: AuthFailure }

const STORE_KEY = 'docsql.library.v1'
const SESSION_DAYS = 30
const MIN_PASSWORD_LENGTH = 8
const MAX_PASSWORD_LENGTH = 128
const USERNAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,31}$/
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

let cache: LibraryState | null = null
const listeners = new Set<() => void>()

function emptyState(): LibraryState {
  return { version: 1, accounts: [], items: [], session: null }
}

function normalizeState(parsed: Partial<LibraryState>): LibraryState {
  const accounts = parsed.accounts ?? []
  const sessionId = parsed.session?.accountId
  const session = parsed.session && accounts.some((account) => account.id === sessionId) ? parsed.session : null
  return { version: 1, accounts, items: parsed.items ?? [], session }
}

function load(): LibraryState {
  if (cache) return cache
  try {
    const raw = window.localStorage.getItem(STORE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LibraryState>
      if (parsed && parsed.version === 1 && Array.isArray(parsed.accounts) && Array.isArray(parsed.items)) {
        cache = normalizeState(parsed)
        return cache
      }
    }
  } catch {
    // Corrupt or blocked storage — start with an empty library.
  }
  cache = emptyState()
  return cache
}

function commit(next: LibraryState): void {
  cache = next
  try {
    window.localStorage.setItem(STORE_KEY, JSON.stringify(next))
  } catch {
    // Quota or private mode; the in-memory state stays authoritative for this session.
  }
  listeners.forEach((listener) => listener())
}

export function subscribeLibrary(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getLibrarySnapshot(): LibraryState {
  return load()
}

export function useLibraryState(): LibraryState {
  return useSyncExternalStore(subscribeLibrary, getLibrarySnapshot, getLibrarySnapshot)
}

function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${toHex(randomBytes(4))}`
}

function createSession(accountId: string): Session {
  const issuedAt = new Date()
  const expiresAt = new Date(issuedAt.getTime() + SESSION_DAYS * 24 * 60 * 60 * 1000)
  return { accountId, issuedAt: issuedAt.toISOString(), expiresAt: expiresAt.toISOString() }
}

function activeSession(state: LibraryState): Session | null {
  if (!state.session) return null
  if (Date.parse(state.session.expiresAt) <= Date.now()) return null
  return state.session
}

/** The signed-in account, or `null` when the session is missing or expired. */
export function resolveAccount(state: LibraryState): Account | null {
  const session = activeSession(state)
  if (!session) return null
  return state.accounts.find((account) => account.id === session.accountId) ?? null
}

export function useCurrentAccount(): Account | null {
  return resolveAccount(useLibraryState())
}

function findAccount(state: LibraryState, identifier: string): Account | undefined {
  const needle = identifier.trim().toLowerCase()
  if (!needle) return undefined
  return state.accounts.find((account) => account.username.toLowerCase() === needle || account.email === needle)
}

function passwordProblem(password: string): AuthFailure | null {
  if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) return 'password-weak'
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) return 'password-weak'
  return null
}

export type RegisterInput = {
  username: string
  email: string
  /** Required unless the account is created through an OAuth provider. */
  password?: string
  provider?: AccountProvider
}

/**
 * Creates an account and signs it in. The returned `secretToken` is the only
 * moment the recovery token exists in clear text.
 */
export async function registerAccount(input: RegisterInput): Promise<AuthResult> {
  const username = input.username.trim()
  const email = input.email.trim().toLowerCase()
  const provider = input.provider ?? 'password'
  const password = input.password ?? ''
  if (!username || !email) return { ok: false, error: 'required' }
  if (!USERNAME_PATTERN.test(username)) return { ok: false, error: 'username-format' }
  if (!EMAIL_PATTERN.test(email)) return { ok: false, error: 'email-format' }
  if (provider === 'password') {
    const problem = passwordProblem(password)
    if (problem) return { ok: false, error: problem }
  }
  const state = load()
  if (state.accounts.some((account) => account.username.toLowerCase() === username.toLowerCase())) {
    return { ok: false, error: 'username-taken' }
  }
  if (state.accounts.some((account) => account.email === email)) {
    return { ok: false, error: 'email-taken' }
  }
  if (!subtleAvailable()) return { ok: false, error: 'crypto-unavailable' }

  const secretToken = generateSecretToken()
  const secretTokenHash = await sha256Hex(normalizeSecretToken(secretToken))
  const account: Account = {
    id: newId('acc'),
    username,
    email,
    displayName: username,
    provider,
    createdAt: new Date().toISOString(),
    secretTokenHash,
  }
  if (provider === 'password') {
    const salt = generateSalt()
    account.passwordSalt = salt
    account.passwordIterations = PBKDF2_ITERATIONS
    account.passwordHash = await hashPassword(password, salt, PBKDF2_ITERATIONS)
  }
  const latest = load()
  commit({
    ...latest,
    accounts: [...latest.accounts, account],
    session: createSession(account.id),
  })
  return { ok: true, account, secretToken }
}

export async function loginAccount(input: { identifier: string; password: string }): Promise<AuthResult> {
  const identifier = input.identifier.trim()
  const password = input.password
  if (!identifier || !password) return { ok: false, error: 'required' }
  const state = load()
  const account = findAccount(state, identifier)
  if (!account) return { ok: false, error: 'credentials' }
  if (account.provider !== 'password' || !account.passwordHash || !account.passwordSalt) {
    return { ok: false, error: 'provider-account' }
  }
  if (!subtleAvailable()) return { ok: false, error: 'crypto-unavailable' }
  const candidate = await hashPassword(password, account.passwordSalt, account.passwordIterations ?? PBKDF2_ITERATIONS)
  if (!timingSafeEqual(candidate, account.passwordHash)) return { ok: false, error: 'credentials' }
  const latest = load()
  commit({ ...latest, session: createSession(account.id) })
  return { ok: true, account }
}

/**
 * Resets the password with the recovery token. The token is rotated on every
 * recovery, so an old copy stops working as soon as it has been used.
 */
export async function recoverAccount(input: {
  identifier: string
  secretToken: string
  password: string
}): Promise<AuthResult> {
  const identifier = input.identifier.trim()
  const token = normalizeSecretToken(input.secretToken)
  const password = input.password
  if (!identifier || !token || !password) return { ok: false, error: 'required' }
  const problem = passwordProblem(password)
  if (problem) return { ok: false, error: problem }
  if (!subtleAvailable()) return { ok: false, error: 'crypto-unavailable' }
  const state = load()
  const account = findAccount(state, identifier)
  // An unknown account and a wrong token answer the same way on purpose.
  if (!account) return { ok: false, error: 'token-invalid' }
  const provided = await sha256Hex(token)
  if (!timingSafeEqual(provided, account.secretTokenHash)) return { ok: false, error: 'token-invalid' }

  const secretToken = generateSecretToken()
  const salt = generateSalt()
  const passwordHash = await hashPassword(password, salt, PBKDF2_ITERATIONS)
  const next: Account = {
    ...account,
    provider: 'password',
    passwordSalt: salt,
    passwordIterations: PBKDF2_ITERATIONS,
    passwordHash,
    secretTokenHash: await sha256Hex(normalizeSecretToken(secretToken)),
  }
  const latest = load()
  commit({
    ...latest,
    accounts: latest.accounts.map((entry) => (entry.id === account.id ? next : entry)),
    session: createSession(account.id),
  })
  return { ok: true, account: next, secretToken }
}

export function logoutAccount(): void {
  const state = load()
  if (!state.session) return
  commit({ ...state, session: null })
}

/** Queries of one account, newest first. */
export function listLibraryItems(state: LibraryState, ownerId: string): LibraryItem[] {
  return state.items
    .filter((item) => item.ownerId === ownerId)
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
}

/** Saves the query under `name`; an existing name for the same owner is overwritten. */
export function saveLibraryItem(
  ownerId: string,
  input: { name: string; sql: string },
): { item: LibraryItem; replaced: boolean } | null {
  const name = input.name.trim()
  const sql = input.sql.trim()
  if (!name || !sql) return null
  const state = load()
  const now = new Date().toISOString()
  const existing = state.items.find(
    (item) => item.ownerId === ownerId && item.name.toLowerCase() === name.toLowerCase(),
  )
  if (existing) {
    const item: LibraryItem = { ...existing, name, sql, updatedAt: now }
    commit({ ...state, items: state.items.map((entry) => (entry.id === existing.id ? item : entry)) })
    return { item, replaced: true }
  }
  const item: LibraryItem = { id: newId('qry'), ownerId, name, sql, createdAt: now, updatedAt: now }
  commit({ ...state, items: [item, ...state.items] })
  return { item, replaced: false }
}

export function deleteLibraryItem(itemId: string): void {
  const state = load()
  if (!state.items.some((item) => item.id === itemId)) return
  commit({ ...state, items: state.items.filter((item) => item.id !== itemId) })
}
