import { useRef, useState } from 'react'
import { ClipboardPaste, FileUp, LibraryBig, LockKeyhole, X } from 'lucide-react'
import { useI18n } from '../i18n'
import { ACCEPT_ATTRIBUTE, countLines, isReadableSqlFile, MAX_FILE_BYTES } from '../lib/sqlSource'

type SourceId = 'editor' | 'file'

type SqlSourceBarProps = {
  sql: string
  /** Display name of the signed-in account, or `null` while the library is locked. */
  signedInAs: string | null
  onQueryChange: (value: string) => void
  onToast: (message: string) => void
  onOpenLibrary: () => void
}

/**
 * The three ways into the SQL editor: type or paste it, load a file from the
 * device, or pull a saved query out of the personal library (which needs an
 * account, so that entry point opens `LibraryModal`).
 */
export function SqlSourceBar({ sql, signedInAs, onQueryChange, onToast, onOpenLibrary }: SqlSourceBarProps) {
  const { t } = useI18n()
  const [source, setSource] = useState<SourceId>('editor')
  const [dragging, setDragging] = useState(false)
  const [loadedFile, setLoadedFile] = useState<{ name: string; lines: number } | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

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
      const text = await file.text()
      if (!text.trim()) {
        onToast(t('sql.fileEmpty', { name: file.name }))
        return
      }
      onQueryChange(text)
      const lines = countLines(text)
      setLoadedFile({ name: file.name, lines })
      setSource('file')
      onToast(t('sql.fileLoaded', { name: file.name, count: lines }))
    } catch {
      onToast(t('sql.fileUnreadable', { name: file.name }))
    }
  }

  const pasteFromClipboard = async () => {
    try {
      if (!navigator.clipboard?.readText) {
        onToast(t('sql.pasteBlocked'))
        return
      }
      const text = await navigator.clipboard.readText()
      if (!text.trim()) {
        onToast(t('sql.pasteEmpty'))
        return
      }
      // Appending keeps whatever is already in the editor; pasting into an
      // empty editor simply replaces it.
      onQueryChange(sql.trim() ? `${sql.replace(/\s*$/, '')}\n\n${text}` : text)
      onToast(t('sql.pasteDone', { count: countLines(text) }))
    } catch {
      onToast(t('sql.pasteBlocked'))
    }
  }

  const carriesFiles = (event: React.DragEvent<HTMLDivElement>) =>
    Array.from(event.dataTransfer.types).includes('Files')

  return (
    <div
      className={`sql-source ${dragging ? 'sql-source-dragging' : ''}`}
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
      <div className="sql-source-head">
        <span className="sql-source-label" id="sql-source-label">{t('sql.sourceLabel')}</span>
        <div className="view-tabs sql-source-tabs" role="tablist" aria-labelledby="sql-source-label">
          <button
            type="button"
            role="tab"
            aria-selected={source === 'editor'}
            className={`view-tab ${source === 'editor' ? 'view-tab-active' : ''}`}
            onClick={() => setSource('editor')}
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
        </div>
        <button
          type="button"
          className="button button-secondary sql-source-library"
          onClick={onOpenLibrary}
          aria-label={t('sql.sourceLibraryOpen')}
          title={signedInAs ? t('sql.sourceLibraryOpen') : t('sql.sourceLibraryLocked')}
        >
          {signedInAs ? <LibraryBig size={15} /> : <LockKeyhole size={15} />}
          <span>{t('sql.sourceLibrary')}</span>
          {signedInAs && <i className="sql-source-dot" aria-hidden="true" />}
        </button>
      </div>

      {source === 'editor' ? (
        <div className="sql-source-body sql-source-paste">
          <p className="sql-source-hint">{t('sql.pasteHint')}</p>
          <button type="button" className="button button-secondary" onClick={() => { void pasteFromClipboard() }}>
            <ClipboardPaste size={14} /> {t('sql.paste')}
          </button>
        </div>
      ) : (
        <div className="sql-source-body">
          <div className="sql-dropzone">
            <FileUp size={18} />
            <div>
              <strong>{t('sql.fileDrop')}</strong>
              <span>{t('sql.fileHint')}</span>
            </div>
            <button type="button" className="button button-secondary" onClick={() => fileInputRef.current?.click()}>
              <FileUp size={14} /> {t('sql.filePick')}
            </button>
            <input
              ref={fileInputRef}
              className="visually-hidden"
              type="file"
              accept={ACCEPT_ATTRIBUTE}
              onChange={(event) => {
                void loadFile(event.target.files?.[0])
                event.currentTarget.value = ''
              }}
            />
          </div>
          {loadedFile && (
            <div className="sql-filebar">
              <span title={t('sql.fileLoadedLabel')}>
                <FileUp size={13} /> {loadedFile.name} · {t('lib.lines', { count: loadedFile.lines })}
              </span>
              <button
                type="button"
                className="icon-button sql-file-dismiss"
                onClick={() => setLoadedFile(null)}
                aria-label={t('sql.fileDismiss')}
                title={t('sql.fileDismiss')}
              >
                <X size={14} />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
