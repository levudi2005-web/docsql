import { useEffect, useMemo, useState, type FormEvent } from 'react'
import {
  Check,
  CircleAlert,
  Copy,
  Download,
  Eye,
  EyeOff,
  FolderOpen,
  KeyRound,
  Laptop,
  LibraryBig,
  LogOut,
  Mail,
  Save,
  Search,
  ShieldCheck,
  Trash2,
  UserRound,
  X,
} from 'lucide-react'
import { useI18n, type TranslationKey } from '../i18n'
import { initialsOf } from '../lib/library/crypto'
import logoUrl from '../assets/logo-mark.png'
import { ProviderIcon } from './ProviderIcon'
import { oauthConfigured, oauthProviders, providerById, startOAuth, type ProviderId } from '../lib/library/oauth'
import {
  deleteLibraryItem,
  listLibraryItems,
  loginAccount,
  logoutAccount,
  recoverAccount,
  registerAccount,
  saveLibraryItem,
  useCurrentAccount,
  useLibraryState,
  type Account,
  type AuthFailure,
  type LibraryItem,
} from '../lib/library/store'

type AuthMode = 'login' | 'register' | 'recover'

const failureKeys: Record<AuthFailure, TranslationKey> = {
  required: 'auth.errRequired',
  'username-format': 'auth.errUsername',
  'email-format': 'auth.errEmail',
  'password-weak': 'auth.errPassword',
  'password-mismatch': 'auth.errConfirm',
  'username-taken': 'auth.errUsernameTaken',
  'email-taken': 'auth.errEmailTaken',
  credentials: 'auth.errCredentials',
  'provider-account': 'auth.errProviderAccount',
  'token-invalid': 'auth.errToken',
  'crypto-unavailable': 'auth.errCrypto',
}

type LibraryModalProps = {
  sql: string
  onClose: () => void
  onLoad: (sql: string, name: string) => void
  onToast: (message: string) => void
}

/**
 * The personal library: signing in (username/password, Google, Facebook,
 * Discord, GitHub), the one-time secret token, and the saved queries.
 */
