import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, X } from 'lucide-react'
import { ADMIN_BASE, ADMIN_LOGIN_PATH, legacyAdminRedirect } from './admin/routes'
import { AppearanceProvider, useAppearance } from './appearance'
import { AdminAuthProvider } from './auth/AdminAuth'
import { UserAuthProvider } from './auth/UserAuth'
import { AdminLoginPage } from './components/admin/AdminLoginPage'
import { AdminShell } from './components/admin/AdminShell'
import { AIAssistant } from './components/AIAssistant'
import { ForgotPasswordPage } from './components/auth/ForgotPasswordPage'
import { LoginPage } from './components/auth/LoginPage'
import { RegisterPage } from './components/auth/RegisterPage'
import { RequireUser, UserDashboardPage, UserProjectsPage } from './components/auth/UserPages'
import { ConverterPage } from './components/ConverterPage'
import { Designer } from './components/Designer'
import { FileLibraryModal } from './components/FileLibraryModal'
import { Header } from './components/Header'
import { HelpModal } from './components/HelpModal'
import { LibraryModal } from './components/LibraryModal'
import { ProjectsPage } from './components/ProjectsPage'
import { SettingsModal } from './components/SettingsModal'
import { defaultSqlQuery, WorkspacePage } from './components/WorkspacePage'
import { I18nProvider, useI18n } from './i18n'
import { RouterProvider, useRouter } from './lib/router'
import { pageIds, type PageId } from './nav'
import type { Accent, ThemeMode } from './theme'
import type { AssistantDatabaseContext } from './types'
import './App.css'
import './styles/admin.css'

/** Studio pages are addressable: `/...?view=designer`. Unknown values fall back. */
function pageFromSearch(search: string): PageId {
  const view = new URLSearchParams(search).get('view')
  return view && (pageIds as string[]).includes(view) ? (view as PageId) : 'designer'
}

