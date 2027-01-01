import { useEffect, useState, type FormEvent } from 'react'
import { AlertCircle, ArrowRight, Eye, EyeOff, Lock, Mail, User } from 'lucide-react'
import { AuthLayout } from './AuthLayout'
import { OAuthButtons } from './OAuthButtons'
import { useUserAuth } from '../../auth/UserAuth'
import { authErrorKey } from '../../auth/messages'
import { useI18n } from '../../i18n'
import { Link, useRouter } from '../../lib/router'

/** `/register` — chỉ tạo tài khoản USER; không có lựa chọn vai trò nào ở client. */
export function RegisterPage() {
  const { t } = useI18n()
  const { status, register } = useUserAuth()
  const { navigate } = useRouter()

  const [displayName, setDisplayName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [recoveryCode, setRecoveryCode] = useState('')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (status === 'authenticated' && !recoveryCode) navigate('/dashboard', { replace: true })
  }, [status, recoveryCode, navigate])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const result = await register({ email: email.trim(), password, displayName: displayName.trim() })
      setRecoveryCode(result.recoveryCode)
    } catch (failure) {
      setError(t(authErrorKey(failure)))
    } finally {
      setBusy(false)
    }
  }

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(recoveryCode)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2400)
    } catch {
      setCopied(false)
    }
  }

  if (recoveryCode) {
    return (
      <AuthLayout heading={t('auth.recoveryTitle')} description={t('auth.recoveryText')}>
        <div className="auth-form">
          <div className="auth-alert auth-alert-success">
            <AlertCircle size={16} />
            <span>{t('auth.ok.registered')}</span>
          </div>
          <div className="auth-field">
            <label>{t('auth.recoveryCode')}</label>
            <code className="auth-code">{recoveryCode}</code>
            <span className="auth-field-hint">{t('auth.recoveryHint')}</span>
          </div>
          <button type="button" className="auth-submit" onClick={copyCode}>
            {copied ? t('auth.copied') : t('auth.copyCode')}
          </button>
          <button type="button" className="auth-submit" onClick={() => navigate('/dashboard', { replace: true })}>
            {t('auth.goDashboard')} <ArrowRight size={16} />
          </button>
        </div>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout heading={t('auth.register.title')} description={t('auth.register.subtitle')}>
      <form className="auth-form" onSubmit={submit} noValidate>
        {error && <p className="auth-alert auth-alert-error" role="alert"><AlertCircle size={16} /><span>{error}</span></p>}

        <div className="auth-field">
          <label htmlFor="register-name">{t('auth.name')}</label>
          <div className="auth-input-wrap">
            <User size={16} />
            <input
              id="register-name"
              type="text"
              autoComplete="name"
              value={displayName}
              placeholder={t('auth.namePlaceholder')}
              onChange={(event) => setDisplayName(event.target.value)}
            />
          </div>
        </div>

        <div className="auth-field">
          <label htmlFor="register-email">{t('auth.email')}</label>
          <div className="auth-input-wrap">
            <Mail size={16} />
            <input
              id="register-email"
              type="email"
              required
              autoComplete="username"
              value={email}
              placeholder={t('auth.emailPlaceholder')}
              onChange={(event) => setEmail(event.target.value)}
            />
          </div>
        </div>

        <div className="auth-field">
          <label htmlFor="register-password">{t('auth.password')}</label>
          <div className="auth-input-wrap">
            <Lock size={16} />
            <input
              id="register-password"
              type={visible ? 'text' : 'password'}
              required
              autoComplete="new-password"
              value={password}
              placeholder={t('auth.newPasswordPlaceholder')}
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
          <span className="auth-field-hint">{t('auth.passwordRule')}</span>
        </div>

        <button className="auth-submit" type="submit" disabled={busy}>
          {busy ? t('auth.register.loading') : t('auth.register.submit')}
          {!busy && <ArrowRight size={16} />}
        </button>

        <OAuthButtons redirect="/dashboard" />

        <p className="auth-switch">
          {t('auth.haveAccount')} <Link to="/login">{t('auth.loginLink')}</Link>
        </p>
      </form>
    </AuthLayout>
  )
}
