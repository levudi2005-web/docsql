import { createContext, useCallback, useContext, useEffect, useMemo, useState, type AnchorHTMLAttributes, type ReactNode } from 'react'

/**
 * Router tối giản dựa trên History API — đủ cho các route của SQL Studio
 * (`/login`, `/register`, `/forgot-password`, `/admin/*`, `/dashboard`, `/projects`, `/editor`)
 * mà không cần thêm thư viện. SPA fallback của Cloudflare Static Assets đã phục vụ
 * `index.html` cho mọi đường dẫn nên tải lại trang vẫn đúng route.
 */
export type RouterValue = {
  path: string
  search: string
  navigate: (to: string, options?: { replace?: boolean }) => void
}

const RouterContext = createContext<RouterValue | null>(null)

function readLocation(): { path: string; search: string } {
  return { path: window.location.pathname, search: window.location.search }
}

export function RouterProvider({ children }: { children: ReactNode }) {
  const [location, setLocation] = useState(readLocation)

  useEffect(() => {
    const handlePop = () => setLocation(readLocation())
    window.addEventListener('popstate', handlePop)
    return () => window.removeEventListener('popstate', handlePop)
  }, [])

  // Điều hướng bằng chuột giữa / Ctrl+click vẫn mở tab mới như liên kết thật.
  const navigate = useCallback((to: string, options?: { replace?: boolean }) => {
    const target = new URL(to, window.location.origin)
    const next = `${target.pathname}${target.search}${target.hash}`
    if (options?.replace) window.history.replaceState(null, '', next)
    else window.history.pushState(null, '', next)
    setLocation({ path: target.pathname, search: target.search })
  }, [])

  const value = useMemo<RouterValue>(() => ({ ...location, navigate }), [location, navigate])
  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>
}

// oxlint-disable-next-line react/only-export-components
export function useRouter(): RouterValue {
  const context = useContext(RouterContext)
  if (!context) throw new Error('useRouter must be used inside RouterProvider')
  return context
}

type LinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }

export function Link({ to, children, onClick, ...rest }: LinkProps) {
  const { navigate } = useRouter()
  return (
    <a
      href={to}
      {...rest}
      onClick={(event) => {
        onClick?.(event)
        if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
        event.preventDefault()
        navigate(to)
      }}
    >
      {children}
    </a>
  )
}
