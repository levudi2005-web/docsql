import { useEffect, useState, type FormEvent } from 'react'
import { AlertCircle, ArrowLeft, ArrowRight, Eye, EyeOff, Fingerprint, KeyRound, Lock, Mail, ShieldCheck } from 'lucide-react'
import { ADMIN_LOGIN_PATH, adminRoutes } from '../../admin/routes'
import { useAdminAuth } from '../../auth/AdminAuth'
import { authErrorKey, retrySeconds } from '../../auth/messages'
import { useI18n } from '../../i18n'
import { Link, useRouter } from '../../lib/router'

/**
 * Trang đăng nhập quản trị tại đường dẫn cố định `/internal/a8f92d71c6e84b/admin`.
 * Ba yếu tố bắt buộc: email + mật khẩu + Admin Secret Key; xác thực và phân
 * quyền hoàn toàn ở Worker.
 */
export function AdminLoginPage() {
  const { t } = useI18n()
  const { status, login } = useAdminAuth()
  const { navigate, search } = useRouter()

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [secretKey, setSecretKey] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [showSecret, setShowSecret] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [wait, setWait] = useState(0)

  const idleReason = new URLSearchParams(search).get('reason') === 'idle'

  useEffect(() => {
    if (status === 'authenticated') navigate(adminRoutes.dashboard, { replace: true })
  }, [status, navigate])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await login({ email: email.trim(), password, secretKey: secretKey.trim() })
      navigate(adminRoutes.dashboard, { replace: true })
    } catch (failure) {
      setError(t(authErrorKey(failure)))
      setWait(retrySeconds(failure))
      setSecretKey('') // không giữ lại Secret Key sai trong ô nhập
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="adm-login">
      <section className="adm-login-panel">
        <header className="adm-login-head">
          <span className="adm-login-badge" aria-hidden><ShieldCheck size={22} /></span>
          <div>
            <p className="adm-login-kicker">{t('adm.login.kicker')}</p>
            <h1 className="adm-login-title">{t('adm.login.title')}</h1>
            <p className="adm-login-text">{t('adm.login.subtitle')}</p>
          </div>
        </header>

        {idleReason && !error && (
          <p className="adm-login-notice" role="status"><AlertCircle size={15} /><span>{t('adm.login.idleNotice')}</span></p>
        )}
        {error && (
          <p className="adm-login-notice" role="alert">
            <AlertCircle size={15} />
            <span>{error}{wait > 0 ? ` ${t('auth.retryAfter', { seconds: wait })}` : ''}</span>
          </p>
        )}

        <form className="adm-login-form" onSubmit={submit} noValidate>
          <label className="adm-field" htmlFor="admin-email">
            <span>{t('adm.login.email')}</span>
            <span className="adm-input-wrap">
              <Mail size={15} />
              <input
                id="admin-email"
                type="email"
                required
                autoComplete="username"
                value={email}
                placeholder={t('adm.login.emailPlaceholder')}
                onChange={(event) => setEmail(event.target.value)}
              />
            </span>
          </label>

          <label className="adm-field" htmlFor="admin-password">
            <span>{t('adm.login.password')}</span>
            <span className="adm-input-wrap">
              <Lock size={15} />
              <input
                id="admin-password"
                type={showPassword ? 'text' : 'password'}
                required
                autoComplete="current-password"
                value={password}
                placeholder={t('adm.login.passwordPlaceholder')}
                onChange={(event) => setPassword(event.target.value)}
              />
              <button
                type="button"
                className="adm-eye"
                aria-label={showPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                onClick={() => setShowPassword((current) => !current)}
              >
                {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </span>
          </label>

          <label className="adm-field" htmlFor="admin-secret">
            <span>{t('adm.login.secret')}</span>
            <span className="adm-input-wrap is-secret">
              <KeyRound size={15} />
              <input
                id="admin-secret"
                type={showSecret ? 'text' : 'password'}
                required
                autoComplete="off"
                spellCheck={false}
                value={secretKey}
                placeholder="ADM-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
                onChange={(event) => setSecretKey(event.target.value)}
              />
              <button
                type="button"
                className="adm-eye"
                aria-label={showSecret ? t('auth.hideSecret') : t('auth.showSecret')}
                onClick={() => setShowSecret((current) => !current)}
              >
                {showSecret ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </span>
            <small>{t('adm.login.secretHint')}</small>
          </label>

          <button className="adm-btn is-primary adm-login-submit" type="submit" disabled={busy}>
            {busy ? t('adm.login.loading') : t('adm.login.submit')}
            {!busy && <ArrowRight size={15} />}
          </button>
        </form>

        <div className="adm-login-chips">
          <span className="adm-chip"><Fingerprint size={12} />{t('adm.login.chip1')}</span>
          <span className="adm-chip"><ShieldCheck size={12} />{t('adm.login.chip2')}</span>
          <span className="adm-chip"><Lock size={12} />{t('adm.login.chip3')}</span>
        </div>

        <footer className="adm-login-foot">
          <span>{t('adm.login.foot')}</span>
          <Link to="/login"><ArrowLeft size={12} />{t('adm.login.backToStudio')}</Link>
        </footer>
        <span className="adm-login-path" aria-hidden>{ADMIN_LOGIN_PATH}</span>
      </section>
    </div>
  )
}
