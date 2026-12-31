import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import {
  AlertCircle,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  Database,
  GitBranch,
  LoaderCircle,
  MessageCircle,
  Minus,
  Plus,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  Table2,
  X,
} from 'lucide-react'
import { useI18n, type TranslationKey } from '../i18n'
import type { AssistantDatabaseContext } from '../types'

type RequestContext = AssistantDatabaseContext & {
  query?: string
}

type ConversationMessage = {
  id: string
  role: 'user' | 'assistant'
  text: string
  status?: 'checking' | 'unavailable'
  context?: RequestContext
  showDataOptions?: boolean
  showActionPreview?: boolean
}

type AIAssistantProps = {
  open: boolean
  onClose: () => void
  context: AssistantDatabaseContext
  query?: string
}

const quickPromptKeys: TranslationKey[] = [
  'ai.prompt1',
  'ai.prompt2',
  'ai.prompt3',
  'ai.prompt4',
  'ai.prompt5',
  'ai.prompt6',
]

export function AIAssistant({ open, onClose, context, query }: AIAssistantProps) {
  const { t } = useI18n()
  const [messages, setMessages] = useState<ConversationMessage[]>([])
  const [input, setInput] = useState('')
  const [minimized, setMinimized] = useState(false)
  const messageEndRef = useRef<HTMLDivElement>(null)
  const timersRef = useRef<number[]>([])

  useEffect(() => {
    if (open && !minimized) messageEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages, minimized, open])

  useEffect(() => () => {
    timersRef.current.forEach((timer) => window.clearTimeout(timer))
  }, [])

  const settlePreviewRequest = (messageId: string) => {
    const timer = window.setTimeout(() => {
      setMessages((current) => current.map((message) =>
        message.id === messageId ? { ...message, status: 'unavailable', text: t('ai.unavailable') } : message,
      ))
      timersRef.current = timersRef.current.filter((item) => item !== timer)
    }, 650)
    timersRef.current.push(timer)
  }

  const submit = (value: string) => {
    const text = value.trim()
    if (!text) return

    const requestContext: RequestContext = {
      ...context,
      tables: context.tables.map((table) => ({ ...table, columns: table.columns.map((column) => ({ ...column })) })),
      relationships: context.relationships.map((relationship) => ({ ...relationship })),
      query: query?.trim() || undefined,
    }
    const messageId = `assistant-${Date.now()}`
    const lowerText = text.toLowerCase()
    const userMessage: ConversationMessage = {
      id: `user-${messageId}`,
      role: 'user',
      text,
      context: requestContext,
      showDataOptions: /sample data|generate data|tạo dữ liệu|du lieu mau/.test(lowerText),
    }
    const assistantMessage: ConversationMessage = {
      id: messageId,
      role: 'assistant',
      text: '',
      status: 'checking',
      showActionPreview: /analy|relationship|structure|performance|index|improv|optim|phân tích|quan hệ|cấu trúc|hiệu năng/.test(lowerText),
    }

    setMessages((current) => [...current, userMessage, assistantMessage])
    setInput('')
    settlePreviewRequest(messageId)
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    submit(input)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      submit(input)
    }
  }

  const retry = (messageId: string) => {
    setMessages((current) => current.map((message) =>
      message.id === messageId ? { ...message, status: 'checking', text: '' } : message,
    ))
    settlePreviewRequest(messageId)
  }

  return (
    <aside
      className={`assistant-panel ${open ? 'assistant-visible' : ''} ${minimized ? 'assistant-minimized' : ''}`}
      aria-label={t('ai.panelAria')}
      aria-hidden={!open}
      inert={!open}
    >
      <header className="assistant-header">
        <div className="assistant-brand">
          <div className="assistant-brand-icon"><Sparkles size={17} /></div>
          <div className="assistant-heading-copy">
            <strong>{t('ai.title')}</strong>
            <span><i /> {t('ai.status')}</span>
          </div>
        </div>
        <div className="assistant-header-actions">
          <button type="button" className="assistant-icon-button" aria-label={minimized ? t('ai.restore') : t('ai.minimize')} onClick={() => setMinimized((value) => !value)}>
            {minimized ? <ChevronUp size={16} /> : <Minus size={16} />}
          </button>
          <button type="button" className="assistant-icon-button" aria-label={t('ai.close')} onClick={() => { setMinimized(false); onClose() }}><X size={16} /></button>
        </div>
      </header>
      {!minimized && (
        <>
          <div className="assistant-thread" aria-live="polite">
            {messages.length === 0 ? (
              <div className="assistant-welcome">
                <div className="assistant-welcome-mark"><Sparkles size={19} /></div>
                <span className="assistant-eyebrow">{t('ai.eyebrow')}</span>
                <h2>{t('ai.welcomeTitle')}</h2>
                <p>{t('ai.welcomeText')}</p>
                <ContextSummary context={context} query={query} />
                <div className="assistant-quick-prompts">
                  <span className="assistant-section-label">{t('ai.sectionPrompts')}</span>
                  <div className="assistant-prompt-grid">
                    {quickPromptKeys.map((key) => (
                      <button type="button" className="assistant-prompt" key={key} onClick={() => submit(t(key))}>
                        <Sparkles size={12} />
                        <span>{t(key)}</span>
                        <ArrowUp size={12} />
                      </button>
                    ))}
                  </div>
                </div>
                <div className="assistant-safety-note">
                  <ShieldCheck size={15} />
                  <span>{t('ai.safety')}</span>
                </div>
              </div>
            ) : (
              <div className="assistant-conversation">
                {messages.map((message) => message.role === 'user'
                  ? <UserMessage key={message.id} message={message} />
                  : <AssistantMessage key={message.id} message={message} onRetry={() => retry(message.id)} />)}
              </div>
            )}
            <div ref={messageEndRef} />
          </div>

          <form className="assistant-composer" onSubmit={handleSubmit}>
            <div className="assistant-composer-context">
              <Database size={12} />
              <span>{context.projectName}</span>
              <span className="assistant-context-count">{t('ai.tableCount', { count: context.tables.length })}</span>
              {query?.trim() && <span className="assistant-query-attached"><Code2 size={11} /> {t('ai.sqlAttached')}</span>}
            </div>
            <div className="assistant-input-wrap">
              <textarea
                value={input}
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={t('ai.placeholder')}
                rows={2}
                aria-label={t('ai.inputAria')}
              />
              <button type="submit" className="assistant-send-button" aria-label={t('ai.send')} disabled={!input.trim()}>
                <Send size={15} />
              </button>
            </div>
            <div className="assistant-composer-foot">
              <span><MessageCircle size={11} /> {t('ai.foot')}</span>
              <span>{t('ai.previewMode')}</span>
            </div>
          </form>
        </>
      )}
    </aside>
  )
}

