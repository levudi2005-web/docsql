import { useEffect, useRef, useState } from 'react'
import { Bell, Check, ChevronRight, Command, Languages, Moon, Palette, Search, Sparkles, Sun } from 'lucide-react'
import { useI18n, type TranslationKey } from '../i18n'
import { accents, type Accent } from '../theme'
import type { PageId } from './Sidebar'

const pageLabelKeys: Record<PageId, TranslationKey> = {
  dashboard: 'nav.dashboard',
  designer: 'nav.designer',
  converter: 'nav.converter',
  playground: 'nav.playground',
  simulator: 'nav.simulator',
  analyzer: 'nav.analyzer',
  docs: 'nav.docs',
}

type HeaderProps = {
  page: PageId
  dark: boolean
  accent: Accent
  onAccentChange: (accent: Accent) => void
  onToggleTheme: () => void
  onOpenAssistant: () => void
}

export function Header({ page, dark, accent, onAccentChange, onToggleTheme, onOpenAssistant }: HeaderProps) {
  const { t, lang, toggleLang } = useI18n()
  const [paletteOpen, setPaletteOpen] = useState(false)
  const paletteRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!paletteOpen) return
    const handlePointer = (event: MouseEvent) => {
      if (!paletteRef.current?.contains(event.target as Node)) setPaletteOpen(false)
    }
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPaletteOpen(false)
    }
    document.addEventListener('mousedown', handlePointer)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handlePointer)
      document.removeEventListener('keydown', handleKey)
    }
  }, [paletteOpen])

  return (
    <header className="topbar">
      <div className="topbar-lead">
        <button type="button" className="button button-primary topbar-create assistant-trigger" onClick={onOpenAssistant}>
          <Sparkles size={15} />
          <span>{t('top.askAi')}</span>
        </button>
        <div className="breadcrumb">
          <span>{t('top.workspace')}</span>
          <ChevronRight size={14} />
          <strong>{t(pageLabelKeys[page])}</strong>
        </div>
      </div>

      <label className="search-box">
        <Search size={16} />
        <input aria-label={t('top.search')} placeholder={t('top.searchPlaceholder')} />
        <span className="search-shortcut"><Command size={11} /> K</span>
      </label>

      <div className="topbar-actions">
        <span className="local-status"><i /> {t('top.local')}</span>
        <button
          type="button"
          className="topbar-pill"
          onClick={toggleLang}
          aria-label={t('top.language')}
          title={t('top.language')}
        >
          <Languages size={16} />
          <span>{lang.toUpperCase()}</span>
        </button>
        <div className="palette-wrap" ref={paletteRef}>
          <button
            type="button"
            className="icon-button palette-button"
            aria-label={t('top.palette')}
            title={t('top.palette')}
            aria-haspopup="true"
            aria-expanded={paletteOpen}
            onClick={() => setPaletteOpen((current) => !current)}
          >
            <Palette size={17} />
          </button>
          {paletteOpen && (
            <div className="palette-popover" role="dialog" aria-label={t('top.palette')}>
              <span className="palette-title">{t('top.accent')}</span>
              <div className="palette-swatches">
                {accents.map((item) => (
                  <button
                    type="button"
                    key={item.id}
                    className={`palette-swatch ${accent === item.id ? 'is-active' : ''}`}
                    style={{ background: `linear-gradient(135deg, ${item.swatch[0]}, ${item.swatch[1]})` }}
                    aria-label={t(item.labelKey)}
                    title={t(item.labelKey)}
                    aria-pressed={accent === item.id}
                    onClick={() => onAccentChange(item.id)}
                  >
                    <Check size={14} />
                  </button>
                ))}
              </div>
              <span className="palette-title">{t('top.mode')}</span>
              <div className="palette-modes">
                <button type="button" className={!dark ? 'is-active' : ''} onClick={() => { if (dark) onToggleTheme() }}>
                  <Sun size={14} /> {t('top.modeLight')}
                </button>
                <button type="button" className={dark ? 'is-active' : ''} onClick={() => { if (!dark) onToggleTheme() }}>
                  <Moon size={14} /> {t('top.modeDark')}
                </button>
              </div>
            </div>
          )}
        </div>
        <button
          type="button"
          className="icon-button theme-button"
          aria-label={dark ? t('top.themeToLight') : t('top.themeToDark')}
          title={dark ? t('top.themeToLight') : t('top.themeToDark')}
          onClick={onToggleTheme}
        >
          {dark ? <Moon size={17} /> : <Sun size={17} />}
        </button>
        <button type="button" className="icon-button notification-button" aria-label={t('top.notifications')} title={t('top.notifications')}>
          <Bell size={17} />
          <i />
        </button>
        <div className="avatar topbar-avatar">JD</div>
      </div>
    </header>
  )
}
