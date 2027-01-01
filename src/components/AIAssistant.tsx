import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import {
  AlertCircle,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  Database,
  GitBranch,
  History,
  LoaderCircle,
  MessageCircle,
  Minus,
  Pencil,
  Plus,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  SquarePen,
  Table2,
  Trash2,
  X,
} from 'lucide-react'
import { useUserAuth } from '../auth/UserAuth'
import { useI18n, type TranslationKey } from '../i18n'
import { api, ApiError } from '../lib/api'
import type { AssistantDatabaseContext } from '../types'

type RequestContext = AssistantDatabaseContext & {
  query?: string
}

type ConversationMessage = {
  id: string
  role: 'user' | 'assistant'
  text: string
  status?: 'checking' | 'ready' | 'unavailable' | 'disabled'
  prompt?: string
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

/** Hội thoại đã lưu của người dùng (`GET /api/ai/conversations`). */
type ConversationSummary = {
  id: string
  title: string
  provider: string | null
  model: string | null
  messageCount: number
  createdAt: number
  updatedAt: number
}

/** Tin nhắn đã lưu (`GET /api/ai/conversations/:id`). */
type StoredMessage = {
  id: string
  role: 'user' | 'assistant'
  content: string
  status: string
  errorCode: string | null
  createdAt: number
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
  const { status } = useUserAuth()
  const [messages, setMessages] = useState<ConversationMessage[]>([])
  const [input, setInput] = useState('')
  const [minimized, setMinimized] = useState(false)
  const [conversations, setConversations] = useState<ConversationSummary[]>([])
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const [loadingChat, setLoadingChat] = useState(false)
  const [activeId, setActiveId] = useState('')
  const activeIdRef = useRef('')
  const messageEndRef = useRef<HTMLDivElement>(null)
  const timersRef = useRef<number[]>([])

  const signedIn = status === 'authenticated'

  const selectConversation = useCallback((id: string) => {
    activeIdRef.current = id
    setActiveId(id)
  }, [])

  /** Tải lại danh sách hội thoại; lỗi mạng chỉ hiện ghi chú, không phá khung chat. */
  const refreshConversations = useCallback(async () => {
    if (!signedIn) return
    try {
      const result = await api.get<{ conversations: ConversationSummary[] }>('/api/ai/conversations')
      setConversations(result.conversations)
      setHistoryError('')
    } catch {
      setHistoryError(t('ai.historyFailed'))
    }
  }, [signedIn, t])

  useEffect(() => {
    if (open && signedIn) void refreshConversations()
  }, [open, signedIn, refreshConversations])

  const startNewConversation = () => {
    setMessages([])
    selectConversation('')
    setHistoryOpen(false)
  }

  /** Mở một hội thoại đã lưu: nạp tin nhắn và dựng lại luồng hiển thị. */
  const openConversation = async (id: string) => {
    if (!signedIn || loadingChat) return
    setLoadingChat(true)
    try {
      const result = await api.get<{ conversation: ConversationSummary; messages: StoredMessage[] }>(
        `/api/ai/conversations/${encodeURIComponent(id)}`,
      )
      selectConversation(result.conversation.id)
      setMessages(result.messages
        .filter((message) => message.role === 'user' || message.content?.trim())
        .map<ConversationMessage>((message) => ({
          id: message.id,
          role: message.role,
          text: message.content,
          status: message.role === 'assistant' ? (message.status === 'error' ? 'unavailable' : 'ready') : undefined,
        })))
      setHistoryOpen(false)
      setHistoryError('')
    } catch {
      setHistoryError(t('ai.historyFailed'))
    } finally {
      setLoadingChat(false)
    }
  }

  const renameConversation = async (item: ConversationSummary) => {
    const next = window.prompt(t('ai.chatRename'), item.title)
    if (!next || !next.trim() || next.trim() === item.title) return
    try {
      await api.patch(`/api/ai/conversations/${encodeURIComponent(item.id)}`, { title: next.trim() }, 'user')
      await refreshConversations()
    } catch {
      setHistoryError(t('ai.historyFailed'))
    }
  }

  const removeConversation = async (item: ConversationSummary) => {
    if (!window.confirm(t('ai.chatDeleteConfirm'))) return
    try {
      await api.delete(`/api/ai/conversations/${encodeURIComponent(item.id)}`, 'user')
      if (activeIdRef.current === item.id) startNewConversation()
      await refreshConversations()
    } catch {
      setHistoryError(t('ai.historyFailed'))
    }
  }

  useEffect(() => {
    if (open && !minimized) messageEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages, minimized, open])

  useEffect(() => () => {
    timersRef.current.forEach((timer) => window.clearTimeout(timer))
  }, [])

  /**
   * Gọi cổng AI thật của Worker (`POST /api/ai/chat`). Cổng này chịu sự chi phối
   * của công tắc `AI SYSTEM` và mọi hạn mức do quản trị viên đặt, nên khi AI bị
   * tắt người dùng nhận thông báo tạm ngưng thay vì câu trả lời.
   */
  const requestAi = async (messageId: string, prompt: string, requestContext: RequestContext) => {
    const contextLines = [
      requestContext.projectName ? `Project: ${requestContext.projectName}` : '',
      requestContext.dialect ? `Dialect: ${requestContext.dialect}` : '',
      requestContext.tables.length
        ? `Tables: ${requestContext.tables
            .map((table) => `${table.name}(${table.columns.map((column) => column.name).join(', ')})`)
            .join('; ')}`
        : '',
      requestContext.relationships.length
        ? `Relationships: ${requestContext.relationships
            .map((relation) => `${relation.sourceTable}->${relation.targetTable}`)
            .join('; ')}`
        : '',
      requestContext.query?.trim() ? `SQL: ${requestContext.query}` : '',
      requestContext.sqlSchema ? `Schema:\n${requestContext.sqlSchema}` : '',
    ].filter(Boolean)

    try {
      const result = await api.post<{ reply: string; conversationId?: string }>(
        '/api/ai/chat',
        { prompt, context: contextLines.join('\n'), conversationId: activeIdRef.current || undefined },
        'user',
      )
      // Backend tạo hội thoại ngay ở lượt đầu và trả lại id — giữ id đó để các
      // lượt sau nối tiếp đúng hội thoại thay vì mở hội thoại mới.
      if (result.conversationId) selectConversation(result.conversationId)
      setMessages((current) => current.map((message) =>
        message.id === messageId ? { ...message, status: 'ready', text: result.reply } : message,
      ))
      void refreshConversations()
    } catch (failure) {
      const code = failure instanceof ApiError ? failure.code : ''
      const status = code === 'ai_disabled' ? 'disabled' : 'unavailable'
      const text = code === 'ai_disabled'
        ? t('ai.suspended')
        : code === 'ai_limit_exceeded'
          ? t('ai.limit')
          : t('ai.unavailable')
      setMessages((current) => current.map((message) =>
        message.id === messageId ? { ...message, status, text } : message,
      ))
      // Lượt lỗi vẫn được lưu vào hội thoại nên danh sách lịch sử có thể đổi.
      void refreshConversations()
    }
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
      prompt: text,
      context: requestContext,
      showActionPreview: /analy|relationship|structure|performance|index|improv|optim|phân tích|quan hệ|cấu trúc|hiệu năng/.test(lowerText),
    }

    setMessages((current) => [...current, userMessage, assistantMessage])
    setInput('')
    void requestAi(messageId, text, requestContext)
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
    const target = messages.find((message) => message.id === messageId)
    if (!target?.context || !target.prompt) return
    setMessages((current) => current.map((message) =>
      message.id === messageId ? { ...message, status: 'checking', text: '' } : message,
    ))
    void requestAi(messageId, target.prompt, target.context)
  }

  return (
    <aside
      className={`assistant-panel ${open ? 'assistant-visible' : ''} ${minimized ? 'assistant-minimized' : ''} ${historyOpen && !minimized ? 'assistant-history-open' : ''}`}
      aria-label={t('ai.panelAria')}
      aria-hidden={!open}
      inert={!open}
    >
      <header className="assistant-header">
        <div className="assistant-brand">
          <div className="assistant-brand-icon"><Sparkles size={17} /></div>
          <div className="assistant-heading-copy">
            <strong>{t('ai.title')}</strong>
            <span><i /> {t('ai.liveMode')}</span>
          </div>
        </div>
        <div className="assistant-header-actions">
          {signedIn && (
            <button
              type="button"
              className={`assistant-icon-button${historyOpen ? ' is-active' : ''}`}
              aria-label={t('ai.historyAria')}
              aria-pressed={historyOpen}
              title={t('ai.history')}
              onClick={() => setHistoryOpen((value) => !value)}
            >
              <History size={16} />
            </button>
          )}
          <button type="button" className="assistant-icon-button" aria-label={minimized ? t('ai.restore') : t('ai.minimize')} onClick={() => setMinimized((value) => !value)}>
            {minimized ? <ChevronUp size={16} /> : <Minus size={16} />}
          </button>
          <button type="button" className="assistant-icon-button" aria-label={t('ai.close')} onClick={() => { setMinimized(false); onClose() }}><X size={16} /></button>
        </div>
      </header>
      {!minimized && signedIn && (
        <aside className="assistant-history" aria-label={t('ai.historyAria')}>
          <button type="button" className="assistant-new-chat" onClick={startNewConversation}>
            <SquarePen size={14} /> {t('ai.newChat')}
          </button>
          {historyError && <p className="assistant-history-note" role="status"><AlertCircle size={12} /> {historyError}</p>}
          {historyOpen && (
            loadingChat
              ? <p className="assistant-history-note"><LoaderCircle size={12} className="spin" /> {t('ai.chatLoading')}</p>
              : conversations.length === 0
                ? <p className="assistant-history-note">{t('ai.noHistory')}</p>
                : (
                  <ul className="assistant-chat-list">
                    {conversations.map((item) => (
                      <li key={item.id} className={`assistant-chat-item${activeId === item.id ? ' is-active' : ''}`}>
                        <button
                          type="button"
                          className="assistant-chat-open"
                          onClick={() => void openConversation(item.id)}
                        >
                          <strong>{item.title || t('ai.chatUntitled')}</strong>
                          <span>{t('ai.chatMessageCount', { count: item.messageCount })}</span>
                        </button>
                        <div className="assistant-chat-actions">
                          <button type="button" aria-label={t('ai.chatRename')} title={t('ai.chatRename')} onClick={() => void renameConversation(item)}>
                            <Pencil size={12} />
                          </button>
                          <button type="button" aria-label={t('ai.chatDelete')} title={t('ai.chatDelete')} onClick={() => void removeConversation(item)}>
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )
          )}
        </aside>
      )}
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
  const meta = message.status === 'checking'
    ? t('ai.checking')
    : message.status === 'ready'
      ? t('ai.connected')
      : message.status === 'disabled'
        ? t('ai.suspended')
        : t('ai.notConnected')
  return (
    <article className="assistant-message assistant-message-ai">
      <div className="assistant-message-avatar assistant-ai-avatar"><Sparkles size={14} /></div>
      <div className="assistant-message-body">
        <div className="assistant-message-meta"><strong>{t('ai.aiName')}</strong><span>{meta}</span></div>
        {message.status === 'checking' ? (
          <div className="assistant-bubble assistant-thinking"><LoaderCircle size={15} /><span>{t('ai.thinking')}</span></div>
        ) : message.status === 'ready' ? (
          <div className="assistant-bubble">{message.text}</div>
        ) : (
          <div className="assistant-unavailable">
            <div className="assistant-unavailable-copy"><AlertCircle size={15} /><span>{message.text}</span></div>
            <button type="button" className="assistant-retry-button" onClick={onRetry}><RotateCcw size={12} /> {t('ai.retry')}</button>
          </div>
        )}
        {message.showActionPreview && message.status === 'ready' && <ActionPreviewPlaceholder />}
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