function ContextSummary({ context, query }: { context: AssistantDatabaseContext; query?: string }) {
  const { t } = useI18n()
  return (
    <details className="assistant-context-card">
      <summary>
        <div className="assistant-context-icon"><Database size={15} /></div>
        <div className="assistant-context-copy">
          <strong>{t('ai.contextTitle')}</strong>
          <span>{t('ai.contextMeta', { project: context.projectName, tables: context.tables.length, relations: context.relationships.length })}</span>
        </div>
        <ChevronDown size={15} className="assistant-context-chevron" />
      </summary>
      <div className="assistant-context-details">
        <div className="assistant-context-detail-row"><Table2 size={13} /><span>{context.tables.map((table) => table.name).join(', ') || t('ai.noTables')}</span></div>
        <div className="assistant-context-detail-row"><GitBranch size={13} /><span>{t('ai.dialectMeta', { dialect: context.dialect })}</span></div>
        <div className="assistant-context-detail-row"><Code2 size={13} /><span>{query?.trim() ? t('ai.queryIncluded') : t('ai.queryNotIncluded')}</span></div>
      </div>
    </details>
  )
}

function UserMessage({ message }: { message: ConversationMessage }) {
  const { t } = useI18n()
  return (
    <article className="assistant-message assistant-message-user">
      <div className="assistant-message-avatar assistant-user-avatar">JD</div>
      <div className="assistant-message-body">
        <div className="assistant-message-meta"><strong>{t('ai.you')}</strong><span>{t('ai.justNow')}</span></div>
        <div className="assistant-bubble assistant-user-bubble">{message.text}</div>
        {message.context && (
          <div className="assistant-attached-context">
            <Database size={11} />
            <span>{message.context.projectName}</span>
            <span>·</span>
            <span>{t('ai.tableCount', { count: message.context.tables.length })}</span>
            {message.context.query && <><span>·</span><Code2 size={11} /><span>{t('ai.queryAttached')}</span></>}
          </div>
        )}
        {message.showDataOptions && message.context && <SampleDataSetup tables={message.context.tables.map((table) => table.name)} />}
      </div>
    </article>
  )
}
function AssistantMessage({ message, onRetry }: { message: ConversationMessage; onRetry: () => void }) {
  const { t } = useI18n()
  return (
    <article className="assistant-message assistant-message-ai">
      <div className="assistant-message-avatar assistant-ai-avatar"><Sparkles size={14} /></div>
      <div className="assistant-message-body">
        <div className="assistant-message-meta"><strong>{t('ai.aiName')}</strong><span>{message.status === 'checking' ? t('ai.checking') : t('ai.notConnected')}</span></div>
        {message.status === 'checking' ? (
          <div className="assistant-bubble assistant-thinking"><LoaderCircle size={15} /><span>{t('ai.thinking')}</span></div>
        ) : (
          <div className="assistant-unavailable">
            <div className="assistant-unavailable-copy"><AlertCircle size={15} /><span>{message.text}</span></div>
            <button type="button" className="assistant-retry-button" onClick={onRetry}><RotateCcw size={12} /> {t('ai.retry')}</button>
          </div>
        )}
        {message.showActionPreview && message.status === 'unavailable' && <ActionPreviewPlaceholder />}
      </div>
    </article>
  )
}

