import { useEffect, useRef, useState } from 'react'
import './App.css'
import './Dashboard.css'
import './Pay.css'
import './AccountMenu.css'
import './Responsive.css'
import './AttendanceReview.css'
import './AttendanceReviewCompact.css'
import './ClassicWorkspace.css'
import './ClassicProfilePay.css'
import './ClassicRecords.css'
import { WorkspaceShell } from './components/WorkspaceShell'
import { AccountPhotoProvider } from './components/AccountProfileAvatar'
import { essSessionEndedEvent, getToken, logoutSession, me } from './services/essApi'
import { ensureBrowserSession } from './services/browserSession'
import type { User, View } from './types'
import { DashboardPage } from './pages/DashboardPage'
import { LeavePage } from './pages/LeavePage'
import { LoginPage } from './pages/LoginPage'
import { PayPage } from './pages/PayPage'
import { PlaceholderPage } from './pages/PlaceholderPage'
import { ProfilePage } from './pages/ProfilePage'
import { TaxPage } from './pages/TaxPage'
import { TasksPage } from './pages/TasksPage'
import { TravelPage } from './pages/TravelPage'
import { ExpensePage } from './pages/ExpensePage'
import { RecruitmentPage } from './pages/RecruitmentPage'
import { ChangePasswordPage } from './pages/ChangePasswordPage'
import { AttendanceReviewPage } from './pages/AttendanceReviewPage'
import { AttendancePage } from './pages/AttendancePage'
import { canMaintainTravelExpense } from './utils/access'
import { PeopleHubDashboard } from './peoplehub/PeopleHubDashboard'
import { PeopleHubRequestsTabs, PeopleHubTeam } from './peoplehub/PeopleHubPages'
import type { PeopleHubProgress } from './peoplehub/PeopleHubChrome'
import { PeopleHubLanguageProvider } from './peoplehub/PeopleHubLanguageProvider'
import { PeopleHubRewardsProvider } from './peoplehub/PeopleHubRewardsProvider'
import { PeopleHubPeople } from './peoplehub/PeopleHubPeople'
import { EssMessagesPage } from './pages/EssMessagesPage'
import { SupportCall } from './shared/SupportCall'
import { essFetch } from './services/essApi'
import type { EssMessageIntent } from './pages/EssMessagesPage'
import type { EssChatRecipient } from './services/essMessagingService'

const viewStorageKey = 'ess.current.view'
const viewRoutes: Record<View, string> = {
  Dashboard: 'home',
  'My Profile': 'profile',
  Leave: 'leave',
  Travel: 'travel',
  Expense: 'expenses',
  Recruitment: 'recruitment',
  Attendance: 'attendance',
  'Attendance Review': 'attendance-review',
  Pay: 'pay',
  Tax: 'tax',
  'My Tasks': 'my-tasks',
  Team: 'team',
  People: 'people',
  Messages: 'messages',
  Approvals: 'approvals',
  Support: 'support',
}
const views = Object.keys(viewRoutes) as View[]
const routeViews = Object.fromEntries(Object.entries(viewRoutes).map(([view, route]) => [route, view])) as Record<string, View>

