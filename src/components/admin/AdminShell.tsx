import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, LogOut, Menu, ShieldCheck, X } from 'lucide-react'
import { ADMIN_LOGIN_PATH, adminNavGroups, adminPageFromPath, adminRoutes } from '../../admin/routes'
import { useAdminAuth } from '../../auth/AdminAuth'
import { useI18n } from '../../i18n'
import { Link, useRouter } from '../../lib/router'
import { AdminPages } from './AdminPages'

/**
 * Khung quản trị: thanh điều hướng kính với 5 nhóm (mỗi nhóm mở menu con) và
 * canh phiên. Menu chỉ là tiện ích — mọi API quản trị vẫn kiểm tra phiên, CSRF
 * và quyền RBAC ở Worker.
 */
export function AdminShell() {
  const { t } = useI18n()
  const { status, admin, policy, expiresAt, secretVerifiedAt, logout, refresh } = useAdminAuth()
  const { path, navigate } = useRouter()
  const lastActivity = useRef(0)
  const shellRef = useRef<HTMLDivElement>(null)
  const [nowTs, setNowTs] = useState(0)
  const [leaving, setLeaving] = useState(false)
  const [openGroup, setOpenGroup] = useState('')
  const [accountOpen, setAccountOpen] = useState(false)
  const [sheetOpen, setSheetOpen] = useState(false)

  const idleSeconds = policy?.idleTimeoutSeconds ?? 900

  useEffect(() => {
    if (status === 'anonymous' || status === 'unavailable') navigate(ADMIN_LOGIN_PATH, { replace: true })
  }, [status, navigate])

  // Đổi trang thì đóng mọi menu đang mở.
  useEffect(() => {
    setOpenGroup('')
    setAccountOpen(false)
    setSheetOpen(false)
  }, [path])

  useEffect(() => {
    if (!openGroup && !accountOpen && !sheetOpen) return
    const close = (event: PointerEvent) => {
      if (!shellRef.current?.contains(event.target as Node)) {
        setOpenGroup('')
        setAccountOpen(false)
        setSheetOpen(false)
      }
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenGroup('')
        setAccountOpen(false)
        setSheetOpen(false)
      }
    }
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', escape)
    }
  }, [openGroup, accountOpen, sheetOpen])

  useEffect(() => {
    lastActivity.current = Date.now()
    const touch = () => {
      lastActivity.current = Date.now()
    }
    const events: Array<keyof WindowEventMap> = ['pointerdown', 'keydown', 'wheel', 'touchstart']
    for (const event of events) window.addEventListener(event, touch, { passive: true })
    return () => {
      for (const event of events) window.removeEventListener(event, touch)
    }
  }, [])

  // Nhịp 15 giây: cập nhật đồng hồ và tự đóng phiên khi rảnh quá lâu.
  useEffect(() => {
    if (status !== 'authenticated') return
    setNowTs(Date.now())
    const timer = window.setInterval(() => {
      const now = Date.now()
      setNowTs(now)
      const idleFor = now - lastActivity.current
      const expired = expiresAt ? now > expiresAt * 1000 : false
      if (idleFor > idleSeconds * 1000 || expired) {
        setLeaving(true)
        void logout().then(() => navigate(`${ADMIN_LOGIN_PATH}?reason=idle`, { replace: true }))
      }
    }, 15_000)
    return () => window.clearInterval(timer)
  }, [status, expiresAt, idleSeconds, logout, navigate])

  // Đồng bộ định kỳ với máy chủ để phát hiện phiên bị thu hồi / hạ quyền.
  useEffect(() => {
    if (status !== 'authenticated') return
    const timer = window.setInterval(() => void refresh(), 60_000)
    return () => window.clearInterval(timer)
  }, [status, refresh])

  const visibleGroups = useMemo(
    () =>
      adminNavGroups
        .map((group) => ({
          ...group,
          items: group.items.filter((item) => admin?.permissions.includes(item.permission)),
        }))
        .filter((group) => group.items.length > 0),
    [admin],
  )

  if (status !== 'authenticated' || !admin) {
    return <div className="adm-gate">{leaving ? t('adm.shell.signingOut') : t('adm.shell.checking')}</div>
  }

  const currentPage = adminPageFromPath(path)
  const stepUpSeconds = policy?.stepUpSeconds ?? 600
  const stepUpActive = Boolean(secretVerifiedAt) && nowTs / 1000 - (secretVerifiedAt ?? 0) < stepUpSeconds
  const initials = admin.email.slice(0, 2).toUpperCase()

  const signOut = async () => {
    setLeaving(true)
    await logout()
    navigate(ADMIN_LOGIN_PATH, { replace: true })
  }

  return (
    <div className="adm-shell" ref={shellRef}>
      <header className="adm-topbar">
        <Link to={adminRoutes.dashboard} className="adm-brand">
          <ShieldCheck size={16} />
          <span>{t('adm.shell.title')}</span>
          <em className="adm-tag">{admin.role === 'SUPER_ADMIN' ? 'root' : 'ops'}</em>
        </Link>

        <button
          type="button"
          className="adm-burger"
          aria-label={t('adm.shell.menu')}
          aria-expanded={sheetOpen}
          onClick={() => setSheetOpen((open) => !open)}
        >
          {sheetOpen ? <X size={15} /> : <Menu size={15} />}
        </button>

        <nav className="adm-nav" aria-label={t('adm.shell.nav')}>
          {visibleGroups.map((group) => {
            const GroupIcon = group.icon
            const groupActive = group.items.some((item) => item.id === currentPage)
            const open = openGroup === group.id
            return (
              <div className="adm-navgroup" key={group.id}>
                <button
                  type="button"
                  className={`adm-navbutton${groupActive ? ' is-active' : ''}${open ? ' is-open' : ''}`}
                  aria-expanded={open}
                  aria-haspopup="menu"
                  onClick={() => setOpenGroup(open ? '' : group.id)}
                >
                  <GroupIcon size={14} />
                  <span>{t(group.labelKey)}</span>
                  <ChevronDown size={12} className="adm-navchevron" />
                </button>
                {open && (
                  <div className="adm-navmenu" role="menu">
                    {group.items.map((item) => {
                      const ItemIcon = item.icon
                      const active = currentPage === item.id
                      return (
                        <Link
                          key={item.id}
                          to={item.path}
                          role="menuitem"
                          className={`adm-navitem${active ? ' is-current' : ''}`}
                          aria-current={active ? 'page' : undefined}
                        >
                          <span className="adm-navicon"><ItemIcon size={14} /></span>
                          <span className="adm-navcopy">
                            <strong>{t(item.labelKey)}</strong>
                            <small>{t(item.hintKey)}</small>
                          </span>
                        </Link>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })}
        </nav>

        <div className="adm-actions">
          <span className={`adm-badge${stepUpActive ? ' is-ok' : ' is-warn'}`}>
            {stepUpActive ? t('adm.shell.stepUpActive') : t('adm.shell.stepUpInactive')}
          </span>
          <div className="adm-account">
            <button
              type="button"
              className="adm-account-trigger"
              aria-label={t('adm.shell.account')}
              aria-expanded={accountOpen}
              onClick={() => setAccountOpen((open) => !open)}
            >
              <span className="adm-avatar">{initials}</span>
              <ChevronDown size={12} />
            </button>
            {accountOpen && (
              <div className="adm-account-panel">
                <div className="adm-account-head">
                  <span className="adm-avatar">{initials}</span>
                  <div>
                    <strong>{admin.email}</strong>
                    <small>{admin.role}</small>
                  </div>
                </div>
                <Link to="/" className="adm-account-row">{t('adm.shell.backToStudio')}</Link>
                <button type="button" className="adm-account-row" onClick={() => void signOut()}>
                  <LogOut size={13} />{t('adm.shell.logout')}
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {sheetOpen && (
        <nav className="adm-sheet" aria-label={t('adm.shell.nav')}>
          {visibleGroups.map((group) => (
            <div className="adm-sheetgroup" key={group.id}>
              <span className="adm-sheetlabel">{t(group.labelKey)}</span>
              {group.items.map((item) => {
                const ItemIcon = item.icon
                const active = currentPage === item.id
                return (
                  <Link
                    key={item.id}
                    to={item.path}
                    className={`adm-navitem${active ? ' is-current' : ''}`}
                    aria-current={active ? 'page' : undefined}
                  >
                    <span className="adm-navicon"><ItemIcon size={14} /></span>
                    <span className="adm-navcopy">
                      <strong>{t(item.labelKey)}</strong>
                      <small>{t(item.hintKey)}</small>
                    </span>
                  </Link>
                )
              })}
            </div>
          ))}
        </nav>
      )}

      <main className="adm-content">
        <div className="adm-page" key={path}>
          <AdminPages path={path} />
        </div>
      </main>
    </div>
  )
}
