import type { ReactNode } from 'react'
import { Check, Database } from 'lucide-react'
import { useI18n } from '../../i18n'

type AuthLayoutProps = {
  heading: string
  description: string
  children: ReactNode
}

/**
 * Khung chung cho ba trang xác thực người dùng: bảng thương hiệu tím đậm bên
 * trái + thẻ biểu mẫu kính mờ bên phải (Soft UI + Pastel Glassmorphism).
 */
export function AuthLayout({ heading, description, children }: AuthLayoutProps) {
  const { t } = useI18n()
  return (
    <div className="auth-page">
      <div className="auth-shell">
        <aside className="auth-aside">
          <div className="auth-aside-brand">
            <span className="auth-aside-mark"><Database size={20} /></span>
            {t('app.name')}
          </div>
          <h2 className="auth-aside-title">{t('auth.asideTitle')}</h2>
          <p className="auth-aside-text">{t('auth.asideText')}</p>
          <ul className="auth-points">
            <li><Check size={14} />{t('auth.point1')}</li>
            <li><Check size={14} />{t('auth.point2')}</li>
            <li><Check size={14} />{t('auth.point3')}</li>
          </ul>
          <p className="auth-aside-foot">{t('auth.asideFoot')}</p>
        </aside>
        <section className="auth-card">
          <header className="auth-card-head">
            <h1>{heading}</h1>
            <p>{description}</p>
          </header>
          {children}
        </section>
      </div>
    </div>
  )
}
