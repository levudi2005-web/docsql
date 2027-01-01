import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, FolderOpen, Languages, Menu, Moon, Plus, Sparkles, Sun, X } from 'lucide-react'
import { useI18n } from '../i18n'
import { groupOfPage, navGroups, type NavGroup, type PageId } from '../nav'
import type { Accent, ThemeMode } from '../theme'
import logoUrl from '../assets/logo-mark.png'
import { AccountMenu } from './AccountMenu'

type HeaderProps = {
  page: PageId
  dark: boolean
  mode: ThemeMode
  accent: Accent
  onAccentChange: (accent: Accent) => void
  onModeChange: (mode: ThemeMode) => void
  onToggleTheme: () => void
  onNavigate: (page: PageId) => void
  /** Mở form tạo dự án ở trang Dự án. */
  onCreateProject: () => void
  onOpenAssistant: () => void
  /** Mở kho SQL cá nhân (kiêm form đăng nhập khi chưa có phiên). */
  onOpenLibrary: () => void
  /** Mở Kho SQL — nơi lưu tệp HTML/PNG/PDF đã xuất (R2). */
  onOpenFiles: () => void
  onOpenAuth: () => void
  onOpenSettings: () => void
  onOpenHelp: () => void
}

/** Danh sách chức năng của một nhóm — dùng chung cho menu con và bảng điều hướng mobile. */
function GroupItems({
  group,
  page,
  onNavigate,
  onCreateProject,
  onAssistant,
}: {
  group: NavGroup
  page: PageId
  onNavigate: (page: PageId) => void
  onCreateProject: () => void
  onAssistant?: () => void
}) {
  const { t } = useI18n()
  return (
    <>
      {group.items.map((item) => {
        const ItemIcon = item.icon
        const current = page === item.id
        return (
          <button
            type="button"
            role="menuitem"
            key={item.id}
            className={`topnav-menuitem${current ? ' is-current' : ''}`}
            onClick={() => onNavigate(item.id)}
          >
            <span className="topnav-menuicon"><ItemIcon size={15} strokeWidth={1.8} /></span>
            <span className="topnav-menucopy">
              <strong>{t(item.labelKey)}</strong>
              <small>{t(item.hintKey)}</small>
            </span>
            {current && <Check size={13} className="topnav-menuclear" />}
          </button>
        )
      })}
      {group.id === 'projects' && (
        <button type="button" role="menuitem" className="topnav-menuitem" onClick={onCreateProject}>
          <span className="topnav-menuicon"><Plus size={15} strokeWidth={1.8} /></span>
          <span className="topnav-menucopy">
            <strong>{t('pr.new')}</strong>
            <small>{t('nav.hint.newProject')}</small>
          </span>
        </button>
      )}
      {group.id === 'aiDocs' && onAssistant && (
        <button type="button" role="menuitem" className="topnav-menuitem" onClick={onAssistant}>
          <span className="topnav-menuicon"><Sparkles size={15} strokeWidth={1.8} /></span>
          <span className="topnav-menucopy">
            <strong>{t('top.askAi')}</strong>
            <small>{t('nav.hint.assistant')}</small>
          </span>
        </button>
      )}
    </>
  )
}

/**
 * Thanh điều hướng ngang — thay cho sidebar dọc cũ.
 * Trái: thương hiệu. Giữa: đúng 5 nhóm, mỗi nhóm mở menu con. Phải: hành động
 * nhanh (trợ lý AI, ngôn ngữ, sáng/tối) và menu tài khoản (kho cá nhân, cài
 * đặt, trợ giúp, đăng nhập) — xem DESIGN_SYSTEM.md §12.
 */
