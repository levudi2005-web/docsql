import { useEffect, useState, type FormEvent } from 'react'
import { AlertCircle, ArrowRight, Eye, EyeOff, Lock, Mail, ShieldCheck } from 'lucide-react'
import { ADMIN_LOGIN_PATH } from '../../admin/routes'
import { AuthLayout } from './AuthLayout'
import { OAuthButtons } from './OAuthButtons'
import { useUserAuth } from '../../auth/UserAuth'
import { authErrorKey, retrySeconds } from '../../auth/messages'
import { useI18n } from '../../i18n'
import { Link, useRouter } from '../../lib/router'

/** `/login` — đăng nhập người dùng thường bằng email + mật khẩu. */
export function LoginPage() {
  const { t } = useI18n()
  const { status, login } = useUserAuth()
  const { navigate } = useRouter()

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [wait, setWait] = useState(0)

  useEffect(() => {
    if (status === 'authenticated') navigate('/dashboard', { replace: true })
  }, [status, navigate])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await login(email.trim(), password)
      navigate('/dashboard', { replace: true })
    } catch (failure) {
      setError(t(authErrorKey(failure)))
      setWait(retrySeconds(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthLayout heading={t('auth.login.title')} description={t('auth.login.subtitle')}>
      <form className="auth-form" onSubmit={submit} noValidate>
        {status === 'unavailable' && (
          <p className="auth-alert auth-alert-warning"><AlertCircle size={16} />{t('auth.err.api_unavailable')}</p>
        )}
        {error && (
          <p className="auth-alert auth-alert-error" role="alert">
            <AlertCircle size={16} />
            <span>{error}{wait > 0 ? ` ${t('auth.retryAfter', { seconds: wait })}` : ''}</span>
          </p>
        )}

        <div className="auth-field">
          <label htmlFor="login-email">{t('auth.email')}</label>
          <div className="auth-input-wrap">
            <Mail size={16} />
            <input
              id="login-email"
              type="email"
              autoComplete="username"
              required
              value={email}
              placeholder={t('auth.emailPlaceholder')}
              onChange={(event) => setEmail(event.target.value)}
            />
          </div>
        </div>

        <div className="auth-field">
          <label htmlFor="login-password">{t('auth.password')}</label>
          <div className="auth-input-wrap">
            <Lock size={16} />
            <input
              id="login-password"
              type={visible ? 'text' : 'password'}
              autoComplete="current-password"
              required
              value={password}
              placeholder={t('auth.passwordPlaceholder')}
              onChange={(event) => setPassword(event.target.value)}
            />
            <button
              type="button"
              className="auth-icon-button"
              aria-label={visible ? t('auth.hidePassword') : t('auth.showPassword')}
              onClick={() => setVisible((current) => !current)}
            >
              {visible ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>
        </div>

        <button className="auth-submit" type="submit" disabled={busy}>
          {busy ? t('auth.login.loading') : t('auth.login.submit')}
          {!busy && <ArrowRight size={16} />}
        </button>

        <OAuthButtons redirect="/dashboard" />

        <div className="auth-links">
          <Link to="/forgot-password">{t('auth.forgotLink')}</Link>
          <Link to="/register">{t('auth.registerLink')}</Link>
        </div>

        <p className="auth-switch">
          {t('auth.noAccount')} <Link to="/register">{t('auth.registerLink')}</Link>
        </p>

        <p className="auth-switch">
          <ShieldCheck size={14} style={{ verticalAlign: '-2px', marginRight: 6 }} />
          <Link to={ADMIN_LOGIN_PATH}>{t('auth.adminLink')}</Link>
        </p>
      </form>
    </AuthLayout>
  )
}
