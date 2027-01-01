import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { AlertCircle, Inbox, LoaderCircle, RefreshCw, X } from 'lucide-react'
import { authErrorKey } from '../../auth/messages'
import { useI18n } from '../../i18n'
import { api } from '../../lib/api'

/**
 * Khối dùng chung của khu vực quản trị: nạp dữ liệu thật từ API, thẻ, bảng,
 * huy hiệu, công tắc và biểu đồ SVG. Không có số liệu giả — mọi con số đều đến
 * từ phản hồi của Worker.
 */

/** Nạp dữ liệu quản trị; `path = null` thì tạm dừng (dùng cho tab chưa mở). */
// oxlint-disable-next-line react/only-export-components
export function useAdminData<T>(path: string | null) {
  const { t } = useI18n()
  const [data, setData] = useState<T | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const reload = useCallback(async () => {
    if (!path) return
    setLoading(true)
    try {
      setData(await api.get<T>(path))
      setError('')
    } catch (failure) {
      setError(t(authErrorKey(failure)))
    } finally {
      setLoading(false)
    }
  }, [path, t])

  useEffect(() => {
    void reload()
  }, [reload])

  return { data, loading, error, reload, setData }
}

// oxlint-disable-next-line react/only-export-components
export function formatNumber(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—'
  return new Intl.NumberFormat('vi-VN').format(Math.round(value))
}

/** Micro-USD → chuỗi USD; `null` = chưa có bảng giá nên không hiển thị số bịa. */
// oxlint-disable-next-line react/only-export-components
export function formatMicros(micros: number | null | undefined): string {
  if (micros === null || micros === undefined) return '—'
  const usd = micros / 1_000_000
  return `$${usd.toFixed(usd < 0.01 ? 6 : 4)}`
}

// oxlint-disable-next-line react/only-export-components
export function formatDuration(ms: number | null | undefined): string {
  if (!ms) return '—'
  if (ms < 1_000) return `${Math.round(ms)} ms`
  return `${(ms / 1_000).toFixed(2)} s`
}

// oxlint-disable-next-line react/only-export-components
export function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86_400)
  const hours = Math.floor((seconds % 86_400) / 3_600)
  const minutes = Math.floor((seconds % 3_600) / 60)
  if (days > 0) return `${days}d ${hours}h ${minutes}m`
  if (hours > 0) return `${hours}h ${minutes}m`
  return `${minutes}m`
}

// oxlint-disable-next-line react/only-export-components
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

export function AdminPageHead({ title, hint, actions }: { title: string; hint?: string; actions?: ReactNode }) {
  return (
    <header className="adm-pagehead">
      <div>
        <h1>{title}</h1>
        {hint && <p>{hint}</p>}
      </div>
      {actions && <div className="adm-pagehead-actions">{actions}</div>}
    </header>
  )
}