function AppShell() {
  const { t } = useI18n()
  const { settings, dark, setMode, setAccent } = useAppearance()
  const { path, search, navigate } = useRouter()
  // Deep-linkable workspace: the URL keeps the open page across reloads and
  // shared links, so `?view=playground` lands on the SQL editor.
  const page = pageFromSearch(search)
  const setPage = useCallback(
    (next: PageId) => navigate(`${path}?view=${next}`, { replace: true }),
    [navigate, path],
  )
  const createProject = useCallback(
    () => navigate(`${path}?view=projects&intent=new`, { replace: true }),
    [navigate, path],
  )
  const [detailOpen, setDetailOpen] = useState(true)
  const [toast, setToast] = useState('')
  const [assistantOpen, setAssistantOpen] = useState(false)
  // The library dialog is shared by the account menu, the SQL editor and the
  // Designer's import dialog, so `App` owns it and every entry point just opens it.
  const [libraryOpen, setLibraryOpen] = useState(false)
  // Kho SQL (tệp văn bản lưu trong D1) là hộp thoại riêng, không dùng chung
  // trạng thái với thư viện đoạn SQL ở trên.
  const [filesOpen, setFilesOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [sqlQuery, setSqlQuery] = useState(defaultSqlQuery)
  const [databaseContext, setDatabaseContext] = useState<AssistantDatabaseContext>({
    projectName: 'E-commerce Database',
    dialect: 'MySQL',
    tables: [],
    relationships: [],
    sqlSchema: '',
  })
  const toastTimer = useRef(0)

  useEffect(() => () => window.clearTimeout(toastTimer.current), [])

  const showToast = (message: string) => {
    window.clearTimeout(toastTimer.current)
    setToast(message)
    toastTimer.current = window.setTimeout(() => setToast(''), 3600)
  }

  return (
    <div className={`app-shell ${dark ? 'dark-theme' : ''}`} data-accent={settings.accent}>
      <Header
        page={page}
        dark={dark}
        mode={settings.mode}
        accent={settings.accent}
        onAccentChange={(accent: Accent) => setAccent(accent)}
        onModeChange={(mode: ThemeMode) => setMode(mode)}
        onToggleTheme={() => setMode(dark ? 'light' : 'dark')}
        onNavigate={setPage}
        onCreateProject={createProject}
        onOpenAssistant={() => setAssistantOpen(true)}
        onOpenLibrary={() => setLibraryOpen(true)}
        onOpenFiles={() => setFilesOpen(true)}
        onOpenAuth={() => navigate('/login')}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenHelp={() => setHelpOpen(true)}
      />
      <main className="app-main">
        {/* `key={page}` remounts the pane so the light page transition always runs. */}
        <div className="page-enter" key={page}>
          {page === 'designer' ? (
            <Designer
              detailOpen={detailOpen}
              onToggleDetail={() => setDetailOpen((current) => !current)}
              onToast={showToast}
              onContextChange={setDatabaseContext}
              onOpenConverter={() => setPage('converter')}
              onOpenLibrary={() => setLibraryOpen(true)}
            />
          ) : page === 'converter' ? (
            <ConverterPage onToast={showToast} onOpenDesigner={() => setPage('designer')} />
          ) : page === 'projects' ? (
            <ProjectsPage
              onToast={showToast}
              onOpenProject={() => setPage('designer')}
              createIntent={new URLSearchParams(search).get('intent') === 'new'}
              onIntentHandled={() => navigate(`${path}?view=projects`, { replace: true })}
            />
          ) : (
            <WorkspacePage
              page={page}
              dark={dark}
              onToast={showToast}
              query={sqlQuery}
              onQueryChange={setSqlQuery}
              onOpenLibrary={() => setLibraryOpen(true)}
              onNavigate={setPage}
              onCreateProject={createProject}
            />
          )}
        </div>
      </main>
      <AIAssistant
        open={assistantOpen}
        onClose={() => setAssistantOpen(false)}
        context={databaseContext}
        query={sqlQuery}
      />
      {libraryOpen && (
        <LibraryModal
          sql={sqlQuery}
          onLoad={(sql, name) => {
            setSqlQuery(sql)
            showToast(t('lib.loaded', { name }))
            setLibraryOpen(false)
          }}
          onClose={() => setLibraryOpen(false)}
          onToast={showToast}
          onSignIn={() => {
            setLibraryOpen(false)
            navigate('/login')
          }}
        />
      )}
      {filesOpen && <FileLibraryModal onClose={() => setFilesOpen(false)} onToast={showToast} />}
      {settingsOpen && (
        <SettingsModal
          mode={settings.mode}
          accent={settings.accent}
          onModeChange={(mode: ThemeMode) => setMode(mode)}
          onAccentChange={(accent: Accent) => setAccent(accent)}
          onOpenLibrary={() => {
            setSettingsOpen(false)
            setLibraryOpen(true)
          }}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {helpOpen && (
        <HelpModal
          mode={settings.mode}
          accent={settings.accent}
          dark={dark}
          onOpenDocs={() => {
            setHelpOpen(false)
            setPage('docs')
          }}
          onToast={showToast}
          onClose={() => setHelpOpen(false)}
        />
      )}
      {toast && (
        <div className="toast-message" role="status">
          <span className="toast-check"><Check size={14} /></span>
          <span className="toast-text">{toast}</span>
          <button type="button" className="toast-close" aria-label={t('toast.dismiss')} onClick={() => setToast('')}><X size={14} /></button>
        </div>
      )}
    </div>
  )
}

function App() {
  return (
    <I18nProvider>
      <AppearanceProvider>
        <RouterProvider>
          {/* Hai nhà cung cấp phiên hoàn toàn tách biệt: User và Admin không dùng chung token/cookie. */}
          <UserAuthProvider>
            <AdminAuthProvider>
              <RouteOutlet />
            </AdminAuthProvider>
          </UserAuthProvider>
        </RouterProvider>
      </AppearanceProvider>
    </I18nProvider>
  )
}

/**
 * Bảng định tuyến cấp cao nhất.
 *   `/login`, `/register`, `/forgot-password` — xác thực người dùng
 *   `/internal/a8f92d71c6e84b/admin`          — xác thực quản trị (giao diện riêng)
 *   `/internal/a8f92d71c6e84b/admin/*`        — bảng điều khiển quản trị
 *   `/dashboard`, `/projects`, `/editor`      — khu vực người dùng (yêu cầu phiên User)
 *   mọi đường dẫn khác                        — studio SQL (giữ nguyên như trước)
 */
function RouteOutlet() {
  const { path, navigate } = useRouter()
  // Đường dẫn `/admin/*` cũ được chuyển sang địa chỉ quản trị cố định.
  const legacy = legacyAdminRedirect(path)

  useEffect(() => {
    if (legacy) navigate(legacy, { replace: true })
  }, [legacy, navigate])

  if (legacy) return null
  if (path === '/login') return <LoginPage />
  if (path === '/register') return <RegisterPage />
  if (path === '/forgot-password') return <ForgotPasswordPage />
  if (path === ADMIN_LOGIN_PATH) return <AdminLoginPage />
  if (path.startsWith(`${ADMIN_BASE}/`)) return <AdminShell />
  if (path === '/dashboard') return <RequireUser><UserDashboardPage /></RequireUser>
  if (path === '/projects') return <RequireUser><UserProjectsPage /></RequireUser>
  if (path === '/editor') return <RequireUser><AppShell /></RequireUser>
  return <AppShell />
}

export default App


