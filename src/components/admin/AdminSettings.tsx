import { useEffect, useState } from 'react'
import { AlertCircle, ShieldCheck } from 'lucide-react'
import { useAdminAuth } from '../../auth/AdminAuth'
import { authErrorKey } from '../../auth/messages'
import { useI18n } from '../../i18n'
import { api, formatTimestamp } from '../../lib/api'
import {
  AdminCard,
  AdminField,
  AdminLoading,
  AdminNote,
  AdminPageHead,
  AdminToggle,
  useAdminData,
} from './adminUi'

type AiPolicy = {
  settings: {
    dailyCallLimit: number
    userDailyCallLimit: number
    dailyTokenLimit: number
    timeoutMs: number
    maxRetries: number
    maxConcurrency: number
    fallbackEnabled: boolean
    fallbackProviderId: string
    logRetentionDays: number
  }
  providers: Array<{ id: string; name: string; enabled: boolean }>
  canEditPolicy: boolean
}

type SecurityResponse = {
  settings: {
    adminLoginEnabled: boolean
    adminIdleTimeoutSeconds: number
    adminSessionMaxSeconds: number
    userSessionIdleSeconds: number
    userSessionMaxSeconds: number
    maxFailedLogins: number
    lockoutSeconds: number
    secretProbeThreshold: number
    secretStepUpSeconds: number
  }
  secretKey: {
    configured: boolean
    pepperConfigured: boolean
    active: { id: string; label: string; fingerprint: string; createdAt: number } | null
  }
}

type AiDraft = Record<string, string>
type SecurityDraft = Record<string, string>

