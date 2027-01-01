import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Download, FileCode2, FileImage, FileText, FolderOpen, Loader2 } from 'lucide-react'
import { useI18n, type TranslationKey } from '../i18n'
import { ApiError } from '../lib/api'
import { buildExportFile, runExport, type ExportFormat, type ExportSource } from '../lib/export'
import { saveExportToLibrary } from '../lib/files'

type Option = {
  format: ExportFormat
  labelKey: TranslationKey
  hintKey: TranslationKey
  icon: typeof FileCode2
}

const options: Option[] = [
  { format: 'html', labelKey: 'exp.html', hintKey: 'exp.htmlHint', icon: FileCode2 },
  { format: 'png', labelKey: 'exp.png', hintKey: 'exp.pngHint', icon: FileImage },
  { format: 'pdf', labelKey: 'exp.pdf', hintKey: 'exp.pdfHint', icon: FileText },
]

type ExportMenuProps = {
  /** Dựng nguồn xuất tại thời điểm bấm — luôn lấy dữ liệu mới nhất. */
  getSource: () => ExportSource
  onToast: (message: string) => void
  disabled?: boolean
  /** Biến thể nút: `ghost` cho toolbar, `solid` cho thanh hành động chính. */
  variant?: 'ghost' | 'solid'
}

/**
 * Menu Xuất dùng chung: HTML · PNG · PDF. Không có nút giả — mỗi lựa chọn gọi
 * `runExport` (tạo tệp và tải về ngay trong trình duyệt) và báo kết quả thật
 * qua toast. Tệp nhị phân (PNG/PDF) không được lưu lên máy chủ.
 */
export function ExportMenu({ getSource, onToast, disabled = false, variant = 'ghost' }: ExportMenuProps) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<ExportFormat | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)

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

  const handleExport = async (format: ExportFormat) => {
    if (busy) return
    setBusy(format)
    try {
      const filename = await runExport(format, getSource())
      onToast(t('exp.done', { file: filename }))
      setOpen(false)
    } catch {
      onToast(t('exp.failed'))
    } finally {
      setBusy(null)
    }
  }

  /**
   * Lưu bản xuất vào Kho SQL. Kho SQL giờ nằm trong D1 nên chỉ nhận tệp văn bản
   * (HTML). PNG/PDF là tệp nhị phân: tạo xong thì tải về máy ngay và nói rõ là
   * không lưu vào D1 — không giả vờ lưu được.
   */
  const handleSaveToLibrary = async (format: ExportFormat) => {
    if (busy) return
    if (format !== 'html') {
      setBusy(format)
      try {
        const filename = await runExport(format, getSource())
        onToast(t('files.binaryLocal', { file: filename }))
        setOpen(false)
      } catch {
        onToast(t('exp.failed'))
      } finally {
        setBusy(null)
      }
      return
    }
    setBusy(format)
    try {
      const source = getSource()
      const { blob, filename } = await buildExportFile('html', source)
      const baseName = filename.replace(/\.html$/i, '')
      const saved = await saveExportToLibrary(blob, baseName, 'html', 'export-menu')
      onToast(t('files.saved', { name: saved.name }))
      setOpen(false)
    } catch (failure) {
      const code = failure instanceof ApiError ? failure.code : ''
      if (code === 'unauthenticated') onToast(t('files.signIn'))
      else if (code === 'storage_unavailable') onToast(t('files.err.storage_unavailable'))
      else onToast(t('files.failed'))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="export-menu" ref={wrapRef}>
      <button
        type="button"
        className={`button ${variant === 'solid' ? 'button-primary' : 'button-secondary'} export-trigger`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('exp.menu')}
        title={t('exp.menu')}
        disabled={disabled || busy !== null}
        onClick={() => setOpen((current) => !current)}
      >
        {busy ? <Loader2 size={14} className="spin" /> : <Download size={14} />}
        <span>{t('exp.button')}</span>
        <ChevronDown size={13} />
      </button>
      {open && (
        <div className="export-dropdown" role="menu" aria-label={t('exp.menu')}>
          {options.map(({ format, labelKey, hintKey, icon: Icon }) => (
            <button
              type="button"
              role="menuitem"
              key={format}
              className="export-option"
              disabled={busy !== null}
              onClick={() => void handleExport(format)}
            >
              <span className="export-option-icon">
                {busy === format ? <Loader2 size={14} className="spin" /> : <Icon size={14} />}
              </span>
              <span className="export-option-copy">
                <strong>{t(labelKey)}</strong>
                <small>{busy === format ? t('exp.working') : t(hintKey)}</small>
              </span>
            </button>
          ))}
          <div className="export-divider" role="separator" />
          <div className="export-library">
            <span className="export-library-label">
              <FolderOpen size={12} /> {t('files.save')}
            </span>
            <div className="export-library-row">
              {options.map(({ format }) => (
                <button
                  type="button"
                  role="menuitem"
                  key={`save-${format}`}
                  className="export-library-button"
                  disabled={busy !== null}
                  title={format === 'html' ? t('files.saveHint') : t('files.binaryHint')}
                  onClick={() => void handleSaveToLibrary(format)}
                >
                  {busy === format ? <Loader2 size={12} className="spin" /> : <span>{format.toUpperCase()}</span>}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
