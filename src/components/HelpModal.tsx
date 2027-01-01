import { useEffect, useState } from 'react'
import { BookOpen, Copy, Search, Sparkles, X } from 'lucide-react'
import { useI18n, type TranslationKey } from '../i18n'
import type { Accent, ThemeMode } from '../theme'

type Entry = { title: TranslationKey; body: TranslationKey }

const quickEntries: Entry[] = [
  { title: 'help.q1t', body: 'help.q1d' },
  { title: 'help.q2t', body: 'help.q2d' },
  { title: 'help.q3t', body: 'help.q3d' },
]

const faqEntries: Entry[] = [
  { title: 'help.f1q', body: 'help.f1a' },
  { title: 'help.f2q', body: 'help.f2a' },
  { title: 'help.f3q', body: 'help.f3a' },
  { title: 'help.f4q', body: 'help.f4a' },
  { title: 'help.f5q', body: 'help.f5a' },
]

const shortcutEntries: Entry[] = [
  { title: 'help.s1k', body: 'help.s1d' },
  { title: 'help.s2k', body: 'help.s2d' },
  { title: 'help.s3k', body: 'help.s3d' },
]

type HelpModalProps = {
  mode: ThemeMode
  accent: Accent
  dark: boolean
  /** The documentation lives on its own page, so help only has to ask for it. */
  onOpenDocs: () => void
  onToast: (message: string) => void
  onClose: () => void
}

/**
 * Help & support: a searchable set of quick-start tips, FAQ answers and
 * shortcuts, plus a diagnostics block that can be pasted into a bug report.
 */
export function HelpModal({ mode, accent, dark, onOpenDocs, onToast, onClose }: HelpModalProps) {
  const { t, lang } = useI18n()
  const [query, setQuery] = useState('')

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [onClose])

  const needle = query.trim().toLowerCase()
  const filter = (entries: Entry[]) =>
    needle ? entries.filter((entry) => `${t(entry.title)} ${t(entry.body)}`.toLowerCase().includes(needle)) : entries

  const quick = filter(quickEntries)
  const faq = filter(faqEntries)
  const shortcuts = filter(shortcutEntries)
  const nothing = quick.length + faq.length + shortcuts.length === 0

  const copyDiagnostics = async () => {
    const details = [
      `DocSQL ${import.meta.env.MODE}`,
      `lang=${lang}`,
      `mode=${mode}`,
      `accent=${accent}`,
      `theme=${dark ? 'dark' : 'light'}`,
      `viewport=${window.innerWidth}x${window.innerHeight}`,
      `ua=${navigator.userAgent}`,
    ].join('\n')
    try {
      await navigator.clipboard.writeText(details)
      onToast(t('help.diagCopied'))
    } catch {
      onToast(t('help.diagSub'))
    }
  }

  const renderList = (entries: Entry[], variant: 'card' | 'row') => (
    <ul className={`help-list help-list-${variant}`}>
      {entries.map((entry) => (
        <li key={entry.title}>
          {variant === 'row' ? <kbd>{t(entry.title)}</kbd> : <strong>{t(entry.title)}</strong>}
          <span>{t(entry.body)}</span>
        </li>
      ))}
    </ul>
  )

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section className="sql-modal help-modal" role="dialog" aria-modal="true" aria-labelledby="help-title">
        <div className="modal-heading">
          <div>
            <span className="eyebrow">{t('help.eyebrow')}</span>
            <h2 id="help-title">{t('help.title')}</h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label={t('help.close')} title={t('help.close')}>
            <X size={17} />
          </button>
        </div>
        <p className="relationship-modal-copy">{t('help.subtitle')}</p>

        <label className="library-search help-search">
          <Search size={16} />
          <input
            aria-label={t('help.search')}
            placeholder={t('help.searchPlaceholder')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>

        <div className="help-body">
          {nothing ? (
            <div className="result-empty">
              <div className="result-empty-icon"><Search size={16} /></div>
              <strong>{t('help.noMatch', { query: query.trim() })}</strong>
              <span>{t('help.searchPlaceholder')}</span>
            </div>
          ) : (
            <>
              {quick.length > 0 && (
                <section className="help-section">
                  <h3><Sparkles size={15} /> {t('help.quick')}</h3>
                  {renderList(quick, 'card')}
                </section>
              )}
              {faq.length > 0 && (
                <section className="help-section">
                  <h3>{t('help.faq')}</h3>
                  {renderList(faq, 'card')}
                </section>
              )}
              {shortcuts.length > 0 && (
                <section className="help-section">
                  <h3>{t('help.shortcuts')}</h3>
                  {renderList(shortcuts, 'row')}
                </section>
              )}
            </>
          )}
        </div>

        <footer className="modal-footer help-footer">
          <span><Sparkles size={13} /> {t('help.diagSub')}</span>
          <div>
            <button type="button" className="button button-secondary" onClick={() => void copyDiagnostics()}>
              <Copy size={14} /> {t('help.diagCopy')}
            </button>
            <button type="button" className="button button-primary" onClick={onOpenDocs}>
              <BookOpen size={14} /> {t('help.openDocs')}
            </button>
          </div>
        </footer>
      </section>
    </div>
  )
}