export function LibraryModal({ sql, onClose, onLoad, onToast }: LibraryModalProps) {
  const { t } = useI18n()
  const account = useCurrentAccount()
  const [pending, setPending] = useState<{ account: Account; secretToken: string } | null>(null)

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [onClose])

  // Signed out, the dialog opens as a two-pane sign-in card: brand story on the
  // left, the form on the right. Everything after signing in is a single column.
  const signingIn = !account && !pending

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section
        className={`sql-modal library-modal ${signingIn ? 'library-modal-auth' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="library-modal-title"
      >
        {signingIn ? (
          <div className="auth-shell">
            <aside className="auth-hero">
              <div className="auth-hero-brand">
                <span className="auth-hero-mark">
                  <img src={logoUrl} alt="" width={560} height={311} />
                </span>
                <strong>{t('app.name')}</strong>
              </div>
              <div className="auth-hero-copy">
                <span className="eyebrow">{t('auth.eyebrow')}</span>
                <h2>{t('auth.heroTitle')}</h2>
                <p>{t('auth.heroLead')}</p>
              </div>
              <ul className="auth-hero-points">
                <li>
                  <LibraryBig size={16} />
                  <span><strong>{t('auth.hero1')}</strong>{t('auth.hero1Sub')}</span>
                </li>
                <li>
                  <KeyRound size={16} />
                  <span><strong>{t('auth.hero2')}</strong>{t('auth.hero2Sub')}</span>
                </li>
                <li>
                  <Laptop size={16} />
                  <span><strong>{t('auth.hero3')}</strong>{t('auth.hero3Sub')}</span>
                </li>
              </ul>
            </aside>

            <div className="auth-side">
              <div className="modal-heading">
                <div>
                  <span className="eyebrow">{t('auth.eyebrow')}</span>
                  <h2 id="library-modal-title">{t('auth.title')}</h2>
                </div>
                <button type="button" className="icon-button" onClick={onClose} aria-label={t('auth.close')} title={t('auth.close')}>
                  <X size={17} />
                </button>
              </div>
              <AuthPanel
                onAuthenticated={(result: { account: Account; secretToken?: string }) => {
                  if (result.secretToken) {
                    setPending({ account: result.account, secretToken: result.secretToken })
                    return
                  }
                  onToast(t('auth.welcome', { name: result.account.displayName }))
                }}
              />
            </div>
          </div>
        ) : (
          <>
            <div className="modal-heading">
              <div>
                <span className="eyebrow">{t('auth.eyebrow')}</span>
                <h2 id="library-modal-title">{t('lib.title')}</h2>
              </div>
              <button type="button" className="icon-button" onClick={onClose} aria-label={t('auth.close')} title={t('auth.close')}>
                <X size={17} />
              </button>
            </div>
            {pending ? (
              <SecretTokenPanel
                account={pending.account}
                secretToken={pending.secretToken}
                onToast={onToast}
                onDone={() => {
                  onToast(t('auth.welcome', { name: pending.account.displayName }))
                  setPending(null)
                }}
              />
            ) : account ? (
              <LibraryPanel account={account} sql={sql} onLoad={onLoad} onToast={onToast} />
            ) : null}
          </>
        )}
      </section>
    </div>
  )
}

function AuthPanel({ onAuthenticated }: { onAuthenticated: (result: { account: Account; secretToken?: string }) => void }) {
  const { t } = useI18n()
  const [mode, setMode] = useState<AuthMode>('login')
  const [provider, setProvider] = useState<ProviderId | null>(null)
  const [username, setUsername] = useState('')
  const [email, setEmail] = useState('')
  const [identifier, setIdentifier] = useState('')
  const [secretToken, setSecretToken] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [reveal, setReveal] = useState(false)
  const [failure, setFailure] = useState<AuthFailure | null>(null)
  const [busy, setBusy] = useState(false)

  const providerMode = mode === 'register' && provider !== null
  const providerName = provider ? providerById(provider).label : ''

  const switchMode = (next: AuthMode) => {
    setMode(next)
    setProvider(null)
    setFailure(null)
  }

  const chooseProvider = (id: ProviderId) => {
    // With a broker configured this leaves the app; otherwise the provider
    // account is created locally so the full flow stays usable.
    if (startOAuth(id)) return
    setMode('register')
    setProvider(id)
    setFailure(null)
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return
    setFailure(null)
    if (!providerMode && (mode === 'register' || mode === 'recover') && password !== confirm) {
      setFailure('password-mismatch')
      return
    }
    setBusy(true)
    try {
      const result = mode === 'login'
        ? await loginAccount({ identifier, password })
        : mode === 'register'
          ? await registerAccount({
              username,
              email,
              password: providerMode ? undefined : password,
              provider: provider ?? 'password',
            })
          : await recoverAccount({ identifier, secretToken, password })
      if (!result.ok) {
        setFailure(result.error)
        return
      }
      onAuthenticated(result)
    } finally {
      setBusy(false)
    }
  }

  const submitLabel = mode === 'login'
    ? 'auth.submitLogin'
    : providerMode
      ? 'auth.submitProvider'
      : mode === 'register'
        ? 'auth.submitRegister'
        : 'auth.submitRecover'

  return (
    <div className="auth-panel">
      <p className="confirm-copy">{t('auth.subtitle')}</p>
      <div className="view-tabs auth-tabs" role="tablist" aria-label={t('auth.tabsLabel')}>
        {(['login', 'register', 'recover'] as const).map((item) => (
          <button
            key={item}
            type="button"
            role="tab"
            aria-selected={mode === item}
            className={`view-tab ${mode === item ? 'view-tab-active' : ''}`}
            onClick={() => switchMode(item)}
          >
            {t(item === 'login' ? 'auth.tabLogin' : item === 'register' ? 'auth.tabRegister' : 'auth.tabRecover')}
          </button>
        ))}
      </div>

      {mode !== 'recover' && (
        <div className="provider-block">
          <div className="provider-grid">
            {oauthProviders.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`provider-button ${providerMode && provider === item.id ? 'provider-button-active' : ''}`}
                onClick={() => chooseProvider(item.id)}
                aria-pressed={providerMode && provider === item.id}
              >
                <ProviderIcon id={item.id} />
                <span>{t('auth.withProvider', { provider: item.label })}</span>
              </button>
            ))}
          </div>
          <div className="provider-divider"><span>{t('auth.or')}</span></div>
        </div>
      )}

      {providerMode && !oauthConfigured() && (
        <p className="auth-note" role="note">
          <ShieldCheck size={14} />
          <span>{t('auth.providerSandbox', { provider: providerName })}</span>
        </p>
      )}

      <form className="auth-form" key={`${mode}-${provider ?? 'local'}`} onSubmit={submit} noValidate>
        {mode === 'recover' && <p className="auth-hint">{t('auth.recoverHint')}</p>}

        {(mode === 'login' || mode === 'recover') && (
          <label className="form-field">
            <span>{t('auth.identifier')}</span>
            <div className="input-wrap">
              <UserRound size={15} />
              <input
                value={identifier}
                onChange={(event) => setIdentifier(event.target.value)}
                autoComplete="username"
                placeholder={t('auth.usernamePlaceholder')}
                autoFocus
              />
            </div>
          </label>
        )}

        {mode === 'register' && (
          <>
            <label className="form-field">
              <span>{t('auth.username')}</span>
              <div className="input-wrap">
                <UserRound size={15} />
                <input
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  autoComplete="username"
                  placeholder={t('auth.usernamePlaceholder')}
                  autoFocus
                />
              </div>
            </label>
            <label className="form-field">
              <span>{t('auth.email')}</span>
              <div className="input-wrap">
                <Mail size={15} />
                <input
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  autoComplete="email"
                  placeholder={t('auth.emailPlaceholder')}
                />
              </div>
            </label>
          </>
        )}

        {mode === 'recover' && (
          <label className="form-field">
            <span>{t('auth.secretToken')}</span>
            <div className="input-wrap">
              <KeyRound size={15} />
              <input
                value={secretToken}
                onChange={(event) => setSecretToken(event.target.value)}
                autoComplete="off"
                spellCheck={false}
                placeholder={t('auth.secretPlaceholder')}
              />
            </div>
          </label>
        )}

        {!providerMode && (
          <>
            <div className="form-field">
              <span>{t('auth.password')}</span>
              <div className="input-wrap">
                <KeyRound size={15} />
                <input
                  type={reveal ? 'text' : 'password'}
                  value={password}
                  aria-label={t('auth.password')}
                  onChange={(event) => setPassword(event.target.value)}
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                />
                <button
                  type="button"
                  className="input-reveal"
                  onClick={() => setReveal((current) => !current)}
                  aria-label={reveal ? t('auth.hidePassword') : t('auth.showPassword')}
                  title={reveal ? t('auth.hidePassword') : t('auth.showPassword')}
                  aria-pressed={reveal}
                >
                  {reveal ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
              {mode !== 'login' && <small>{t('auth.passwordHint')}</small>}
            </div>
            {mode !== 'login' && (
              <label className="form-field">
                <span>{t('auth.passwordConfirm')}</span>
                <div className="input-wrap">
                  <KeyRound size={15} />
                  <input
                    type="password"
                    value={confirm}
                    onChange={(event) => setConfirm(event.target.value)}
                    autoComplete="new-password"
                  />
                </div>
              </label>
            )}
          </>
        )}

        {failure && (
          <p className="auth-error" role="alert">
            <CircleAlert size={14} />
            <span>{t(failureKeys[failure])}</span>
          </p>
        )}
        <button type="submit" className="button button-primary auth-submit" disabled={busy}>
          {busy ? t('auth.working') : t(submitLabel, providerMode ? { provider: providerName } : undefined)}
        </button>
      </form>

      <p className="auth-local-note">
        <ShieldCheck size={13} />
        <span>{t('auth.localNote')}</span>
      </p>
    </div>
  )
}

/**
 * Shown once, right after registration or recovery. The token is never stored
 * in clear text, so the user has to copy it or download the recovery file now.
 */
function SecretTokenPanel({
  account,
  secretToken,
  onDone,
  onToast,
}: {
  account: Account
  secretToken: string
  onDone: () => void
  onToast: (message: string) => void
}) {
  const { t, lang } = useI18n()
  const [acknowledged, setAcknowledged] = useState(false)

  const copyToken = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error(t('toast.clipboardUnavailable'))
      await navigator.clipboard.writeText(secretToken)
      onToast(t('auth.secretCopied'))
    } catch {
      onToast(t('toast.clipboardUnavailable'))
    }
  }

  const downloadFile = () => {
    const content = [
      t('auth.recoveryFileTitle'),
      '',
      `${t('auth.username')}: ${account.username}`,
      `${t('auth.email')}: ${account.email}`,
      `${t('auth.secretToken')}: ${secretToken}`,
      `${t('auth.recoveryFileDate')}: ${new Date().toLocaleString(lang === 'vi' ? 'vi-VN' : 'en-US')}`,
      '',
      t('auth.recoveryFileHelp'),
    ].join('\n')
    const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `docsql-recovery-${account.username}.txt`
    link.click()
    URL.revokeObjectURL(url)
  }

  return (
    <section className="secret-panel">
      <div className="secret-banner">
        <KeyRound size={18} />
        <div>
          <strong>{t('auth.secretTitle')}</strong>
          <p>{t('auth.secretNote')}</p>
        </div>
      </div>
      <code className="secret-token" aria-label={t('auth.secretToken')}>{secretToken}</code>
      <p className="secret-account">{t('auth.secretFor', { username: account.username, email: account.email })}</p>
      <div className="secret-actions">
        <button type="button" className="button button-secondary" onClick={() => { void copyToken() }}>
          <Copy size={14} /> {t('auth.secretCopy')}
        </button>
        <button type="button" className="button button-secondary" onClick={downloadFile}>
          <Download size={14} /> {t('auth.secretDownload')}
        </button>
      </div>
      <label className="secret-ack">
        <input type="checkbox" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} />
        <span>{t('auth.secretAck')}</span>
      </label>
      <button type="button" className="button button-primary" disabled={!acknowledged} onClick={onDone}>
        <Check size={15} /> {t('auth.secretContinue')}
      </button>
      <p className="auth-local-note">
        <ShieldCheck size={13} />
        <span>{t('auth.secretHashNote')}</span>
      </p>
    </section>
  )
}

function LibraryPanel({
  account,
  sql,
  onLoad,
  onToast,
}: {
  account: Account
  sql: string
  onLoad: (sql: string, name: string) => void
  onToast: (message: string) => void
}) {
  const { t, lang } = useI18n()
  const state = useLibraryState()
  const [name, setName] = useState('')
  const [search, setSearch] = useState('')
  const [armedId, setArmedId] = useState<string | null>(null)

  const items = useMemo(() => listLibraryItems(state, account.id), [state, account.id])
  const needle = search.trim().toLowerCase()
  const visible = needle
    ? items.filter((item) => item.name.toLowerCase().includes(needle) || item.sql.toLowerCase().includes(needle))
    : items

  const formatDate = (iso: string) =>
    new Date(iso).toLocaleDateString(lang === 'vi' ? 'vi-VN' : 'en-US', { day: '2-digit', month: '2-digit', year: 'numeric' })

  const save = () => {
    if (!sql.trim()) {
      onToast(t('lib.saveEmpty'))
      return
    }
    const saved = saveLibraryItem(account.id, { name: name.trim() || t('lib.savePlaceholder'), sql })
    if (!saved) return
    onToast(t(saved.replaced ? 'lib.savedReplaced' : 'lib.saved', { name: saved.item.name }))
    setName('')
  }

  // Two-step delete (DESIGN_SYSTEM §15): the first click arms the button.
  const remove = (item: LibraryItem) => {
    if (armedId !== item.id) {
      setArmedId(item.id)
      return
    }
    deleteLibraryItem(item.id)
    setArmedId(null)
    onToast(t('lib.deleted', { name: item.name }))
  }

  const signOut = () => {
    logoutAccount()
    onToast(t('auth.signedOut'))
  }

  return (
    <section className="library-panel">
      <header className="library-account">
        <span className="library-avatar" aria-hidden="true">{initialsOf(account.displayName)}</span>
        <div className="library-account-copy">
          <strong>{account.displayName}</strong>
          <span>@{account.username} · {account.email}</span>
        </div>
        <button type="button" className="button button-quiet" onClick={signOut}>
          <LogOut size={14} /> {t('auth.signOut')}
        </button>
      </header>

      <div className="library-save">
        <label className="form-field">
          <span>{t('lib.saveLabel')}</span>
          <div className="input-wrap">
            <LibraryBig size={15} />
            <input value={name} onChange={(event) => setName(event.target.value)} placeholder={t('lib.savePlaceholder')} />
          </div>
        </label>
        <button
          type="button"
          className="button button-primary"
          onClick={save}
          disabled={!sql.trim()}
          title={!sql.trim() ? t('lib.saveEmpty') : undefined}
        >
          <Save size={15} /> {t('lib.save')}
        </button>
      </div>

      <label className="library-search">
        <Search size={15} />
        <input
          aria-label={t('lib.search')}
          placeholder={t('lib.searchPlaceholder')}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </label>

      {visible.length === 0 ? (
        <div className="result-empty">
          <div className="result-empty-icon"><LibraryBig size={16} /></div>
          <strong>{needle ? t('lib.noMatch', { query: search.trim() }) : t('lib.empty')}</strong>
          <span>{needle ? t('lib.noMatchHint') : t('lib.emptyHint')}</span>
        </div>
      ) : (
        <ul className="library-list">
          {visible.map((item) => (
            <li className="library-item" key={item.id}>
              <div className="library-item-main">
                <strong>{item.name}</strong>
                <span>
                  {t('lib.updated', { date: formatDate(item.updatedAt) })} · {t('lib.lines', { count: item.sql.split('\n').length })}
                </span>
                <code>{item.sql.split('\n').slice(0, 2).join(' ').slice(0, 96)}</code>
              </div>
              <div className="library-item-actions">
                <button type="button" className="button button-secondary" onClick={() => onLoad(item.sql, item.name)}>
                  <FolderOpen size={14} /> {t('lib.use')}
                </button>
                <button
                  type="button"
                  className={`icon-button ${armedId === item.id ? 'icon-button-danger-armed' : 'icon-button-danger'}`}
                  onClick={() => remove(item)}
                  aria-label={armedId === item.id ? t('lib.deleteArmed', { name: item.name }) : t('lib.delete', { name: item.name })}
                  title={armedId === item.id ? t('lib.deleteArmed', { name: item.name }) : t('lib.delete', { name: item.name })}
                >
                  <Trash2 size={15} />
                </button>
              </div>
              {armedId === item.id && <p className="delete-warning">{t('lib.deleteArmed', { name: item.name })}</p>}
            </li>
          ))}
        </ul>
      )}

      <footer className="modal-footer">
        <span><ShieldCheck size={13} /> {t('lib.localNote')}</span>
        <span>{t('lib.count', { count: items.length })}</span>
      </footer>
    </section>
  )
}




