export function uid(prefix = 'id'): string {
  const random = Math.random().toString(36).slice(2, 8)
  return `${prefix}_${Date.now().toString(36)}_${random}`
}

export function cloneModel<T>(value: T): T {
  if (typeof structuredClone === 'function') return structuredClone(value)
  return JSON.parse(JSON.stringify(value)) as T
}

export function quoteIdentifier(name: string, quote: '`' | '"' | '['): string {
  const simple = /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)
  if (simple) return name
  if (quote === '[') return `[${name.replace(/]/g, ']]')}]`
  if (quote === '`') return `\`${name.replace(/`/g, '``')}\``
  return `"${name.replace(/"/g, '""')}"`
}

export function stripQuotes(value: string): string {
  const trimmed = value.trim()
  if ((trimmed.startsWith('`') && trimmed.endsWith('`')) || (trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    return trimmed.slice(1, -1).replace(/``/g, '`').replace(/""/g, '"').replace(/]]/g, ']')
  }
  return trimmed
}

export function splitTopLevel(value: string, delimiter = ','): string[] {
  const parts: string[] = []
  let current = ''
  let depth = 0
  let quote: string | null = null
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i]
    const next = value[i + 1]
    if (quote) {
      current += char
      if (char === '\\' && quote !== ']' && i + 1 < value.length) {
        current += next
        i += 1
      } else if (quote === ']' && char === ']' && next === ']') {
        current += next
        i += 1
      } else if (char === quote) {
        quote = null
      }
      continue
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char
      current += char
      continue
    }
    if (char === '[') {
      quote = ']'
      current += char
      continue
    }
    if (char === '(') depth += 1
    if (char === ')') depth -= 1
    if (char === delimiter && depth === 0) {
      if (current.trim()) parts.push(current.trim())
      current = ''
    } else {
      current += char
    }
  }
  if (current.trim()) parts.push(current.trim())
  return parts
}

export function findMatchingParen(value: string, openIndex: number): number {
  let depth = 0
  let quote: string | null = null
  for (let i = openIndex; i < value.length; i += 1) {
    const char = value[i]
    if (quote) {
      if (char === '\\' && quote !== ']') {
        i += 1
      } else if (quote === ']' && char === ']' && value[i + 1] === ']') {
        i += 1
      } else if (char === quote) {
        quote = null
      }
      continue
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char
      continue
    }
    if (char === '[') {
      quote = ']'
      continue
    }
    if (char === '(') depth += 1
    if (char === ')') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

export function lineDiff(before: string, after: string): Array<{ type: 'same' | 'add' | 'remove'; text: string }> {
  const a = before.split(/\r?\n/)
  const b = after.split(/\r?\n/)
  const n = a.length
  const m = b.length
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  const result: Array<{ type: 'same' | 'add' | 'remove'; text: string }> = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      result.push({ type: 'same', text: a[i] })
      i += 1
      j += 1
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      result.push({ type: 'remove', text: a[i] })
      i += 1
    } else {
      result.push({ type: 'add', text: b[j] })
      j += 1
    }
  }
  while (i < n) {
    result.push({ type: 'remove', text: a[i] })
    i += 1
  }
  while (j < m) {
    result.push({ type: 'add', text: b[j] })
    j += 1
  }
  return result
}

export function safeName(value: string): string {
  return value.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^(\d)/, '_$1').toLowerCase()
}

export function titleCase(value: string): string {
  return value.replace(/(^|[\s_-])(\w)/g, (_, __, char: string) => ` ${char.toUpperCase()}`).trim()
}
