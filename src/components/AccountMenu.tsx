import { useEffect, useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  CircleHelp,
  LibraryBig,
  LockKeyhole,
  LogIn,
  LogOut,
  Monitor,
  Moon,
  Settings,
  Sun,
} from 'lucide-react'
import { useI18n } from '../i18n'
import { accents, themeModes, type Accent, type ThemeMode } from '../theme'
import { readableInkForGradient } from '../lib/contrast'
import { initialsOf } from '../lib/library/crypto'
import { useUserAuth } from '../auth/UserAuth'

const modeIcons = { light: Sun, dark: Moon, system: Monitor } as const

type AccountMenuProps = {
  mode: ThemeMode
  accent: Accent
  onModeChange: (mode: ThemeMode) => void
  onAccentChange: (accent: Accent) => void
  onOpenLibrary: () => void
  onOpenAuth: () => void
  onOpenSettings: () => void
  onOpenHelp: () => void
}

/**
 * Menu tài khoản ở góc phải: kho cá nhân, cài đặt, trợ giúp, giao diện và lối
 * vào đăng nhập. Mọi thứ thuộc về tài khoản/ứng dụng được gom vào đây thay vì
 * rải lên thanh điều hướng (DESIGN_SYSTEM.md §12).
 */
export function AccountMenu({
  mode,
  accent,
  onModeChange,
  onAccentChange,
  onOpenLibrary,
  onOpenAuth,
  onOpenSettings,
  onOpenHelp,
}: AccountMenuProps) {
  const { t } = useI18n()
  const { status, user, logout } = useUserAuth()
  const signedIn = status === 'authenticated' && Boolean(user)
  const displayName = signedIn ? user!.displayName : t('db.connSignedOut')
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const initials = initialsOf(displayName)

  useEffect(() => {
    if (!open) return
    const handlePointer = (event: MouseEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', handlePointer)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handlePointer)
      document.removeEventListener('keydown', handleKey)
    }
  }, [open])

  const run = (action: () => void) => () => {
    action()
    setOpen(false)
  }

  return (
    <div className="account-menu" ref={wrapRef}>
      <button
        type="button"
        className="account-trigger"
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={t('nav.account')}
        title={signedIn ? displayName : t('top.signIn')}
        onClick={() => setOpen((current) => !current)}
      >
        {signedIn ? <span className="account-avatar">{initials}</span> : <LogIn size={15} strokeWidth={1.8} />}
        <ChevronDown size={12} className="account-chevron" />
      </button>

      {open && (
        <div className="account-panel" role="dialog" aria-label={t('nav.account')}>
          <div className="account-head">
            <span className="account-headavatar">{initials}</span>
            <span className="account-headcopy">
              <strong>{signedIn ? displayName : t('db.connSignedOut')}</strong>
              <small>{signedIn ? user!.email : status === 'unavailable' ? t('lib.serverUnavailable') : t('lib.signInRequired')}</small>
            </span>
          </div>

          <div className="account-list">
            <button type="button" className="account-row" onClick={run(onOpenLibrary)}>
              <LibraryBig size={15} strokeWidth={1.8} />
              <span>{t('lib.headerButton')}</span>
              {!signedIn && <LockKeyhole size={12} className="account-rowlock" />}
            </button>
            <button type="button" className="account-row" onClick={run(onOpenSettings)}>
              <Settings size={15} strokeWidth={1.8} />
              <span>{t('nav.settings')}</span>
            </button>
            <button type="button" className="account-row" onClick={run(onOpenHelp)}>
              <CircleHelp size={15} strokeWidth={1.8} />
              <span>{t('nav.help')}</span>
            </button>
          </div>

          <div className="account-section">
            <span className="account-label">{t('top.accent')}</span>
            <div className="account-swatches">
              {accents.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  className={`account-swatch${accent === item.id ? ' is-active' : ''}`}
                  style={{
                    background: `linear-gradient(135deg, ${item.swatch[0]}, ${item.swatch[1]})`,
                    // Mực thích ứng: dấu tích luôn đọc được trên mọi swatch.
                    color: readableInkForGradient(item.swatch[0], item.swatch[1]),
                  }}
                  aria-label={t(item.labelKey)}
                  title={t(item.labelKey)}
                  aria-pressed={accent === item.id}
                  onClick={() => onAccentChange(item.id)}
                >
                  <Check size={13} />
                </button>
              ))}
            </div>
          </div>

          <div className="account-section">
            <span className="account-label">{t('top.mode')}</span>
            <div className="account-modes">
              {themeModes.map((item) => {
                const Icon = modeIcons[item.id]
                return (
                  <button
                    type="button"
                    key={item.id}
                    className={mode === item.id ? 'is-active' : ''}
                    aria-pressed={mode === item.id}
                    title={t(item.labelKey)}
                    onClick={() => onModeChange(item.id)}
                  >
                    <Icon size={14} strokeWidth={1.8} />
                    <span>{t(item.labelKey)}</span>
                  </button>
                )
              })}
            </div>
          </div>

          {!signedIn ? (
            <button type="button" className="button button-primary account-signin" onClick={run(onOpenAuth)}>
              <LogIn size={15} strokeWidth={1.8} />
              <span>{t('top.signIn')}</span>
            </button>
          ) : (
            <button type="button" className="button button-quiet account-signin" onClick={run(() => { void logout() })}>
              <LogOut size={15} strokeWidth={1.8} />
              <span>{t('lib.signOut')}</span>
            </button>
          )}
        </div>
      )}
    </div>
  )
}
