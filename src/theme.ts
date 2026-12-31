import type { TranslationKey } from './i18n'

export type Accent = 'coral' | 'violet' | 'mint' | 'amber' | 'rose'

export const accents: Array<{ id: Accent; labelKey: TranslationKey; swatch: [string, string] }> = [
  { id: 'coral', labelKey: 'accent.coral', swatch: ['#F6A48D', '#EE8371'] },
  { id: 'violet', labelKey: 'accent.violet', swatch: ['#9C8CF0', '#7C68DE'] },
  { id: 'mint', labelKey: 'accent.mint', swatch: ['#6FD3BE', '#45B49E'] },
  { id: 'amber', labelKey: 'accent.amber', swatch: ['#F7BE6A', '#EBA23C'] },
  { id: 'rose', labelKey: 'accent.rose', swatch: ['#F091B4', '#DE6E96'] },
]

export type AppSettings = {
  accent: Accent
  dark: boolean
}

const STORAGE_KEY = 'docsql.settings'

const fallbackSettings: AppSettings = { accent: 'coral', dark: false }

export function readSettings(): AppSettings {
  let prefersDark = false
  try {
    prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches
  } catch {
    prefersDark = false
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AppSettings>
      const accent = accents.some((item) => item.id === parsed.accent) ? (parsed.accent as Accent) : 'coral'
      return { accent, dark: typeof parsed.dark === 'boolean' ? parsed.dark : prefersDark }
    }
  } catch {
    // ignore unreadable storage and use defaults
  }
  return { ...fallbackSettings, dark: prefersDark }
}

export function writeSettings(settings: AppSettings) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings))
  } catch {
    // ignore write failures (private mode, quota)
  }
}
