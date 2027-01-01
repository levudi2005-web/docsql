import type { TranslationKey } from './i18n'

export type Accent = 'cobalt' | 'violet' | 'teal' | 'amber' | 'rose'

/** Cobalt is the product default: one technical signal colour, everything else neutral. */
export const DEFAULT_ACCENT: Accent = 'cobalt'

export const accents: Array<{ id: Accent; labelKey: TranslationKey; swatch: [string, string] }> = [
  { id: 'cobalt', labelKey: 'accent.cobalt', swatch: ['#3B82F6', '#2563EB'] },
  { id: 'violet', labelKey: 'accent.violet', swatch: ['#7C5CF0', '#5B3FD6'] },
  { id: 'teal', labelKey: 'accent.teal', swatch: ['#0EA5A5', '#0F766E'] },
  { id: 'amber', labelKey: 'accent.amber', swatch: ['#D97706', '#B45309'] },
  { id: 'rose', labelKey: 'accent.rose', swatch: ['#E11D48', '#BE123C'] },
]

export type ThemeMode = 'light' | 'dark' | 'system'

export const themeModes: Array<{ id: ThemeMode; labelKey: TranslationKey }> = [
  { id: 'light', labelKey: 'top.modeLight' },
  { id: 'dark', labelKey: 'top.modeDark' },
  { id: 'system', labelKey: 'top.modeSystem' },
]

export type AppSettings = {
  accent: Accent
  mode: ThemeMode
}

const STORAGE_KEY = 'docsql.settings'

const fallbackSettings: AppSettings = { accent: DEFAULT_ACCENT, mode: 'system' }

/** The operating system preference, used by the "system" appearance mode. */
export function systemPrefersDark(): boolean {
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  } catch {
    return false
  }
}

/** Turns the stored mode into the concrete light/dark state every component consumes. */
export function resolveDark(mode: ThemeMode, systemDark: boolean): boolean {
  if (mode === 'system') return systemDark
  return mode === 'dark'
}

export function readSettings(): AppSettings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as { accent?: unknown; mode?: unknown; dark?: unknown }
      // An accent removed from the preset list (e.g. the old `coral`) falls back to the default.
      const accent = accents.some((item) => item.id === parsed.accent) ? (parsed.accent as Accent) : DEFAULT_ACCENT
      // Older builds stored a boolean `dark`; migrate it to the matching mode.
      const mode = themeModes.some((item) => item.id === parsed.mode)
        ? (parsed.mode as ThemeMode)
        : typeof parsed.dark === 'boolean'
          ? parsed.dark
            ? 'dark'
            : 'light'
          : fallbackSettings.mode
      return { accent, mode }
    }
  } catch {
    // ignore unreadable storage and use defaults
  }
  return fallbackSettings
}

export function writeSettings(settings: AppSettings) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings))
  } catch {
    // ignore write failures (private mode, quota)
  }
}
