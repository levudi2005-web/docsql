import { useEffect, useMemo } from 'react'
import { Check, Database, Languages, LogIn, Monitor, Moon, Settings2, Sun, X } from 'lucide-react'
import { useI18n } from '../i18n'
import { accents, themeModes, type Accent, type ThemeMode } from '../theme'
import { readableInkForGradient } from '../lib/contrast'
import { initialsOf } from '../lib/library/crypto'
import { listLibraryItems, useCurrentAccount, useLibraryState } from '../lib/library/store'

const modeIcons = { light: Sun, dark: Moon, system: Monitor } as const

type SettingsModalProps = {
  mode: ThemeMode
  accent: Accent
  onModeChange: (mode: ThemeMode) => void
  onAccentChange: (accent: Accent) => void
  /** The library dialog is owned by `App`, so settings only has to ask for it. */
  onOpenLibrary: () => void
  onClose: () => void
}

/**
 * Workspace settings: the same appearance and language switches as the top bar,
 * plus the library account summary and where the data actually lives.
 */
export function SettingsModal({ mode, accent, onModeChange, onAccentChange, onOpenLibrary, onClose }: SettingsModalProps) {
  const { t, lang, setLang } = useI18n()
  const account = useCurrentAccount()
  const state = useLibraryState()
  const saved = useMemo(() => (account ? listLibraryItems(state, account.id).length : 0), [account, state])

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [onClose])

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section className="sql-modal settings-modal" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <div className="modal-heading">
          <div>
            <span className="eyebrow">{t('set.eyebrow')}</span>
            <h2 id="settings-title">{t('set.title')}</h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label={t('set.close')} title={t('set.close')}>
            <X size={17} />
          </button>
        </div>
        <p className="relationship-modal-copy">{t('set.subtitle')}</p>

        <div className="settings-body">
          <section className="settings-section">
            <header className="settings-section-head">
              <h3><Settings2 size={15} /> {t('set.appearance')}</h3>
              <p>{t('set.appearanceSub')}</p>
            </header>
            <div className="settings-choice-row" role="group" aria-label={t('top.mode')}>
              {themeModes.map((item) => {
                const Icon = modeIcons[item.id]
                return (
                  <button
                    type="button"
                    key={item.id}
                    className={`settings-choice ${mode === item.id ? 'is-active' : ''}`}
                    aria-pressed={mode === item.id}
                    onClick={() => onModeChange(item.id)}
                  >
                    <Icon size={15} />
                    <span>{t(item.labelKey)}</span>
                  </button>
                )
              })}
            </div>
            <div className="settings-choice-row" role="group" aria-label={t('top.accent')}>
              {accents.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  className={`settings-swatch ${accent === item.id ? 'is-active' : ''}`}
                  style={{
                    background: `linear-gradient(135deg, ${item.swatch[0]}, ${item.swatch[1]})`,
                    color: readableInkForGradient(item.swatch[0], item.swatch[1]),
                  }}
                  aria-label={t(item.labelKey)}
                  aria-pressed={accent === item.id}
                  title={t(item.labelKey)}
                  onClick={() => onAccentChange(item.id)}
                >
                  <Check size={14} />
                </button>
              ))}
            </div>
          </section>

          <section className="settings-section">
            <header className="settings-section-head">
              <h3><Languages size={15} /> {t('set.language')}</h3>
              <p>{t('set.languageSub')}</p>
            </header>
            <div className="settings-choice-row" role="group" aria-label={t('set.language')}>
              <button
                type="button"
                className={`settings-choice ${lang === 'vi' ? 'is-active' : ''}`}
                aria-pressed={lang === 'vi'}
                onClick={() => setLang('vi')}
              >
                <span>{t('set.langVi')}</span>
              </button>
              <button
                type="button"
                className={`settings-choice ${lang === 'en' ? 'is-active' : ''}`}
                aria-pressed={lang === 'en'}
                onClick={() => setLang('en')}
              >
                <span>{t('set.langEn')}</span>
              </button>
            </div>
          </section>

          <section className="settings-section">
            <header className="settings-section-head">
              <h3><Database size={15} /> {t('set.account')}</h3>
              <p>{account ? t('set.savedCount', { count: saved }) : t('set.accountSignedOutSub')}</p>
            </header>
            <div className="settings-account">
              {account ? (
                <>
                  <span className="avatar settings-avatar">{initialsOf(account.displayName)}</span>
                  <div className="settings-account-text">
                    <strong>{account.displayName}</strong>
                    <span>{t('set.accountSignedIn')}{account.email ? ` · ${account.email}` : ''}</span>
                  </div>
                </>
              ) : (
                <div className="settings-account-text">
                  <strong>{t('set.accountSignedOut')}</strong>
                  <span>{t('set.accountSignedOutSub')}</span>
                </div>
              )}
              <button type="button" className="button button-secondary" onClick={onOpenLibrary}>
                {account ? <Database size={14} /> : <LogIn size={14} />} {t('set.openLibrary')}
              </button>
            </div>
          </section>

          <section className="settings-section">
            <header className="settings-section-head">
              <h3>{t('set.about')}</h3>
              <p>{t('set.storage')}</p>
            </header>
            <span className="settings-note">{t('set.build', { mode: import.meta.env.MODE })}</span>
          </section>
        </div>
      </section>
    </div>
  )
}

