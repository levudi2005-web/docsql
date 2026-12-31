import {
  Activity,
  ArrowLeftRight,
  BookOpen,
  Bot,
  ChevronDown,
  CircleHelp,
  Gauge,
  LayoutDashboard,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  Table2,
  TerminalSquare,
  WandSparkles,
  type LucideIcon,
} from 'lucide-react'
import { useI18n, type TranslationKey } from '../i18n'
import logoUrl from '../assets/logo.png'

export type PageId = 'dashboard' | 'designer' | 'converter' | 'playground' | 'simulator' | 'analyzer' | 'docs'

type NavItem = {
  id: PageId
  labelKey: TranslationKey
  icon: LucideIcon
  isNew?: boolean
}

const groups: Array<{ labelKey: TranslationKey; items: NavItem[] }> = [
  {
    labelKey: 'nav.group.workspace',
    items: [
      { id: 'dashboard', labelKey: 'nav.dashboard', icon: LayoutDashboard },
      { id: 'designer', labelKey: 'nav.designer', icon: Table2 },
      { id: 'converter', labelKey: 'nav.converter', icon: ArrowLeftRight, isNew: true },
      { id: 'playground', labelKey: 'nav.playground', icon: TerminalSquare },
      { id: 'simulator', labelKey: 'nav.simulator', icon: Activity },
    ],
  },
  {
    labelKey: 'nav.group.ai',
    items: [
      { id: 'analyzer', labelKey: 'nav.analyzer', icon: Bot, isNew: true },
      { id: 'docs', labelKey: 'nav.docs', icon: BookOpen },
    ],
  },
]

type SidebarProps = {
  page: PageId
  collapsed: boolean
  onNavigate: (page: PageId) => void
  onToggle: () => void
}

export function Sidebar({ page, collapsed, onNavigate, onToggle }: SidebarProps) {
  const { t } = useI18n()
  const toggleLabel = collapsed ? t('nav.expand') : t('nav.collapse')

  return (
    <aside className={`sidebar ${collapsed ? 'sidebar-collapsed' : ''}`}>
      <div className="brand">
        <div className="brand-mark" title={t('app.name')}>
          <img src={logoUrl} alt={t('app.name')} width={560} height={311} />
        </div>
        {!collapsed && (
          <div className="brand-copy">
            <strong>{t('app.name')}</strong>
          </div>
        )}
        {!collapsed && (
          <button type="button" className="sidebar-collapse" onClick={onToggle} aria-label={toggleLabel} title={toggleLabel}>
            <PanelLeftClose size={17} />
          </button>
        )}
      </div>

      {collapsed && (
        <button type="button" className="sidebar-collapse sidebar-collapse-rail" onClick={onToggle} aria-label={toggleLabel} title={toggleLabel}>
          <PanelLeftOpen size={17} />
        </button>
      )}

      <nav className="sidebar-nav" aria-label={t('nav.aria')}>
        {groups.map((group) => (
          <div className="nav-group" key={group.labelKey}>
            {!collapsed && <span className="nav-group-label">{t(group.labelKey)}</span>}
            {group.items.map(({ id, labelKey, icon: Icon, isNew }) => {
              const label = t(labelKey)
              const active = page === id
              return (
                <button
                  type="button"
                  key={id}
                  className={`nav-item ${active ? 'nav-item-active' : ''}`}
                  title={collapsed ? label : undefined}
                  aria-label={label}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => onNavigate(id)}
                >
                  <Icon size={18} strokeWidth={1.8} />
                  {!collapsed && <span className="nav-item-label">{label}</span>}
                  {!collapsed && isNew && <span className="nav-new">{t('nav.new')}</span>}
                </button>
              )
            })}
          </div>
        ))}
        <div className="nav-group system-group">
          {!collapsed && <span className="nav-group-label">{t('nav.group.system')}</span>}
          <button type="button" className="nav-item" title={collapsed ? t('nav.settings') : undefined} aria-label={t('nav.settings')}>
            <Settings size={18} strokeWidth={1.8} />
            {!collapsed && <span className="nav-item-label">{t('nav.settings')}</span>}
          </button>
          <button type="button" className="nav-item" title={collapsed ? t('nav.help') : undefined} aria-label={t('nav.help')}>
            <CircleHelp size={18} strokeWidth={1.8} />
            {!collapsed && <span className="nav-item-label">{t('nav.help')}</span>}
          </button>
        </div>
      </nav>

      <div className="sidebar-bottom">
        {!collapsed && (
          <>
            <div className="workspace-card">
              <div className="workspace-icon"><Gauge size={16} /></div>
              <div className="workspace-info">
                <span>{t('nav.workspace')}</span>
                <strong>{t('nav.personalWorkspace')}</strong>
              </div>
              <ChevronDown size={15} className="workspace-chevron" />
            </div>
            <div className="user-row">
              <div className="avatar">JD</div>
              <div className="user-copy"><strong>{t('nav.userName')}</strong><span>{t('nav.userPlan')}</span></div>
              <button type="button" className="icon-button user-menu" aria-label={t('nav.moreOptions')}>
                <WandSparkles size={16} />
              </button>
            </div>
          </>
        )}
        {collapsed && <div className="avatar sidebar-avatar">JD</div>}
      </div>
    </aside>
  )
}