const routeView = () => {
  const route = (window.location.hash.replace(/^#\/?/, '') || window.location.pathname.replace(/^\/+/, '') || '').toLowerCase()
  return routeViews[route]
}
const savedView = () => {
  const route = routeView()
  if (route && views.includes(route)) return route
  const value = localStorage.getItem(viewStorageKey) as View | null
  return value && views.includes(value) ? value : 'Dashboard'
}

const setViewUrl = (view: View, replace = false) => {
  const next = `#/${viewRoutes[view]}`
  if (window.location.hash === next) return
  if (replace) window.history.replaceState(null, '', next)
  else window.history.pushState(null, '', next)
}

export default function App() {
  const [user, setUser] = useState<User | null>(null)
  const [view, setView] = useState<View>(savedView)
  const [changePasswordOpen, setChangePasswordOpen] = useState(false)
  const [sessionNotice, setSessionNotice] = useState('')
  const authVersion = useRef(0)

  useEffect(() => {
    const ended = (event: Event) => {
      authVersion.current++
      const message = (event as CustomEvent<{ message?: string }>).detail?.message
      setSessionNotice(message || 'Your session has ended. Please sign in again.')
      setUser(null); setChangePasswordOpen(false); setView('Dashboard'); setViewUrl('Dashboard', true)
    }
    window.addEventListener(essSessionEndedEvent, ended)
    return () => window.removeEventListener(essSessionEndedEvent, ended)
  }, [])
  useEffect(() => {
    let active = true
    const controller = new AbortController(), version = authVersion.current
    void ensureBrowserSession().then(async () => {
      if (!active || version !== authVersion.current) return
      const token = getToken()
      if (!token) return
      const next = await me(controller.signal)
      if (active && version === authVersion.current && getToken() === token && next) setUser(next)
    }).catch(() => undefined)
    return () => { active = false; controller.abort() }
  }, [])
  useEffect(() => {
    if (!user) return
    let active = true, pending: AbortController | null = null
    const validateSession = async () => {
      if (!active || pending || document.visibilityState === 'hidden') return
      // A signed-out tab may be confirming a login conflict; leave that form intact.
      if (!getToken()) return
      const controller = new AbortController(); pending = controller
      const timeout = window.setTimeout(() => controller.abort(), 15000)
      try {
        await me(controller.signal)
      } catch { /* A network interruption must not sign out a valid session. */ }
      finally { window.clearTimeout(timeout); if (pending === controller) pending = null }
    }
    const validate = () => { void validateSession() }
    window.addEventListener('focus', validate)
    document.addEventListener('visibilitychange', validate)
    const timer = window.setInterval(validate, 30000)
    return () => {
      active = false; pending?.abort(); window.clearInterval(timer)
      window.removeEventListener('focus', validate); document.removeEventListener('visibilitychange', validate)
    }
  }, [user])
  useEffect(() => {
    const syncFromUrl = () => {
      const next = routeView()
      if (next && views.includes(next)) setView(next)
    }
    window.addEventListener('hashchange', syncFromUrl)
    window.addEventListener('popstate', syncFromUrl)
    return () => {
      window.removeEventListener('hashchange', syncFromUrl)
      window.removeEventListener('popstate', syncFromUrl)
    }
  }, [])
  useEffect(() => {
    localStorage.setItem(viewStorageKey, view)
    setViewUrl(view, !window.location.hash)
  }, [view])

  if (!user) return <LoginPage sessionNotice={sessionNotice} onLogin={next => {
    authVersion.current++; setSessionNotice(''); setChangePasswordOpen(false); setUser(next)
  }} />
  if (user.mustChangePassword || changePasswordOpen) return <ChangePasswordPage forced={user.mustChangePassword} peopleHub={preference(peopleHubPreferenceKey(user))} onChanged={next => {
    if (user.mustChangePassword && next.employeeId && next.roles.includes('employee')) setView('My Profile')
    setUser(next); setChangePasswordOpen(false)
  }} onCancel={() => setChangePasswordOpen(false)} />

  const employeeSelf = Boolean(user.employeeId && user.roles.includes('employee'))
  const attendanceManager = user.permissions.some(permission => ['mss.attendance.manage', 'mss.attendance.client.manage'].includes(permission.toLowerCase()))
  const manager = user.roles.some(role => ['mss_manager', 'hr_manager', 'payroll_approver', 'super_admin', 'client_attendance_operator'].includes(role)) || attendanceManager
  const logout = () => {
    authVersion.current++; void logoutSession(); setSessionNotice(''); setUser(null); setChangePasswordOpen(false)
    setView('Dashboard'); setViewUrl('Dashboard', true)
  }

  return <AccountPhotoProvider key={`${user.id}:${user.clientId}:${user.employeeId}`}>
    <SignedInWorkspace user={user} view={view} manager={manager} employeeSelf={employeeSelf} setView={setView} onLogout={logout} onChangePassword={() => setChangePasswordOpen(true)} />
  </AccountPhotoProvider>
}

type WorkspaceProps = { view: View; manager: boolean; employeeSelf: boolean; user: User; setView: (view: View) => void }
type AttendanceIntent = { date?: string; kind: 'MissPunch' | 'OD' }

function peopleHubPreferenceKey(user: User) { return `ess.peoplehub:${user.id}:${user.clientId ?? 'none'}` }

function preference(key: string) {
  try { return localStorage.getItem(key) === 'on' } catch { return false }
}

function savePreference(key: string, enabled: boolean) {
  try { localStorage.setItem(key, enabled ? 'on' : 'off') } catch { /* The current view still works with storage disabled. */ }
}

function SignedInWorkspace({ user, view, manager, employeeSelf, setView, onLogout, onChangePassword }: WorkspaceProps & { onLogout: () => void; onChangePassword: () => void }) {
  const preferenceKey = peopleHubPreferenceKey(user)
  const [peopleHub, setPeopleHub] = useState(() => preference(preferenceKey))
  const [soundEnabled, setSoundEnabled] = useState(() => preference(`${preferenceKey}:sound`))
  const [progress, setProgress] = useState<PeopleHubProgress | null>(null)
  const [taskId, setTaskId] = useState<number | null>(null)
  const [taskRefresh, setTaskRefresh] = useState(0)
  const [attendanceIntent, setAttendanceIntent] = useState<AttendanceIntent | null>(null)
  const [messageIntent, setMessageIntent] = useState<EssMessageIntent | null>(null)
  const openAttendance = (kind: AttendanceIntent['kind'], date?: string) => {
    setAttendanceIntent({ date, kind })
    setView('Attendance')
  }
  const togglePeopleHub = () => {
    const next = !peopleHub
    savePreference(preferenceKey, next)
    setPeopleHub(next)
  }
  const openDirectChat = (recipient: EssChatRecipient) => {
    setMessageIntent(recipient)
    setView('Messages')
  }
  const toggleSound = () => {
    savePreference(`${preferenceKey}:sound`, !soundEnabled)
    setSoundEnabled(!soundEnabled)
  }

  return <PeopleHubLanguageProvider enabled={peopleHub} storageKey={`${preferenceKey}:language`}>
  <PeopleHubRewardsProvider storageKey={`${preferenceKey}:xp`}>
  {user.permissions.some(p => ['ess.self', 'mss.attendance.manage'].includes(p.toLowerCase())) &&
    <SupportCall request={essFetch} />}
  <WorkspaceShell user={user} view={view} manager={manager} employeeSelf={employeeSelf} onNavigate={setView} onLogout={onLogout} onChangePassword={onChangePassword}
    peopleHub={peopleHub} progress={progress} soundEnabled={soundEnabled} onTogglePeopleHub={togglePeopleHub} onToggleSound={toggleSound}
    taskRefresh={taskRefresh} onOpenTask={id => { setTaskId(id); setView('My Tasks') }}>
    {permittedViews => <>
      {peopleHub && employeeSelf && ['Leave', 'Travel', 'Expense'].includes(view) && <PeopleHubRequestsTabs view={view} permittedViews={permittedViews} onNavigate={setView} onRegularize={openAttendance} />}
      {peopleHub && view === 'Dashboard'
        ? <PeopleHubDashboard user={user} employeeSelf={employeeSelf} manager={manager} setView={setView} soundEnabled={soundEnabled} permittedViews={permittedViews} onProgress={setProgress} openAttendanceDate={date => openAttendance('MissPunch', date)} />
        : <Page view={view} manager={manager} employeeSelf={employeeSelf} user={user} setView={setView} peopleHub={peopleHub} permittedViews={permittedViews}
          taskId={taskId} onTaskOpened={() => setTaskId(null)} onTaskActioned={() => setTaskRefresh(value => value + 1)}
          attendanceIntent={attendanceIntent} onAttendanceIntentHandled={() => setAttendanceIntent(null)} messageIntent={messageIntent}
          onMessageIntentHandled={() => setMessageIntent(null)} onOpenDirectChat={openDirectChat} />}
    </>}
  </WorkspaceShell>
  </PeopleHubRewardsProvider>
  </PeopleHubLanguageProvider>
}

function Page({ view, manager, employeeSelf, user, setView, peopleHub, permittedViews, taskId, onTaskOpened, onTaskActioned, attendanceIntent, onAttendanceIntentHandled, messageIntent, onMessageIntentHandled, onOpenDirectChat }: WorkspaceProps & {
  peopleHub: boolean; permittedViews: ReadonlySet<View>; taskId: number | null; onTaskOpened: () => void; onTaskActioned: () => void;
  attendanceIntent: AttendanceIntent | null; onAttendanceIntentHandled: () => void
  messageIntent: EssMessageIntent | null; onMessageIntentHandled: () => void; onOpenDirectChat: (recipient: EssChatRecipient) => void
}) {
  const travelExpenseAdmin = canMaintainTravelExpense(user)
  const adminTravelExpenseView = travelExpenseAdmin && (view === 'Travel' || view === 'Expense')
  if (!employeeSelf && isEmployeeOnlyView(view) && !adminTravelExpenseView) return <PlaceholderPage view="Team" manager={manager} />
  if (view === 'Dashboard') return <DashboardPage user={user} manager={manager} employeeSelf={employeeSelf} setView={setView} />
  if (view === 'My Profile') return <ProfilePage user={user} />
  if ((view === 'My Tasks' || view === 'Approvals') && permittedViews.has(view) && permittedViews.has('My Tasks')) return <TasksPage user={user} openTaskId={taskId} onTaskOpened={onTaskOpened} onTaskActioned={onTaskActioned} />
  if (view === 'Leave') return <LeavePage user={user} />
  if (view === 'Attendance') return <AttendancePage user={user} setView={setView} peopleHub={peopleHub} requestIntent={attendanceIntent} onRequestIntentHandled={onAttendanceIntentHandled} />
  if (view === 'Travel') return <TravelPage user={user} setView={setView} />
  if (view === 'Expense') return <ExpensePage user={user} />
  if (view === 'Recruitment') return <RecruitmentPage user={user} />
  if (view === 'Pay') return <PayPage user={user} />
  if (view === 'Tax') return <TaxPage user={user} />
  if (view === 'Attendance Review' && user.permissions.some(permission => ['mss.attendance.manage', 'mss.attendance.client.manage'].includes(permission.toLowerCase()))) return <AttendanceReviewPage user={user} />
  if ((view === 'Messages' || view === 'Support') && permittedViews.has(view)) return <EssMessagesPage key={view} user={user} supportOnly={view === 'Support'} intent={view === 'Messages' ? messageIntent : null}
    onIntentHandled={onMessageIntentHandled} onOpenPeople={() => setView('People')} />
  if (view === 'People' && permittedViews.has('People')) return <PeopleHubPeople user={user} onChat={onOpenDirectChat} />
  if (view === 'Team' && permittedViews.has('Team')) return <PeopleHubTeam user={user} canReview={permittedViews.has('Attendance Review')} onReview={() => setView('Attendance Review')} />
  return <PlaceholderPage view={view} manager={manager} />
}

function isEmployeeOnlyView(view: View) {
  return ['My Profile', 'Leave', 'Travel', 'Expense', 'Recruitment', 'Attendance', 'Pay', 'Tax'].includes(view)
}
