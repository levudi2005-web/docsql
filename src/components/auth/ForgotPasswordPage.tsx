import { useState, type FormEvent } from 'react'
import { AlertCircle, ArrowRight, Eye, EyeOff, KeyRound, Lock, Mail } from 'lucide-react'
import { AuthLayout } from './AuthLayout'
import { useUserAuth } from '../../auth/UserAuth'
import { authErrorKey, retrySeconds } from '../../auth/messages'
import { useI18n } from '../../i18n'
import { Link } from '../../lib/router'

/**
 * `/forgot-password` — khôi phục bằng email + mã khôi phục dùng một lần.
 * SQL Studio không dùng dịch vụ email/OTP trả phí nên mã khôi phục (CSPRNG, chỉ
 * lưu bản băm) là yếu tố xác thực thứ hai. Mỗi lần khôi phục sẽ xoay vòng mã.
 */
export function ForgotPasswordPage() {
  const { t } = useI18n()
  const { forgotPassword } = useUserAuth()

  const [email, setEmail] = useState('')
  const [recoveryCode, setRecoveryCode] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [wait, setWait] = useState(0)
  const [nextCode, setNextCode] = useState('')
  const [copied, setCopied] = useState(false)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const result = await forgotPassword({ email: email.trim(), recoveryCode: recoveryCode.trim(), newPassword })
      setNextCode(result.recoveryCode)
    } catch (failure) {
      setError(t(authErrorKey(failure)))
      setWait(retrySeconds(failure))
    } finally {
      setBusy(false)
    }
  }

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(nextCode)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2400)
    } catch {
      setCopied(false)
    }
  }

  if (nextCode) {
    return (
      <AuthLayout heading={t('auth.recoveryTitle')} description={t('auth.recoveryText')}>
        <div className="auth-form">
          <div className="auth-alert auth-alert-success"><AlertCircle size={16} /><span>{t('auth.ok.passwordChanged')}</span></div>
          <div className="auth-field">
            <label>{t('auth.recoveryCode')}</label>
            <code className="auth-code">{nextCode}</code>
            <span className="auth-field-hint">{t('auth.recoveryHint')}</span>
          </div>
          <button type="button" className="auth-submit" onClick={copyCode}>
            {copied ? t('auth.copied') : t('auth.copyCode')}
          </button>
          <Link className="auth-submit" to="/login">{t('auth.goLogin')}</Link>
        </div>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout heading={t('auth.forgot.title')} description={t('auth.forgot.subtitle')}>
      <form className="auth-form" onSubmit={submit} noValidate>
        {error && (
          <p className="auth-alert auth-alert-error" role="alert">
            <AlertCircle size={16} />
            <span>{error}{wait > 0 ? ` ${t('auth.retryAfter', { seconds: wait })}` : ''}</span>
          </p>
        )}

        <div className="auth-field">
          <label htmlFor="forgot-email">{t('auth.email')}</label>
          <div className="auth-input-wrap">
            <Mail size={16} />
            <input
              id="forgot-email"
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
          <label htmlFor="forgot-code">{t('auth.recoveryCode')}</label>
          <div className="auth-input-wrap">
            <KeyRound size={16} />
            <input
              id="forgot-code"
              type="text"
              required
              autoComplete="off"
              spellCheck={false}
              value={recoveryCode}
              placeholder={t('auth.recoveryCodePlaceholder')}
              onChange={(event) => setRecoveryCode(event.target.value)}
            />
          </div>
          <span className="auth-field-hint">{t('auth.recoveryWhere')}</span>
        </div>

        <div className="auth-field">
          <label htmlFor="forgot-password">{t('auth.newPassword')}</label>
          <div className="auth-input-wrap">
            <Lock size={16} />
            <input
              id="forgot-password"
              type={visible ? 'text' : 'password'}
              required
              autoComplete="new-password"
              value={newPassword}
              placeholder={t('auth.newPasswordPlaceholder')}
              onChange={(event) => setNewPassword(event.target.value)}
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
          {busy ? t('auth.forgot.loading') : t('auth.forgot.submit')}
          {!busy && <ArrowRight size={16} />}
        </button>

        <p className="auth-switch">
          <Link to="/login">{t('auth.loginLink')}</Link>
        </p>
      </form>
    </AuthLayout>
  )
}
