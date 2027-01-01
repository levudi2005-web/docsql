/**
 * Adaptive colour helpers (WCAG 2.2 AA).
 *
 * Semantic tokens cover every surface the product ships with. These helpers are
 * the fallback for colours that come from data or from the user (accent
 * swatches, user-picked table colours): given any background, they pick the
 * foreground that stays readable and never let text sink into its surface.
 */

export type Rgb = { r: number; g: number; b: number }

const DARK_INK: Rgb = { r: 0x24, g: 0x20, b: 0x33 } // --text-primary
const LIGHT_INK: Rgb = { r: 0xff, g: 0xff, b: 0xff } // --text-inverse

const DARK_INK_HEX = '#242033'
const LIGHT_INK_HEX = '#ffffff'

/** Parses #rgb, #rrggbb, rgb() and rgba() into 0–255 channels. */
export function parseColor(input: string): Rgb | null {
  const value = input.trim().toLowerCase()
  if (value.startsWith('#')) {
    const hex = value.slice(1)
    if (hex.length === 3) {
      return {
        r: Number.parseInt(hex[0] + hex[0], 16),
        g: Number.parseInt(hex[1] + hex[1], 16),
        b: Number.parseInt(hex[2] + hex[2], 16),
      }
    }
    if (hex.length === 6) {
      return {
        r: Number.parseInt(hex.slice(0, 2), 16),
        g: Number.parseInt(hex.slice(2, 4), 16),
        b: Number.parseInt(hex.slice(4, 6), 16),
      }
    }
    return null
  }
  const match = value.match(/^rgba?\(([^)]+)\)$/)
  if (!match) return null
  const parts = match[1].split(/[,/\s]+/).filter(Boolean).map(Number)
  if (parts.length < 3 || parts.some((part) => Number.isNaN(part))) return null
  return { r: parts[0], g: parts[1], b: parts[2] }
}

function channel(value: number): number {
  const ratio = value / 255
  return ratio <= 0.03928 ? ratio / 12.92 : ((ratio + 0.055) / 1.055) ** 2.4
}

/** Relative luminance as defined by WCAG 2.x. */
export function relativeLuminance(color: Rgb): number {
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b)
}

/** Contrast ratio between two colours, from 1 (identical) to 21 (black on white). */
export function contrastRatio(first: Rgb, second: Rgb): number {
  const a = relativeLuminance(first)
  const b = relativeLuminance(second)
  const lighter = Math.max(a, b)
  const darker = Math.min(a, b)
  return (lighter + 0.05) / (darker + 0.05)
}

/**
 * Foreground colour for an arbitrary background.
 * Returns the darker or lighter ink — whichever reads better — so text never
 * sinks into the surface. Mid-tone backgrounds where neither ink reaches 4.5:1
 * should get a scrim token (see DESIGN_SYSTEM.md §Adaptive colour) instead of
 * being used as a text background directly.
 */
export function readableInk(background: string): string {
  const base = parseColor(background)
  if (!base) return DARK_INK_HEX
  return contrastRatio(base, DARK_INK) >= contrastRatio(base, LIGHT_INK) ? DARK_INK_HEX : LIGHT_INK_HEX
}

/** True when the pair clears the WCAG 2.2 AA threshold (4.5:1 by default). */
export function meetsContrast(background: string, foreground: string, minimum = 4.5): boolean {
  const base = parseColor(background)
  const ink = parseColor(foreground)
  if (!base || !ink) return false
  return contrastRatio(base, ink) >= minimum
}

/** Convenience wrapper for swatch pickers: reads the darkest stop of a gradient. */
export function readableInkForGradient(from: string, to: string): string {
  const parsed = parseColor(to) ?? parseColor(from)
  if (!parsed) return LIGHT_INK_HEX
  const hex = `#${[parsed.r, parsed.g, parsed.b].map((part) => part.toString(16).padStart(2, '0')).join('')}`
  return readableInk(hex)
}