export function Header({
  page,
  dark,
  mode,
  accent,
  onAccentChange,
  onModeChange,
  onToggleTheme,
  onNavigate,
  onCreateProject,
  onOpenAssistant,
  onOpenLibrary,
  onOpenFiles,
  onOpenAuth,
  onOpenSettings,
  onOpenHelp,
}: HeaderProps) {
  const { t, lang, toggleLang } = useI18n()
  const activeGroup = groupOfPage(page)
  const [openGroup, setOpenGroup] = useState<string | null>(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const navRef = useRef<HTMLElement>(null)

  useEffect(() => {
    if (!openGroup) return
    const handlePointer = (event: MouseEvent) => {
      if (!navRef.current?.contains(event.target as Node)) setOpenGroup(null)
    }
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenGroup(null)
    }
    document.addEventListener('mousedown', handlePointer)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handlePointer)
      document.removeEventListener('keydown', handleKey)
    }
  }, [openGroup])

  useEffect(() => {
    if (!sheetOpen) return
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSheetOpen(false)
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [sheetOpen])

  const go = (next: PageId) => {
    onNavigate(next)
    setOpenGroup(null)
    setSheetOpen(false)
  }

  const createProject = () => {
    onCreateProject()
    setOpenGroup(null)
    setSheetOpen(false)
  }

  const assistant = () => {
    onOpenAssistant()
    setOpenGroup(null)
    setSheetOpen(false)
  }

  return (
    <header className="topbar">
      <button type="button" className="topbar-brand" onClick={() => go('dashboard')} title={t('app.name')}>
        <img src={logoUrl} alt="" width={560} height={311} />
        <span>{t('app.name')}</span>
      </button>

      <button
        type="button"
        className="topbar-burger"
        onClick={() => setSheetOpen((current) => !current)}
        aria-label={t('nav.primary')}
        aria-expanded={sheetOpen}
        aria-controls="studio-nav"
        title={t('nav.primary')}
      >
        {sheetOpen ? <X size={17} /> : <Menu size={17} />}
      </button>

      <nav className="topnav" aria-label={t('nav.primary')} ref={navRef} id="studio-nav">
        {navGroups.map((group) => {
          const Icon = group.icon
          const open = openGroup === group.id
          const active = activeGroup?.id === group.id
          return (
            <div className="topnav-group" key={group.id}>
              <button
                type="button"
                className={`topnav-button${active ? ' is-active' : ''}${open ? ' is-open' : ''}`}
                aria-haspopup="true"
                aria-expanded={open}
                aria-label={t('nav.group.aria', { name: t(group.labelKey) })}
                onClick={() => setOpenGroup(open ? null : group.id)}
              >
                <Icon size={15} strokeWidth={1.8} />
                <span>{t(group.labelKey)}</span>
                <ChevronDown size={12} className="topnav-chevron" />
              </button>
              {open && (
                <div className="topnav-menu" role="menu">
                  <GroupItems
                    group={group}
                    page={page}
                    onNavigate={go}
                    onCreateProject={createProject}
                    onAssistant={assistant}
                  />
                </div>
              )}
            </div>
          )
        })}
      </nav>

      <div className="topbar-actions">
        <button
          type="button"
          className="topbar-icon topbar-ai"
          aria-label={t('top.askAi')}
          title={t('top.askAi')}
          onClick={onOpenAssistant}
        >
          <Sparkles size={16} strokeWidth={1.8} />
        </button>
        <button
          type="button"
          className="topbar-icon topbar-files"
          aria-label={t('files.open')}
          title={t('files.open')}
          onClick={onOpenFiles}
        >
          <FolderOpen size={16} strokeWidth={1.8} />
        </button>
        <button type="button" className="topbar-icon topbar-lang" aria-label={t('top.language')} title={t('top.language')} onClick={toggleLang}>
          <Languages size={16} strokeWidth={1.8} />
          <span>{lang.toUpperCase()}</span>
        </button>
        <button
          type="button"
          className="topbar-icon"
          aria-label={dark ? t('top.themeToLight') : t('top.themeToDark')}
          title={dark ? t('top.themeToLight') : t('top.themeToDark')}
          onClick={onToggleTheme}
        >
          {dark ? <Moon size={16} strokeWidth={1.8} /> : <Sun size={16} strokeWidth={1.8} />}
        </button>
        <AccountMenu
          mode={mode}
          accent={accent}
          onModeChange={onModeChange}
          onAccentChange={onAccentChange}
          onOpenLibrary={onOpenLibrary}
          onOpenAuth={onOpenAuth}
          onOpenSettings={onOpenSettings}
          onOpenHelp={onOpenHelp}
        />
      </div>

      {sheetOpen && (
        <div className="topnav-sheet" role="dialog" aria-label={t('nav.primary')}>
          {navGroups.map((group) => (
            <div className="topnav-sheetgroup" key={group.id}>
              <span className="topnav-sheetlabel">{t(group.labelKey)}</span>
              <GroupItems
                group={group}
                page={page}
                onNavigate={go}
                onCreateProject={createProject}
                onAssistant={assistant}
              />
            </div>
          ))}
        </div>
      )}
    </header>
  )
}

