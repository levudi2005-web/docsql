import { useEffect, useRef, useState } from 'react'
import { Check, X } from 'lucide-react'
import { AIAssistant } from './components/AIAssistant'
import { ConverterPage } from './components/ConverterPage'
import { Designer } from './components/Designer'
import { Header } from './components/Header'
import { Sidebar, type PageId } from './components/Sidebar'
import { defaultSqlQuery, WorkspacePage } from './components/WorkspacePage'
import { I18nProvider, useI18n } from './i18n'
import { readSettings, writeSettings, type Accent } from './theme'
import type { AssistantDatabaseContext } from './types'
import './App.css'

function AppShell() {
  const { t } = useI18n()
  const [page, setPage] = useState<PageId>('designer')
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [detailOpen, setDetailOpen] = useState(true)
  const [settings, setSettings] = useState(readSettings)
  const [toast, setToast] = useState('')
  const [assistantOpen, setAssistantOpen] = useState(false)
  const [sqlQuery, setSqlQuery] = useState(defaultSqlQuery)
  const [databaseContext, setDatabaseContext] = useState<AssistantDatabaseContext>({
    projectName: 'E-commerce Database',
    dialect: 'MySQL',
    tables: [],
    relationships: [],
    sqlSchema: '',
  })
  const toastTimer = useRef(0)

  useEffect(() => {
    writeSettings(settings)
    const themeColor = settings.dark ? '#17121f' : '#f3effb'
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', themeColor)
  }, [settings])

  useEffect(() => () => window.clearTimeout(toastTimer.current), [])

  const showToast = (message: string) => {
    window.clearTimeout(toastTimer.current)
    setToast(message)
    toastTimer.current = window.setTimeout(() => setToast(''), 3600)
  }

  return (
    <div className={`app-shell ${settings.dark ? 'dark-theme' : ''}`} data-accent={settings.accent}>
      <Sidebar
        page={page}
        collapsed={sidebarCollapsed}
        onNavigate={setPage}
        onToggle={() => setSidebarCollapsed((current) => !current)}
      />
      <div className="app-column">
        <Header
          page={page}
          dark={settings.dark}
          accent={settings.accent}
          onAccentChange={(accent: Accent) => setSettings((current) => ({ ...current, accent }))}
          onToggleTheme={() => setSettings((current) => ({ ...current, dark: !current.dark }))}
          onOpenAssistant={() => setAssistantOpen(true)}
        />
        <main className="app-main">
          {page === 'designer' ? (
            <Designer
              detailOpen={detailOpen}
              onToggleDetail={() => setDetailOpen((current) => !current)}
              onToast={showToast}
              onContextChange={setDatabaseContext}
              onOpenConverter={() => setPage('converter')}
            />
          ) : page === 'converter' ? (
            <ConverterPage
              onToast={showToast}
              onOpenDesigner={() => setPage('designer')}
            />
          ) : (
            <WorkspacePage page={page} dark={settings.dark} onToast={showToast} query={sqlQuery} onQueryChange={setSqlQuery} />
          )}
        </main>
      </div>
      <AIAssistant
        open={assistantOpen}
        onClose={() => setAssistantOpen(false)}
        context={databaseContext}
        query={sqlQuery}
      />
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
      <AppShell />
    </I18nProvider>
  )
}

export default App
