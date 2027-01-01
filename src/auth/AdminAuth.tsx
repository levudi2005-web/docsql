import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { api, ApiError } from '../lib/api'
import type { AuthStatus, AuthUser } from './UserAuth'

export type AdminPolicy = {
  idleTimeoutSeconds: number
  sessionMaxSeconds: number
  stepUpSeconds: number
}

type AdminMeResponse = {
  admin: AuthUser & { session: { expiresAt: number; idleExpiresAt: number; secretVerifiedAt: number | null } }
  policy: AdminPolicy
}

export type AdminAuthValue = {
  status: AuthStatus
  admin: AuthUser | null
  policy: AdminPolicy | null
  expiresAt: number | null
  secretVerifiedAt: number | null
  error: string
  login: (input: { email: string; password: string; secretKey: string }) => Promise<void>
  stepUp: (secretKey: string) => Promise<number>
  logout: () => Promise<void>
  refresh: () => Promise<void>
}

const AdminAuthContext = createContext<AdminAuthValue | null>(null)

// oxlint-disable-next-line react/only-export-components
export const DEFAULT_ADMIN_POLICY: AdminPolicy = {
  idleTimeoutSeconds: 900,
  sessionMaxSeconds: 28_800,
  stepUpSeconds: 600,
}

/**
 * Phiên quản trị. Khác hoàn toàn UserAuth: endpoint `/api/admin-auth/*`,
 * cookie `docsql_admin_session` (HttpOnly, SameSite=Strict, Path=/api) và
 * `docsql_admin_csrf`. Không dùng chung token, cookie hay state với người dùng.
 */
export function AdminAuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>('loading')
  const [admin, setAdmin] = useState<AuthUser | null>(null)
  const [policy, setPolicy] = useState<AdminPolicy | null>(DEFAULT_ADMIN_POLICY)
  const [expiresAt, setExpiresAt] = useState<number | null>(null)
  const [secretVerifiedAt, setSecretVerifiedAt] = useState<number | null>(null)
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    try {
      const data = await api.get<AdminMeResponse>('/api/admin-auth/me')
      setAdmin(data.admin)
      setPolicy(data.policy)
      setExpiresAt(data.admin.session.idleExpiresAt)
      setSecretVerifiedAt(data.admin.session.secretVerifiedAt)
      setStatus('authenticated')
      setError('')
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === 'api_unavailable') {
        setStatus('unavailable')
        setError(failure.code)
        return
      }
      setAdmin(null)
      setExpiresAt(null)
      setSecretVerifiedAt(null)
      setStatus('anonymous')
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const login = useCallback(async (input: { email: string; password: string; secretKey: string }) => {
    await api.post('/api/admin-auth/login', input)
    await refresh()
  }, [refresh])

  const stepUp = useCallback(async (secretKey: string) => {
    const data = await api.post<{ verifiedAt: number; validUntil: number }>('/api/admin-auth/step-up', { secretKey }, 'admin')
    setSecretVerifiedAt(data.verifiedAt)
    return data.validUntil
  }, [])

  const logout = useCallback(async () => {
    try {
      await api.post('/api/admin-auth/logout', {}, 'admin')
    } catch {
      // Đăng xuất vẫn hoàn tất ở phía giao diện khi phiên đã hết hạn.
    }
    setAdmin(null)
    setExpiresAt(null)
    setSecretVerifiedAt(null)
    setStatus('anonymous')
  }, [])

  const value = useMemo<AdminAuthValue>(
    () => ({ status, admin, policy, expiresAt, secretVerifiedAt, error, login, stepUp, logout, refresh }),
    [status, admin, policy, expiresAt, secretVerifiedAt, error, login, stepUp, logout, refresh],
  )

  return <AdminAuthContext.Provider value={value}>{children}</AdminAuthContext.Provider>
}

// oxlint-disable-next-line react/only-export-components
export function useAdminAuth(): AdminAuthValue {
  const context = useContext(AdminAuthContext)
  if (!context) throw new Error('useAdminAuth must be used inside AdminAuthProvider')
  return context
}
