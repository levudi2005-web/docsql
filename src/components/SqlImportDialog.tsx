import { useEffect, useMemo, useRef, useState } from 'react'
import { ClipboardPaste, FileUp, FolderOpen, LibraryBig, LockKeyhole, LogIn, ShieldCheck, X } from 'lucide-react'
import { useI18n } from '../i18n'
import { listLibraryItems, useCurrentAccount, useLibraryState } from '../lib/library/store'
import { ACCEPT_ATTRIBUTE, countLines, isReadableSqlFile, MAX_FILE_BYTES } from '../lib/sqlSource'

type ImportSource = 'paste' | 'file' | 'library'

type SqlImportDialogProps = {
  onClose: () => void
  /** Hands the SQL and the name it came from to the diagram parser. */
  onImport: (sql: string, sourceName: string) => void
  /** The library needs an account, so that entry point opens the shared dialog. */
  onOpenLibrary: () => void
  onToast: (message: string) => void
}

/**
 * The Designer's import entry: the same three ways into the diagram that the SQL
 * editor offers — paste it, load a file from the device, or take a saved query
 * out of the personal library. Limits and accepted extensions come from
 * `src/lib/sqlSource.ts`, so both intake points behave identically.
 */
export function SqlImportDialog({ onClose, onImport, onOpenLibrary, onToast }: SqlImportDialogProps) {
  const { t, lang } = useI18n()
  const [source, setSource] = useState<ImportSource>('paste')
  const [text, setText] = useState('')
  const [dragging, setDragging] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const account = useCurrentAccount()
  const state = useLibraryState()
  const items = useMemo(() => (account ? listLibraryItems(state, account.id) : []), [account, state])

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [onClose])

  const formatDate = (iso: string) =>
    new Date(iso).toLocaleDateString(lang === 'vi' ? 'vi-VN' : 'en-US', { day: '2-digit', month: '2-digit', year: 'numeric' })

  const loadFile = async (file?: File) => {
    if (!file) return
    if (!isReadableSqlFile(file)) {
      onToast(t('sql.fileUnsupported'))
      return
    }
    if (file.size > MAX_FILE_BYTES) {
      onToast(t('sql.fileTooLarge', { name: file.name }))
      return
    }
    try {
      const content = await file.text()
      if (!content.trim()) {
        onToast(t('sql.fileEmpty', { name: file.name }))
        return
      }
      onToast(t('sql.fileLoaded', { name: file.name, count: countLines(content) }))
      onImport(content, file.name)
    } catch {
      onToast(t('sql.fileUnreadable', { name: file.name }))
    }
  }

  const submitPaste = () => {
    if (!text.trim()) {
      onToast(t('imp.empty'))
      return
    }
    onImport(text, t('imp.pasteName'))
  }

  const carriesFiles = (event: React.DragEvent<HTMLDivElement>) =>
    Array.from(event.dataTransfer.types).includes('Files')

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section className="sql-modal import-modal" role="dialog" aria-modal="true" aria-labelledby="sql-import-title">
        <div className="modal-heading">
          <div>
            <span className="eyebrow">{t('dz.importSql')}</span>
            <h2 id="sql-import-title">{t('imp.title')}</h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label={t('imp.close')} title={t('imp.close')}>
            <X size={17} />
          </button>
        </div>
        <p className="relationship-modal-copy">{t('imp.lede')}</p>

        <div className="view-tabs import-tabs" role="tablist" aria-label={t('imp.title')}>
          <button
            type="button"
            role="tab"
            aria-selected={source === 'paste'}
            className={`view-tab ${source === 'paste' ? 'view-tab-active' : ''}`}
            onClick={() => setSource('paste')}
          >
            <ClipboardPaste size={14} /> {t('sql.sourceEditor')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={source === 'file'}
            className={`view-tab ${source === 'file' ? 'view-tab-active' : ''}`}
            onClick={() => setSource('file')}
          >
            <FileUp size={14} /> {t('sql.sourceFile')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={source === 'library'}
            className={`view-tab ${source === 'library' ? 'view-tab-active' : ''}`}
            onClick={() => setSource('library')}
          >
            {account ? <LibraryBig size={14} /> : <LockKeyhole size={14} />} {t('sql.sourceLibrary')}
          </button>
        </div>

        {source === 'paste' && (
          <div className="import-panel">
            <label className="form-field">
              <span>{t('imp.pasteLabel')}</span>
              <textarea
                className="import-textarea"
                rows={9}
                spellCheck={false}
                value={text}
                placeholder={t('imp.pastePlaceholder')}
                onChange={(event) => setText(event.target.value)}
              />
            </label>
            <div className="modal-footer">
              <span>{t('lib.lines', { count: text.trim() ? countLines(text) : 0 })}</span>
              <button type="button" className="button button-primary" onClick={submitPaste}>
                <FileUp size={15} /> {t('imp.submit')}
              </button>
            </div>
          </div>
        )}

        {source === 'file' && (
          <div
            className={`import-panel ${dragging ? 'sql-source-dragging' : ''}`}
            onDragOver={(event) => {
              if (!carriesFiles(event)) return
              event.preventDefault()
              setDragging(true)
            }}
            onDragLeave={(event) => {
              if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
              setDragging(false)
            }}
            onDrop={(event) => {
              if (!carriesFiles(event)) return
              event.preventDefault()
              setDragging(false)
              void loadFile(event.dataTransfer.files?.[0])
            }}
          >
            <div className="sql-dropzone">
              <FileUp size={18} />
              <div>
                <strong>{t('sql.fileDrop')}</strong>
                <span>{t('sql.fileHint')}</span>
              </div>
              <button type="button" className="button button-secondary" onClick={() => fileRef.current?.click()}>
                <FileUp size={14} /> {t('sql.filePick')}
              </button>
              <input
                ref={fileRef}
                className="visually-hidden"
                type="file"
                accept={ACCEPT_ATTRIBUTE}
                onChange={(event) => {
                  void loadFile(event.target.files?.[0])
                  event.target.value = ''
                }}
              />
            </div>
          </div>
        )}

        {source === 'library' && (
          <div className="import-panel">
            {!account ? (
              <div className="import-locked">
                <span className="import-locked-icon"><LockKeyhole size={18} /></span>
                <p>{t('imp.libraryLocked')}</p>
                {/* One dialog at a time: the import dialog steps aside so the
                    library dialog opens on its own. */}
                <button
                  type="button"
                  className="button button-primary"
                  onClick={() => {
                    onClose()
                    onOpenLibrary()
                  }}
                >
                  <LogIn size={15} /> {t('imp.librarySignIn')}
                </button>
              </div>
            ) : items.length === 0 ? (
              <div className="result-empty">
                <div className="result-empty-icon"><LibraryBig size={16} /></div>
                <strong>{t('lib.empty')}</strong>
                <span>{t('imp.librarySaved')}</span>
              </div>
            ) : (
              <>
                <ul className="library-list">
                  {items.map((item) => (
                    <li className="library-item" key={item.id}>
                      <div className="library-item-main">
                        <strong>{item.name}</strong>
                        <span>
                          {t('lib.updated', { date: formatDate(item.updatedAt) })} · {t('lib.lines', { count: item.sql.split('\n').length })}
                        </span>
                        <code>{item.sql.split('\n').slice(0, 2).join(' ').slice(0, 96)}</code>
                      </div>
                      <div className="library-item-actions">
                        <button type="button" className="button button-secondary" onClick={() => onImport(item.sql, item.name)}>
                          <FolderOpen size={14} /> {t('lib.use')}
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
                <footer className="modal-footer">
                  <span><ShieldCheck size={13} /> {t('lib.localNote')}</span>
                  <span>{t('lib.count', { count: items.length })}</span>
                </footer>
              </>
            )}
          </div>
        )}
      </section>
    </div>
  )
}