export function AdminSettings() {
  const { t } = useI18n()
  const { stepUp, secretVerifiedAt, refresh } = useAdminAuth()
  const policy = useAdminData<AiPolicy>('/api/admin/ai/policy')
  const security = useAdminData<SecurityResponse>('/api/admin/security')

  const [aiDraft, setAiDraft] = useState<AiDraft>({})
  const [secDraft, setSecDraft] = useState<SecurityDraft>({})
  const [fallbackOn, setFallbackOn] = useState(false)
  const [loginOn, setLoginOn] = useState(true)
  const [secretKey, setSecretKey] = useState('')
  const [label, setLabel] = useState('')
  const [revealed, setRevealed] = useState('')
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const [failure, setFailure] = useState('')

  useEffect(() => {
    if (!policy.data) return
    setAiDraft({
      daily_call_limit: String(policy.data.settings.dailyCallLimit),
      user_daily_call_limit: String(policy.data.settings.userDailyCallLimit),
      daily_token_limit: String(policy.data.settings.dailyTokenLimit),
      timeout_ms: String(policy.data.settings.timeoutMs),
      max_retries: String(policy.data.settings.maxRetries),
      max_concurrency: String(policy.data.settings.maxConcurrency),
      log_retention_days: String(policy.data.settings.logRetentionDays),
      fallback_provider_id: policy.data.settings.fallbackProviderId,
    })
    setFallbackOn(policy.data.settings.fallbackEnabled)
  }, [policy.data])

  useEffect(() => {
    if (!security.data) return
    setSecDraft({
      admin_idle_timeout_seconds: String(security.data.settings.adminIdleTimeoutSeconds),
      admin_session_max_seconds: String(security.data.settings.adminSessionMaxSeconds),
      max_failed_logins: String(security.data.settings.maxFailedLogins),
      lockout_seconds: String(security.data.settings.lockoutSeconds),
      secret_probe_threshold: String(security.data.settings.secretProbeThreshold),
      secret_step_up_seconds: String(security.data.settings.secretStepUpSeconds),
    })
    setLoginOn(security.data.settings.adminLoginEnabled)
  }, [security.data])

  const run = async (name: string, action: () => Promise<string>) => {
    setBusy(name)
    setFailure('')
    setNotice('')
    try {
      setNotice(await action())
      await Promise.all([policy.reload(), security.reload(), refresh()])
    } catch (problem) {
      setFailure(t(authErrorKey(problem)))
    } finally {
      setBusy('')
    }
  }

  const aiRows: Array<{ key: string; label: string }> = [
    { key: 'daily_call_limit', label: t('adm.settings.aiDaily') },
    { key: 'user_daily_call_limit', label: t('adm.settings.aiUserDaily') },
    { key: 'daily_token_limit', label: t('adm.settings.aiTokens') },
    { key: 'timeout_ms', label: t('adm.settings.aiTimeout') },
    { key: 'max_retries', label: t('adm.settings.aiRetries') },
    { key: 'max_concurrency', label: t('adm.settings.aiConcurrency') },
    { key: 'log_retention_days', label: t('adm.settings.aiRetention') },
  ]

  const secRows: Array<{ key: string; label: string }> = [
    { key: 'admin_idle_timeout_seconds', label: t('adm.settings.idle') },
    { key: 'admin_session_max_seconds', label: t('adm.settings.max') },
    { key: 'max_failed_logins', label: t('adm.settings.maxFailed') },
    { key: 'lockout_seconds', label: t('adm.settings.lockout') },
    { key: 'secret_probe_threshold', label: t('adm.settings.probe') },
    { key: 'secret_step_up_seconds', label: t('adm.settings.stepUp') },
  ]

  if (policy.error || security.error) return <AdminNote tone="danger">{policy.error || security.error}</AdminNote>
  if ((policy.loading && !policy.data) || (security.loading && !security.data)) return <AdminLoading />
  if (!policy.data || !security.data) return <AdminLoading />

  const canEditAi = policy.data.canEditPolicy

  return (
    <>
      <AdminPageHead title={t('adm.settings.pageTitle')} hint={t('adm.settings.pageHint')} />
      {failure && <AdminNote tone="danger">{failure}</AdminNote>}
      {notice && <AdminNote tone="ok">{notice}</AdminNote>}

      <AdminCard title={t('adm.settings.stepUpTitle')} subtitle={t('adm.settings.stepUpText')}>
        <div className="adm-toolbar">
          <input
            className="adm-input is-secret"
            type="password"
            value={secretKey}
            placeholder="ADM-XXXX-XXXX-…"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setSecretKey(event.target.value)}
          />
          <button
            type="button"
            className="adm-btn is-primary"
            disabled={busy === 'stepUp' || !secretKey}
            onClick={() => void run('stepUp', async () => {
              await stepUp(secretKey.trim())
              setSecretKey('')
              return t('adm.settings.stepUpDone')
            })}
          >
            <ShieldCheck size={13} />{t('adm.settings.stepUpSubmit')}
          </button>
          <span className="adm-note">
            {secretVerifiedAt ? t('adm.settings.stepUpAt', { time: formatTimestamp(secretVerifiedAt) }) : t('adm.settings.stepUpNever')}
          </span>
        </div>
      </AdminCard>

      <AdminCard title={t('adm.settings.aiTitle')} subtitle={canEditAi ? t('adm.settings.aiHint') : t('adm.settings.aiReadOnly')}>
        <div className="adm-formgrid">
          {aiRows.map((row) => (
            <AdminField key={row.key} label={row.label}>
              <input
                className="adm-input"
                type="number"
                disabled={!canEditAi}
                value={aiDraft[row.key] ?? ''}
                onChange={(event) => setAiDraft({ ...aiDraft, [row.key]: event.target.value })}
              />
            </AdminField>
          ))}
        </div>
        <div className="adm-toolbar">
          <AdminToggle checked={fallbackOn} disabled={!canEditAi} label={t('adm.settings.aiFallback')} onChange={setFallbackOn} />
          <span className="adm-note">{t('adm.settings.aiFallback')}</span>
          <select
            className="adm-select"
            disabled={!canEditAi}
            value={aiDraft.fallback_provider_id ?? ''}
            aria-label={t('adm.settings.aiFallbackProvider')}
            onChange={(event) => setAiDraft({ ...aiDraft, fallback_provider_id: event.target.value })}
          >
            <option value="">{t('adm.settings.aiNoFallback')}</option>
            {policy.data.providers.map((provider) => (
              <option key={provider.id} value={provider.id}>{provider.name}</option>
            ))}
          </select>
          <button
            type="button"
            className="adm-btn is-primary"
            disabled={!canEditAi || busy === 'ai'}
            onClick={() => void run('ai', async () => {
              await api.patch(
                '/api/admin/ai/policy',
                { ...aiDraft, fallbackEnabled: fallbackOn },
                'admin',
              )
              return t('adm.settings.aiSaved')
            })}
          >
            {t('adm.settings.save')}
          </button>
        </div>
        <p className="adm-note">{t('adm.settings.aiBounds')}</p>
      </AdminCard>

      <AdminCard title={t('adm.settings.policyTitle')} subtitle={t('adm.settings.policyNote')}>
        <div className="adm-formgrid">
          {secRows.map((row) => (
            <AdminField key={row.key} label={row.label}>
              <input
                className="adm-input"
                type="number"
                value={secDraft[row.key] ?? ''}
                onChange={(event) => setSecDraft({ ...secDraft, [row.key]: event.target.value })}
              />
            </AdminField>
          ))}
        </div>
        <div className="adm-toolbar">
          <AdminToggle checked={loginOn} label={t('adm.settings.loginEnabled')} onChange={setLoginOn} />
          <span className="adm-note">{loginOn ? t('adm.settings.loginOn') : t('adm.settings.loginOff')}</span>
          <button
            type="button"
            className="adm-btn is-primary"
            disabled={busy === 'policy'}
            onClick={() => void run('policy', async () => {
              const payload: Record<string, unknown> = { admin_login_enabled: loginOn }
              for (const row of secRows) payload[row.key] = Number(secDraft[row.key])
              await api.patch('/api/admin/security', payload, 'admin')
              return t('adm.settings.policySaved')
            })}
          >
            {t('adm.settings.save')}
          </button>
        </div>
      </AdminCard>

      <AdminCard title={t('adm.settings.secretTitle')} subtitle={t('adm.settings.secretNote')}>
        <p className="adm-note">
          {security.data.secretKey.active
            ? t('adm.settings.secretActive', {
                fingerprint: security.data.secretKey.active.fingerprint,
                time: formatTimestamp(security.data.secretKey.active.createdAt),
              })
            : t('adm.settings.secretMissing')}
        </p>
        {!security.data.secretKey.pepperConfigured && (
          <p className="adm-alert is-warn"><AlertCircle size={14} /><span>{t('adm.settings.pepperMissing')}</span></p>
        )}
        {revealed && (
          <div className="adm-secret-reveal">
            <strong>{t('adm.settings.secretRevealTitle')}</strong>
            <code>{revealed}</code>
            <span>{t('adm.settings.secretRevealText')}</span>
          </div>
        )}
        <div className="adm-toolbar">
          <input
            className="adm-input"
            value={label}
            placeholder={t('adm.settings.secretLabel')}
            onChange={(event) => setLabel(event.target.value)}
          />
          <button
            type="button"
            className="adm-btn is-primary"
            disabled={busy === 'rotate'}
            onClick={() => void run('rotate', async () => {
              const result = await api.post<{ secretKey: string | null }>(
                '/api/admin/secret-key/rotate',
                { label: label.trim() || undefined },
                'admin',
              )
              setRevealed(result.secretKey ?? '')
              setLabel('')
              return t('adm.settings.secretRotated')
            })}
          >
            {t('adm.settings.rotate')}
          </button>
          <button
            type="button"
            className="adm-btn is-danger"
            disabled={busy === 'revoke' || !security.data.secretKey.configured}
            onClick={() => void run('revoke', async () => {
              await api.post('/api/admin/secret-key/revoke', {}, 'admin')
              return t('adm.settings.secretRevoked')
            })}
          >
            {t('adm.settings.revoke')}
          </button>
          <button
            type="button"
            className="adm-btn is-danger"
            disabled={busy === 'sessions'}
            onClick={() => void run('sessions', async () => {
              const result = await api.post<{ revoked: number }>('/api/admin/sessions/revoke-all', { keepCurrent: true }, 'admin')
              return t('adm.settings.sessionsRevoked', { count: result.revoked })
            })}
          >
            {t('adm.settings.revokeAllSessions')}
          </button>
        </div>
      </AdminCard>
    </>
  )
}
