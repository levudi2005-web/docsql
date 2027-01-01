import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  readSettings,
  resolveDark,
  systemPrefersDark,
  writeSettings,
  type Accent,
  type AppSettings,
  type ThemeMode,
} from './theme'

type AppearanceValue = {
  settings: AppSettings
  dark: boolean
  setMode: (mode: ThemeMode) => void
  setAccent: (accent: Accent) => void
  toggleTheme: () => void
}

const AppearanceContext = createContext<AppearanceValue | null>(null)

/**
 * Nguồn duy nhất cho giao diện sáng/tối + màu chủ đạo. Đặt ở gốc ứng dụng để
 * cả studio lẫn các trang đăng nhập / quản trị dùng chung một trạng thái.
 */
export function AppearanceProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<AppSettings>(readSettings)
  const [systemDark, setSystemDark] = useState(systemPrefersDark)
  const dark = resolveDark(settings.mode, systemDark)

  useEffect(() => {
    const query = window.matchMedia('(prefers-color-scheme: dark)')
    const handleChange = (event: MediaQueryListEvent) => setSystemDark(event.matches)
    query.addEventListener('change', handleChange)
    return () => query.removeEventListener('change', handleChange)
  }, [])

  useEffect(() => {
    writeSettings(settings)
    // token trong src/styles/tokens.css đọc hai thuộc tính này nên mọi bề mặt đổi cùng lúc
    const root = document.documentElement
    root.dataset.theme = dark ? 'dark' : 'light'
    root.dataset.accent = settings.accent
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0f1419' : '#f4f6f9')
  }, [dark, settings])

  const setMode = useCallback((mode: ThemeMode) => setSettings((current) => ({ ...current, mode })), [])
  const setAccent = useCallback((accent: Accent) => setSettings((current) => ({ ...current, accent })), [])
  const toggleTheme = useCallback(
    () => setSettings((current) => ({ ...current, mode: resolveDark(current.mode, systemPrefersDark()) ? 'light' : 'dark' })),
    [],
  )

  const value = useMemo<AppearanceValue>(
    () => ({ settings, dark, setMode, setAccent, toggleTheme }),
    [settings, dark, setMode, setAccent, toggleTheme],
  )

  return <AppearanceContext.Provider value={value}>{children}</AppearanceContext.Provider>
}

// oxlint-disable-next-line react/only-export-components
export function useAppearance(): AppearanceValue {
  const context = useContext(AppearanceContext)
  if (!context) throw new Error('useAppearance must be used inside AppearanceProvider')
  return context
}