export function AdminCard({
  title,
  subtitle,
  actions,
  children,
  tone,
}: {
  title?: string
  subtitle?: string
  actions?: ReactNode
  children: ReactNode
  tone?: 'danger' | 'warning'
}) {
  return (
    <section className={`adm-card${tone ? ` is-${tone}` : ''}`}>
      {(title || actions) && (
        <header className="adm-cardhead">
          <div>
            {title && <h2>{title}</h2>}
            {subtitle && <p>{subtitle}</p>}
          </div>
          {actions && <div className="adm-cardhead-actions">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  )
}

export function AdminStat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: string; tone?: 'ok' | 'warn' | 'danger' }) {
  return (
    <div className={`adm-stat${tone ? ` is-${tone}` : ''}`}>
      <span className="adm-statlabel">{label}</span>
      <span className="adm-statvalue">{value}</span>
      {hint && <span className="adm-stathint">{hint}</span>}
    </div>
  )
}

export function AdminBadge({ tone, children }: { tone?: 'ok' | 'warn' | 'danger' | 'muted' | 'accent'; children: ReactNode }) {
  return <span className={`adm-badge${tone ? ` is-${tone}` : ''}`}>{children}</span>
}

export function AdminNote({ tone, children }: { tone?: 'danger' | 'ok' | 'warn'; children: ReactNode }) {
  return (
    <p className={`adm-alert${tone ? ` is-${tone}` : ''}`} role={tone === 'danger' ? 'alert' : 'status'}>
      <AlertCircle size={14} />
      <span>{children}</span>
    </p>
  )
}

export function AdminEmpty({ hint }: { hint?: string }) {
  const { t } = useI18n()
  return (
    <p className="adm-empty">
      <Inbox size={16} />
      <span>{hint ?? t('adm.empty')}</span>
    </p>
  )
}

export function AdminLoading() {
  const { t } = useI18n()
  return (
    <p className="adm-empty">
      <LoaderCircle size={16} className="spin" />
      <span>{t('adm.loading')}</span>
    </p>
  )
}

export function AdminRefresh({ onClick, busy }: { onClick: () => void; busy?: boolean }) {
  const { t } = useI18n()
  return (
    <button type="button" className="adm-btn" onClick={onClick} disabled={busy}>
      <RefreshCw size={13} className={busy ? 'spin' : undefined} />
      {t('adm.refresh')}
    </button>
  )
}

export type AdminColumn<T> = {
  key: string
  label: string
  render?: (row: T) => ReactNode
  mono?: boolean
  align?: 'right'
}

export function AdminTable<T extends Record<string, unknown>>({
  columns,
  rows,
  rowKey,
  empty,
}: {
  columns: AdminColumn<T>[]
  rows: T[]
  rowKey: (row: T, index: number) => string
  empty?: string
}) {
  if (!rows.length) return <AdminEmpty hint={empty} />
  return (
    <div className="adm-table-wrap">
      <table className="adm-table">
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.key} className={column.align === 'right' ? 'is-right' : undefined}>
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={rowKey(row, index)}>
              {columns.map((column) => (
                <td
                  key={column.key}
                  className={`${column.mono ? 'adm-mono' : ''}${column.align === 'right' ? ' is-right' : ''}`.trim() || undefined}
                >
                  {column.render ? column.render(row) : String(row[column.key] ?? '—')}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function AdminToggle({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean
  onChange: (next: boolean) => void
  label: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={`adm-switch${checked ? ' is-on' : ''}`}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="adm-switch-knob" />
    </button>
  )
}

export function AdminModal({
  open,
  title,
  onClose,
  children,
  footer,
}: {
  open: boolean
  title: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
}) {
  const { t } = useI18n()
  if (!open) return null
  return (
    <div className="adm-modal" role="dialog" aria-modal="true" aria-label={title}>
      <button type="button" className="adm-modal-scrim" aria-label={t('adm.modal.close')} onClick={onClose} />
      <div className="adm-modal-panel">
        <header className="adm-modal-head">
          <h2>{title}</h2>
          <button type="button" className="adm-iconbtn" aria-label={t('adm.modal.close')} onClick={onClose}>
            <X size={15} />
          </button>
        </header>
        <div className="adm-modal-body">{children}</div>
        {footer && <footer className="adm-modal-foot">{footer}</footer>}
      </div>
    </div>
  )
}

export type ChartPoint = { label: string; value: number; danger?: number }

/** Biểu đồ cột SVG thuần: cột chính (thành công) và cột lỗi xếp trên cùng. */
export function AdminBarChart({ points, height = 132 }: { points: ChartPoint[]; height?: number }) {
  const { t } = useI18n()
  if (!points.length) return <AdminEmpty hint={t('adm.chart.empty')} />
  const max = Math.max(1, ...points.map((point) => point.value + (point.danger ?? 0)))
  return (
    <div className="adm-chart">
      <div className="adm-chart-plot" style={{ height }}>
        {points.map((point) => {
          const total = point.value + (point.danger ?? 0)
          const okHeight = (point.value / max) * 100
          const errHeight = ((point.danger ?? 0) / max) * 100
          return (
            <div
              className="adm-chart-col"
              key={point.label}
              title={`${point.label}: ${total}${point.danger ? ` (${point.danger} lỗi)` : ''}`}
            >
              <div className="adm-chart-stack">
                {point.danger ? <span className="adm-chart-bar is-danger" style={{ height: `${errHeight}%` }} /> : null}
                <span className="adm-chart-bar" style={{ height: `${okHeight}%` }} />
              </div>
              <span className="adm-chart-label">{point.label.slice(5)}</span>
            </div>
          )
        })}
      </div>
      <div className="adm-chart-legend">
        <span><i className="adm-dot" />{t('adm.chart.success')}</span>
        <span><i className="adm-dot is-danger" />{t('adm.chart.error')}</span>
      </div>
    </div>
  )
}

export function AdminField({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="adm-field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  )
}
