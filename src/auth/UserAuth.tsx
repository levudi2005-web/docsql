import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { api, ApiError } from '../lib/api'

export type AuthUser = {
  id: string
  email: string
  displayName: string
  role: 'USER' | 'ADMIN' | 'SUPER_ADMIN'
  roles: string[]
  permissions: string[]
}

export type AuthStatus = 'loading' | 'authenticated' | 'anonymous' | 'unavailable'

type MeResponse = { user: AuthUser & { session: { expiresAt: number } } }
type RegisterResponse = { user: AuthUser; recoveryCode: string; expiresAt: number }
type ForgotResponse = { ok: boolean; recoveryCode: string }

export type UserAuthValue = {
  status: AuthStatus
  user: AuthUser | null
  expiresAt: number | null
  error: string
  login: (email: string, password: string) => Promise<void>
  register: (input: { email: string; password: string; displayName: string }) => Promise<{ recoveryCode: string }>
  forgotPassword: (input: { email: string; recoveryCode: string; newPassword: string }) => Promise<{ recoveryCode: string }>
  logout: () => Promise<void>
  refresh: () => Promise<void>
}

const UserAuthContext = createContext<UserAuthValue | null>(null)

/**
 * Phiên người dùng thường. Tách hoàn toàn với AdminAuth: gọi `/api/auth/*`,
 * đọc cookie `docsql_user_csrf`, không bao giờ chạm tới cookie hay API quản trị.
 */
export function UserAuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>('loading')
  const [user, setUser] = useState<AuthUser | null>(null)
  const [expiresAt, setExpiresAt] = useState<number | null>(null)
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    try {
      const data = await api.get<MeResponse>('/api/auth/me')
      setUser(data.user)
      setExpiresAt(data.user.session.expiresAt)
      setStatus('authenticated')
      setError('')
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === 'api_unavailable') {
        setStatus('unavailable')
        setError(failure.code)
        return
      }
      setUser(null)
      setExpiresAt(null)
      setStatus('anonymous')
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const login = useCallback(async (email: string, password: string) => {
    await api.post('/api/auth/login', { email, password })
    await refresh()
  }, [refresh])

  const register = useCallback(async (input: { email: string; password: string; displayName: string }) => {
    const data = await api.post<RegisterResponse>('/api/auth/register', input)
    await refresh()
    return { recoveryCode: data.recoveryCode }
  }, [refresh])

  const forgotPassword = useCallback(async (input: { email: string; recoveryCode: string; newPassword: string }) => {
    const data = await api.post<ForgotResponse>('/api/auth/forgot-password', input)
    setUser(null)
    setStatus('anonymous')
    return { recoveryCode: data.recoveryCode }
  }, [])

  const logout = useCallback(async () => {
    try {
      await api.post('/api/auth/logout', {}, 'user')
    } catch {
      // Phiên đã hết từ trước vẫn coi như đăng xuất thành công.
    }
    setUser(null)
    setExpiresAt(null)
    setStatus('anonymous')
  }, [])

  const value = useMemo<UserAuthValue>(
    () => ({ status, user, expiresAt, error, login, register, forgotPassword, logout, refresh }),
    [status, user, expiresAt, error, login, register, forgotPassword, logout, refresh],
  )

  return <UserAuthContext.Provider value={value}>{children}</UserAuthContext.Provider>
}

// oxlint-disable-next-line react/only-export-components
export function useUserAuth(): UserAuthValue {
  const context = useContext(UserAuthContext)
  if (!context) throw new Error('useUserAuth must be used inside UserAuthProvider')
  return context
}
