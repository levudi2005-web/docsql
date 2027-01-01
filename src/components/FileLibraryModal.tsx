import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import {
  AlertCircle,
  Check,
  Download,
  FileCode2,
  FileImage,
  FileText,
  FolderOpen,
  HardDriveDownload,
  Loader2,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { useUserAuth } from '../auth/UserAuth'
import { useI18n, type TranslationKey } from '../i18n'
import { ApiError } from '../lib/api'
import {
  deleteFile,
  downloadFile,
  fileFormats,
  formatBytes,
  formatFromName,
  labelForFormat,
  listFiles,
  renameFile,
  uploadFile,
  type LibraryFile,
  type LibraryFileFormat,
} from '../lib/files'
import { Link } from '../lib/router'

const PAGE_SIZE = 40

const formatIcons: Record<LibraryFile['format'], typeof FileCode2> = {
  sql: FileCode2,
  json: FileCode2,
  html: FileCode2,
  txt: FileText,
  csv: FileText,
  md: FileText,
  png: FileImage,
  pdf: FileText,
}

/** Lỗi API → khoá dịch, có bảng dự phòng chung. */
function errorKey(failure: unknown): TranslationKey {
  const code = failure instanceof ApiError ? failure.code : ''
  const known: Record<string, TranslationKey> = {
    format_invalid: 'files.err.format_invalid',
    file_too_large: 'files.err.file_too_large',
    file_signature_mismatch: 'files.err.file_signature_mismatch',
    file_not_text: 'files.err.file_not_text',
    empty_file: 'files.err.empty_file',
    storage_unavailable: 'files.err.storage_unavailable',
    not_found: 'files.err.not_found',
  }
  return known[code] ?? 'files.failed'
}

type FileLibraryModalProps = {
  onClose: () => void
  onToast: (message: string) => void
}

/**
 * Kho SQL — nơi lưu và quản lý tệp văn bản (SQL, TXT, JSON, CSV, Markdown, HTML).
 *
 * Danh sách đọc từ `/api/files` (metadata + nội dung đều ở D1 — không còn R2).
 * Mọi thao tác đều đi qua backend và được kiểm tra quyền sở hữu ở đó, giao diện
 * không giữ bản sao nào của tệp. Tệp cũ (PNG/PDF từ thời R2) chỉ xem/xoá được.
 */
export function FileLibraryModal({ onClose, onToast }: FileLibraryModalProps) {
  const { t } = useI18n()
  const { status } = useUserAuth()
  const [files, setFiles] = useState<LibraryFile[]>([])
  const [total, setTotal] = useState(0)
  const [quota, setQuota] = useState({ used: 0, max: 0 })
  const [query, setQuery] = useState('')
  const [format, setFormat] = useState<LibraryFileFormat | 'all'>('all')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [renamingId, setRenamingId] = useState('')
  const [renameValue, setRenameValue] = useState('')
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [onClose])

  const load = useCallback(async (offset = 0, append = false) => {
    if (status !== 'authenticated') {
      setLoading(false)
      return
    }
    setLoading(true)
    setError('')
    try {
      const result = await listFiles({ query, format, limit: PAGE_SIZE, offset })
      setFiles((current) => (append ? [...current, ...result.files] : result.files))
      setTotal(result.total)
      setQuota(result.quota)
    } catch (failure) {
      setError(t(errorKey(failure)))
      if (!append) setFiles([])
    } finally {
      setLoading(false)
    }
  }, [format, query, status, t])

  // Tìm kiếm/gõ tới đâu lọc tới đó nhưng vẫn hoãn 250ms để không dội API.
  useEffect(() => {
    const timer = window.setTimeout(() => void load(0, false), 250)
    return () => window.clearTimeout(timer)
  }, [load])

  const upload = async (event: ChangeEvent<HTMLInputElement>) => {
    const picked = event.target.files?.[0]
    event.target.value = ''
    if (!picked || busy) return
    const detected = formatFromName(picked.name)
    if (!detected) {
      onToast(t('files.err.format_invalid'))
      return
    }
    setBusy(true)
    try {
      const saved = await uploadFile({ file: picked, name: picked.name, format: detected, source: 'upload' })
      onToast(t('files.uploaded', { name: saved.name }))
      await load(0, false)
    } catch (failure) {
      onToast(t(errorKey(failure)))
    } finally {
      setBusy(false)
    }
  }

  const startRename = (file: LibraryFile) => {
    setRenamingId(file.id)
    setRenameValue(file.name)
  }

  const commitRename = async (file: LibraryFile) => {
    const next = renameValue.trim()
    if (!next || next === file.name) {
      setRenamingId('')
      return
    }
    setBusy(true)
    try {
      const result = await renameFile(file.id, next)
      setFiles((current) => current.map((item) => (item.id === file.id ? result.file : item)))
      onToast(t('files.renamed', { name: result.file.name }))
      setRenamingId('')
    } catch (failure) {
      onToast(t(errorKey(failure)))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (file: LibraryFile) => {
    if (busy) return
    if (!window.confirm(t('files.deleteConfirm', { name: file.name }))) return
    setBusy(true)
    try {
      await deleteFile(file.id)
      setFiles((current) => current.filter((item) => item.id !== file.id))
      setTotal((current) => Math.max(0, current - 1))
      setQuota((current) => ({ ...current, used: Math.max(0, current.used - 1) }))
      onToast(t('files.deleted', { name: file.name }))
    } catch (failure) {
      onToast(t(errorKey(failure)))
    } finally {
      setBusy(false)
    }
  }

  const download = async (file: LibraryFile) => {
    try {
      await downloadFile(file)
    } catch (failure) {
      onToast(t(errorKey(failure)))
    }
  }

  const filters = useMemo(
    () => [{ id: 'all' as const, label: t('files.filter.all') }, ...fileFormats.map((id) => ({ id, label: id.toUpperCase() }))],
    [t],
  )

  const signedIn = status === 'authenticated'

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section className="sql-modal files-modal" role="dialog" aria-modal="true" aria-labelledby="files-title">
        <div className="modal-heading">
          <div>
            <span className="eyebrow"><FolderOpen size={13} /> {t('files.open')}</span>
            <h2 id="files-title">{t('files.title')}</h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label={t('files.close')} title={t('files.close')}>
            <X size={17} />
          </button>
        </div>
        <p className="relationship-modal-copy">{t('files.subtitle')}</p>

        {!signedIn ? (
          <div className="files-notice">
            <AlertCircle size={15} />
            <span>{t('files.signIn')}</span>
            <Link to="/login" className="files-notice-link">{t('auth.login.submit')}</Link>
          </div>
        ) : (
          <>
            <div className="files-toolbar">
              <label className="files-search">
                <Search size={14} />
                <input
                  type="search"
                  value={query}
                  placeholder={t('files.search')}
                  aria-label={t('files.search')}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
              <div className="files-filters" role="group" aria-label={t('files.filter.aria')}>
                {filters.map((item) => (
                  <button
                    type="button"
                    key={item.id}
                    className={`files-filter${format === item.id ? ' is-active' : ''}`}
                    aria-pressed={format === item.id}
                    onClick={() => setFormat(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <span className="files-quota" title={t('files.quota', { used: quota.used, max: quota.max })}>
                <HardDriveDownload size={13} /> {t('files.quota', { used: quota.used, max: quota.max })}
              </span>
              <button
                type="button"
                className="button button-secondary files-upload"
                disabled={busy}
                onClick={() => fileInputRef.current?.click()}
              >
                {busy ? <Loader2 size={14} className="spin" /> : <Upload size={14} />}
                <span>{busy ? t('files.uploading') : t('files.upload')}</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                className="files-file-input"
                accept=".sql,.ddl,.txt,.json,.csv,.md,.html,.htm,application/sql,text/plain,application/json,text/csv,text/markdown,text/html"
                onChange={(event) => void upload(event)}
                tabIndex={-1}
              />
              <button
                type="button"
                className="icon-button files-refresh"
                aria-label={t('files.loading')}
                title={t('files.loading')}
                onClick={() => void load(0, false)}
              >
                <RefreshCw size={15} className={loading ? 'spin' : ''} />
              </button>
            </div>

            <div className="files-body">
              {loading && !files.length ? (
                <p className="files-state"><Loader2 size={15} className="spin" /> {t('files.loading')}</p>
              ) : error ? (
                <p className="files-state files-state-error" role="alert"><AlertCircle size={15} /> {error}</p>
              ) : !files.length ? (
                <p className="files-state">{query.trim() || format !== 'all' ? t('files.noMatch') : t('files.empty')}</p>
              ) : (
                <ul className="files-list">
                  {files.map((file) => {
                    const Icon = formatIcons[file.format]
                    const renaming = renamingId === file.id
                    return (
                      <li className="files-item" key={file.id}>
                        <span className={`files-badge files-badge-${file.format}`}><Icon size={15} /></span>
                        <div className="files-item-copy">
                          {renaming ? (
                            <form
                              className="files-rename"
                              onSubmit={(event) => {
                                event.preventDefault()
                                void commitRename(file)
                              }}
                            >
                              <input
                                autoFocus
                                value={renameValue}
                                aria-label={t('files.renameLabel')}
                                maxLength={120}
                                onChange={(event) => setRenameValue(event.target.value)}
                                onKeyDown={(event) => {
                                  if (event.key === 'Escape') setRenamingId('')
                                }}
                              />
                              <button type="submit" className="files-inline-button is-primary" aria-label={t('files.renameSave')} title={t('files.renameSave')}>
                                <Check size={14} />
                              </button>
                              <button type="button" className="files-inline-button" aria-label={t('files.renameCancel')} title={t('files.renameCancel')} onClick={() => setRenamingId('')}>
                                <X size={14} />
                              </button>
                            </form>
                          ) : (
                            <strong className="files-item-name">{file.name}</strong>
                          )}
                          <span className="files-item-meta">
                            {labelForFormat(file.format)} · {formatBytes(file.sizeBytes)} · {t('files.createdAt')} {new Date(file.createdAt * 1000).toLocaleString()}
                          </span>
                          {!file.hasContent && (
                            <span className="files-item-meta files-legacy-note">{t('files.contentUnavailable')}</span>
                          )}
                          {file.preview && (
                            <details className="files-preview">
                              <summary>{t('files.previewOf', { name: file.name })}</summary>
                              <p>{file.preview}</p>
                            </details>
                          )}
                        </div>
                        <div className="files-item-actions">
                          <button
                            type="button"
                            className="files-inline-button"
                            aria-label={t('files.download')}
                            title={file.hasContent ? t('files.download') : t('files.contentUnavailable')}
                            disabled={!file.hasContent || busy}
                            onClick={() => void download(file)}
                          >
                            <Download size={15} />
                          </button>
                          <button type="button" className="files-inline-button" aria-label={t('files.rename')} title={t('files.rename')} onClick={() => startRename(file)} disabled={busy}>
                            <Pencil size={15} />
                          </button>
                          <button type="button" className="files-inline-button is-danger" aria-label={t('files.delete')} title={t('files.delete')} onClick={() => void remove(file)} disabled={busy}>
                            <Trash2 size={15} />
                          </button>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              )}
              {files.length > 0 && files.length < total && (
                <button type="button" className="button button-secondary files-more" disabled={loading} onClick={() => void load(files.length, true)}>
                  {loading ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
                  <span>{t('files.more')}</span>
                </button>
              )}
            </div>
          </>
        )}
      </section>
    </div>
  )
}