function ActionPreviewPlaceholder() {
  const { t } = useI18n()
  return (
    <section className="assistant-action-preview">
      <div className="assistant-action-title"><Code2 size={14} /><strong>{t('ai.previewTitle')}</strong><span>{t('ai.awaiting')}</span></div>
      <p>{t('ai.previewText')}</p>
      <div className="assistant-action-buttons">
        <button type="button" className="assistant-preview-button" disabled><Code2 size={12} /> {t('ai.previewChanges')}</button>
        <button type="button" className="assistant-apply-button" disabled><Check size={12} /> {t('ai.applyChanges')}</button>
      </div>
    </section>
  )
}

function SampleDataSetup({ tables }: { tables: string[] }) {
  const { t } = useI18n()
  const [table, setTable] = useState(tables[0] ?? '')
  const [rowCount, setRowCount] = useState('100')
  const [previewRequested, setPreviewRequested] = useState(false)

  return (
    <section className="assistant-data-setup">
      <div className="assistant-data-setup-heading"><Sparkles size={14} /><strong>{t('ai.sampleTitle')}</strong><span>{t('ai.previewOnly')}</span></div>
      <div className="assistant-data-fields">
        <label><span>{t('ai.table')}</span><select value={table} onChange={(event) => setTable(event.target.value)} disabled={!tables.length}>{tables.map((name) => <option key={name}>{name}</option>)}</select></label>
        <label><span>{t('ai.rows')}</span><input type="number" min="1" max="10000" value={rowCount} onChange={(event) => setRowCount(event.target.value)} /></label>
      </div>
      <div className="assistant-data-actions">
        <button type="button" className="assistant-preview-button" onClick={() => setPreviewRequested(true)} disabled={!table || !rowCount}><Code2 size={12} /> {t('ai.previewData')}</button>
        <button type="button" className="assistant-apply-button" disabled title={t('ai.generateHint')}><Plus size={12} /> {t('ai.generateData')}</button>
      </div>
      {previewRequested && <p className="assistant-data-unavailable"><AlertCircle size={12} /> {t('ai.noData')}</p>}
    </section>
  )
}
