import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent, ReactNode } from 'react'
import { ConfigProvider } from 'antd'
import type { ThemeConfig } from 'antd'
import type { OrganizationBrand, ProfileData, User, View } from '../types'
import { essApi, organizationBrand } from '../services/essApi'
import { canMaintainTravelExpense } from '../utils/access'
import { AccountProfileAvatar } from './AccountProfileAvatar'
import { PwaInstallControl } from './PwaInstallControl'
import { PeopleHubApprovalRail, PeopleHubHeader, PeopleHubNavigation, PeopleHubPower } from '../peoplehub/PeopleHubChrome'
import { PeopleHubMascot } from '../peoplehub/PeopleHubMascot'
import { peopleHubTheme } from '../peoplehub/peopleHubTheme'
import type { PeopleHubProgress } from '../peoplehub/PeopleHubChrome'
import { usePeopleHub } from '../peoplehub/PeopleHubLanguage'
import { ClassicPageActionsContext } from './ClassicPageActionsContext'
import './ClassicShell.css'

type Props = {
  user: User
  view: View
  manager: boolean
  employeeSelf: boolean
  onNavigate: (view: View) => void
  onLogout: () => void
  onChangePassword: () => void
  peopleHub: boolean
  progress: PeopleHubProgress | null
  soundEnabled: boolean
  onTogglePeopleHub: () => void
  onToggleSound: () => void
  taskRefresh: number
  onOpenTask: (id: number) => void
  children: (permittedViews: ReadonlySet<View>) => ReactNode
}

type IconName = 'home' | 'dashboard' | 'profile' | 'leave' | 'plus' | 'list' | 'travel' | 'expense' | 'recruitment' | 'work' | 'attendance' | 'pay' | 'tax' | 'tasks' | 'manager' | 'team' | 'approval' | 'chat' | 'collapse' | 'expand'
type NavItem = { icon: IconName; label: string; view: View; action?: string }
type NavGroup = { key: string; icon: IconName; label: string; items: NavItem[] }
type RailMenu = { key: string; top: number; trigger: HTMLButtonElement }
const mobileNavigationQuery = '(max-width: 760px)'
const compactSidebarPreference = (user: User) => `ess.sidebar.compact:${user.id}:${user.clientId ?? ''}`
const classicTheme: ThemeConfig = {
  token: {
    colorPrimary: '#0b6fad',
    colorLink: '#075b8f',
    colorBorder: '#dbe3ec',
    colorText: '#172136',
    colorTextSecondary: '#566176',
    borderRadius: 8,
    controlHeight: 36,
    fontFamily: 'DM Sans, Inter, system-ui, sans-serif',
  },
}

export function WorkspaceShell({ user, view, manager, employeeSelf, onNavigate, onLogout, onChangePassword, peopleHub, progress, soundEnabled, onTogglePeopleHub, onToggleSound, taskRefresh, onOpenTask, children }: Props) {
  const { language, t } = usePeopleHub()
  const [accountOpen, setAccountOpen] = useState(false)
  const accountMenuRef = useRef<HTMLDivElement>(null)
  const [actionHost, setActionHost] = useState<HTMLDivElement | null>(null)
  const [actionSelection, setActionSelection] = useState<{ view: View; action: string } | null>(null)
  const [menuSelection, setMenuSelection] = useState<{ view: View; key: string | null } | null>(null)
  const [pageTitle, setPageTitle] = useState<{ view: View; title: string; section?: string } | null>(null)
  const [navCollapsed, setNavCollapsed] = useState(() => {
    try { return sessionStorage.getItem(compactSidebarPreference(user)) === 'true' } catch { return false }
  })
  const [isMobile, setIsMobile] = useState(() => window.matchMedia(mobileNavigationQuery).matches)
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const mobileSidebar = useRef<HTMLElement>(null)
  const mobileWasOpen = useRef(false)
  const [railMenu, setRailMenu] = useState<RailMenu | null>(null)
  const mobileMenuButton = useRef<HTMLButtonElement>(null)
  const mobileCloseButton = useRef<HTMLButtonElement>(null)
  const desktopToggleButton = useRef<HTMLButtonElement>(null)
  const restoreToggleFocus = useRef(false)
  const railMenuRef = useRef<HTMLDivElement>(null)
  const routeAction = useRef<number | null>(null)
  const [recruitmentFeature, setRecruitmentFeature] = useState<boolean | null>(null)
  const [travelExpenseFeature, setTravelExpenseFeature] = useState<boolean | null>(null)
  const [organization, setOrganization] = useState<OrganizationBrand | null>(null)
  const [profile, setProfile] = useState<ProfileData | null>(null)
  const hasRecruitmentAccess = canAccessRecruitment(user)
  const canManageDirectReportAttendance = user.permissions.some(permission => permission.toLowerCase() === 'mss.attendance.manage')
  const canManageClientAttendance = user.permissions.some(permission => permission.toLowerCase() === 'mss.attendance.client.manage')
  const canManageAttendance = canManageDirectReportAttendance || canManageClientAttendance
  const hasTeamWorkspace = user.roles.some(role => ['mss_manager', 'hr_manager', 'payroll_approver', 'super_admin'].includes(role)) || canManageDirectReportAttendance
  const clientAttendanceOnly = canManageClientAttendance && !employeeSelf && !hasTeamWorkspace
  const travelExpenseAdmin = canMaintainTravelExpense(user)
  const travelExpenseEnabled = employeeSelf ? travelExpenseFeature : travelExpenseAdmin
  const recruitmentEnabled = employeeSelf && hasRecruitmentAccess ? recruitmentFeature : false
  const groups = useMemo<NavGroup[]>(
    () => [
      { key: 'home', icon: 'home' as IconName, label: 'Home', items: [{ icon: 'dashboard' as IconName, label: 'Dashboard', view: 'Dashboard' as View }, ...(employeeSelf ? [{ icon: 'profile' as IconName, label: 'My profile', view: 'My Profile' as View }] : [])] },
      ...(employeeSelf ? [{ key: 'time', icon: 'attendance' as IconName, label: 'Time & leave', items: [{ icon: 'attendance' as IconName, label: 'Attendance calendar', view: 'Attendance' as View }, { icon: 'plus' as IconName, label: 'Apply leave', view: 'Leave' as View, action: 'ess:leave:new' }, { icon: 'list' as IconName, label: 'Leave history', view: 'Leave' as View, action: 'ess:leave:list' }] }] : []),
      ...(employeeSelf ? [{ key: 'payroll', icon: 'pay' as IconName, label: 'Pay & tax', items: [{ icon: 'pay' as IconName, label: 'Payslips', view: 'Pay' as View }, { icon: 'tax' as IconName, label: 'Tax declarations', view: 'Tax' as View }] }] : []),
      ...(employeeSelf && travelExpenseEnabled === true ? [{ key: 'travel', icon: 'travel' as IconName, label: 'Travel & expense', items: [{ icon: 'plus' as IconName, label: 'Create travel request', view: 'Travel' as View, action: 'ess:travel:new' }, { icon: 'list' as IconName, label: 'Travel requests', view: 'Travel' as View, action: 'ess:travel:list' }, { icon: 'expense' as IconName, label: 'Other expense claim', view: 'Expense' as View, action: 'ess:expense:new' }, { icon: 'list' as IconName, label: 'Expense claims', view: 'Expense' as View, action: 'ess:expense:list' }] }] : []),
      ...(!employeeSelf && travelExpenseAdmin ? [{ key: 'travel-admin', icon: 'travel' as IconName, label: 'Travel & expense admin', items: [{ icon: 'list' as IconName, label: 'Travel records', view: 'Travel' as View }, { icon: 'expense' as IconName, label: 'Expense records', view: 'Expense' as View }] }] : []),
      ...(employeeSelf && recruitmentEnabled === true ? [{ key: 'recruitment', icon: 'recruitment' as IconName, label: 'Recruitment', items: [{ icon: 'plus' as IconName, label: 'Create requisition', view: 'Recruitment' as View, action: 'ess:recruitment:new' }, { icon: 'list' as IconName, label: 'My requisitions', view: 'Recruitment' as View, action: 'ess:recruitment:list' }] }] : []),
      ...((employeeSelf || hasTeamWorkspace) ? [{ key: 'tasks', icon: 'tasks' as IconName, label: 'Approvals', items: [{ icon: 'tasks' as IconName, label: 'My approval tasks', view: 'My Tasks' as View }] }] : []),
      ...(!clientAttendanceOnly ? [{ key: 'communications', icon: 'chat' as IconName, label: 'Communications', items: [
        { icon: 'team' as IconName, label: 'People', view: 'People' as View },
        { icon: 'chat' as IconName, label: 'Messages', view: 'Messages' as View },
        { icon: 'tasks' as IconName, label: 'FrevDesk Support', view: 'Support' as View },
      ] }] : []),
      ...(hasTeamWorkspace ? [{ key: 'manager', icon: 'manager' as IconName, label: 'Manager workspace', items: [{ icon: 'team' as IconName, label: 'Team overview', view: 'Team' as View }, ...(canManageAttendance ? [{ icon: 'attendance' as IconName, label: 'Attendance review', view: 'Attendance Review' as View }] : []), { icon: 'approval' as IconName, label: 'Team approvals', view: 'Approvals' as View }] }] : []),
      ...(clientAttendanceOnly ? [{ key: 'client-attendance', icon: 'attendance' as IconName, label: 'Client attendance', items: [{ icon: 'attendance' as IconName, label: 'Attendance review', view: 'Attendance Review' as View }] }] : []),
    ],
    [canManageAttendance, clientAttendanceOnly, employeeSelf, hasTeamWorkspace, recruitmentEnabled, travelExpenseAdmin, travelExpenseEnabled],
  )
  const permittedViews = useMemo(() => new Set<View>(groups.flatMap(group => group.items.map(item => item.view))), [groups])

  useEffect(() => {
    if (!employeeSelf) return
    let active = true
    void essApi.features().then(features => { if (active) setTravelExpenseFeature(features.travelExpenseEnabled) })
      .catch(() => { if (active) setTravelExpenseFeature(false) })
    return () => { active = false }
  }, [employeeSelf, user.email])
  useEffect(() => {
    let active = true
    const request = employeeSelf ? essApi.profile() : Promise.resolve(null)
    void request.then(nextProfile => {
      if (active) setProfile(nextProfile)
    }).catch(() => {
      if (active) setProfile(null)
    })
    return () => { active = false }
  }, [employeeSelf, user.email])
  useEffect(() => {
    if (!employeeSelf || !hasRecruitmentAccess) return
    let active = true
    void essApi.recruitmentOptions().then(options => { if (active) setRecruitmentFeature(options.moduleEnabled) })
      .catch(() => { if (active) setRecruitmentFeature(false) })
    return () => { active = false }
  }, [employeeSelf, hasRecruitmentAccess, user.email])
  useEffect(() => { void organizationBrand().then(setOrganization).catch(() => undefined) }, [])
  useEffect(() => { if (recruitmentEnabled === false && view === 'Recruitment') onNavigate('Dashboard') }, [onNavigate, recruitmentEnabled, view])
  useEffect(() => { if (travelExpenseEnabled === false && (view === 'Travel' || view === 'Expense')) onNavigate('Dashboard') }, [onNavigate, travelExpenseEnabled, view])
  useEffect(() => { if (!employeeSelf && isEmployeeOnlyView(view) && !(travelExpenseAdmin && (view === 'Travel' || view === 'Expense'))) onNavigate('Dashboard') }, [employeeSelf, onNavigate, travelExpenseAdmin, view])
  useEffect(() => { if (clientAttendanceOnly && view !== 'Dashboard' && view !== 'Attendance Review') onNavigate('Dashboard') }, [clientAttendanceOnly, onNavigate, view])

  useLayoutEffect(() => {
    const updateTitle = (event: Event) => {
      const detail = (event as CustomEvent<{ title?: string; section?: string }>).detail
      setPageTitle(detail?.title ? { view, title: detail.title, section: detail.section } : null)
      const actionItem = groups.find(group => group.items.some(item => item.view === view))
        ?.items.find(item => item.view === view && item.action && item.label === detail?.title)
      if (actionItem?.action) setActionSelection({ view, action: actionItem.action })
    }
    window.addEventListener('ess:page-title', updateTitle as EventListener)
    return () => window.removeEventListener('ess:page-title', updateTitle as EventListener)
  }, [groups, view])

  useEffect(() => {
    const query = window.matchMedia(mobileNavigationQuery)
    const sync = (event: MediaQueryListEvent) => {
      setIsMobile(event.matches)
      setMobileMenuOpen(false)
      setRailMenu(null)
    }
    query.addEventListener('change', sync)
    return () => query.removeEventListener('change', sync)
  }, [])

  useLayoutEffect(() => {
    if (mobileMenuOpen) {
      mobileWasOpen.current = true
      mobileCloseButton.current?.focus()
    } else if (mobileWasOpen.current) {
      mobileWasOpen.current = false
      mobileMenuButton.current?.focus()
    }
  }, [mobileMenuOpen])

  useLayoutEffect(() => {
    if (!restoreToggleFocus.current) return
    restoreToggleFocus.current = false
    desktopToggleButton.current?.focus()
  }, [navCollapsed])

  useEffect(() => {
    if (peopleHub || !mobileMenuOpen) return
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setMobileMenuOpen(false)
      }
      if (event.key !== 'Tab') return
      const controls = mobileSidebar.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
      if (!controls?.length) return
      const first = controls[0]
      const last = controls[controls.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', dismiss)
    return () => document.removeEventListener('keydown', dismiss)
  }, [peopleHub, mobileMenuOpen])

  useEffect(() => {
    if (peopleHub || !railMenu) return
    railMenuRef.current?.querySelector<HTMLButtonElement>('button')?.focus()
    const closeForPointer = (event: PointerEvent) => {
      const target = event.target as Node
      if (!railMenuRef.current?.contains(target) && !railMenu.trigger.contains(target)) setRailMenu(null)
    }
    const closeForEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setRailMenu(null)
      railMenu.trigger.focus()
    }
    const closeForResize = () => setRailMenu(null)
    document.addEventListener('pointerdown', closeForPointer)
    document.addEventListener('keydown', closeForEscape)
    window.addEventListener('resize', closeForResize)
    return () => {
      document.removeEventListener('pointerdown', closeForPointer)
      document.removeEventListener('keydown', closeForEscape)
      window.removeEventListener('resize', closeForResize)
    }
  }, [railMenu, peopleHub])

  useEffect(() => () => { if (routeAction.current !== null) window.clearTimeout(routeAction.current) }, [])

  useEffect(() => {
    if (!accountOpen) return
    const closeOnOutsidePress = (event: PointerEvent) => {
      if (!accountMenuRef.current?.contains(event.target as Node)) setAccountOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAccountOpen(false)
    }
    document.addEventListener('pointerdown', closeOnOutsidePress)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePress)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [accountOpen])

  const navigate = (item: NavItem) => {
    if (routeAction.current !== null) window.clearTimeout(routeAction.current)
    setActionSelection(item.action ? { view: item.view, action: item.action } : null)
    onNavigate(item.view)
    setMobileMenuOpen(false)
    setRailMenu(null)
    const action = item.action
    if (action) routeAction.current = window.setTimeout(() => {
      routeAction.current = null
      window.dispatchEvent(new CustomEvent(action))
    }, 0)
  }
  const activeAction = actionSelection?.view === view ? actionSelection.action : null
  const isActiveItem = (item: NavItem) => {
    if (view !== item.view) return false
    if (activeAction) return item.action === activeAction
    if (view === 'Leave') return item.action === 'ess:leave:list'
    if (view === 'Travel') return item.action === 'ess:travel:list'
    if (view === 'Expense') return item.action === 'ess:expense:list'
    if (view === 'Recruitment') return item.action === 'ess:recruitment:list'
    return !item.action
  }
  const activeGroup = groups.find(group => group.items.some(item => item.view === view))
  const openGroup = menuSelection?.view === view ? menuSelection.key : activeGroup?.key
  const flyoutGroup = groups.find(group => group.key === railMenu?.key)
  const currentTitle = pageTitle?.view === view ? pageTitle : null
  const activeItem = activeGroup?.items.find(item => isActiveItem(item)) ?? activeGroup?.items.find(item => item.view === view)
  const title = currentTitle?.title || activeItem?.label || view
  const workspaceLabel = clientAttendanceOnly ? 'Client attendance' : manager && !employeeSelf ? 'Manager workspace' : 'Employee workspace'
  const section = currentTitle?.section || activeGroup?.label
  const compact = navCollapsed && !isMobile

  const toggleCollapse = () => {
    const next = !navCollapsed
    setRailMenu(null)
    restoreToggleFocus.current = true
    setNavCollapsed(next)
    try { sessionStorage.setItem(compactSidebarPreference(user), String(next)) } catch { /* The in-memory preference still applies. */ }
  }
  const closeMobile = () => {
    setMobileMenuOpen(false)
  }
  const toggleGroup = (group: NavGroup, event: MouseEvent<HTMLButtonElement>) => {
    if (group.items.length === 1) {
      navigate(group.items[0])
    } else if (compact) {
      const trigger = event.currentTarget
      const top = trigger.getBoundingClientRect().top
      setRailMenu(current => current?.key === group.key ? null : { key: group.key, top, trigger })
    } else {
      setMenuSelection({ view, key: openGroup === group.key ? null : group.key })
    }
  }
  const submenu = (group: NavGroup) => group.items.map(item => <button type="button" className="ess-frevo-nav-item" key={item.label}
    aria-current={isActiveItem(item) ? 'page' : undefined} onClick={() => navigate(item)}><MenuIcon name={item.icon} />{item.label}</button>)

  const power = <PeopleHubPower active={peopleHub} onClick={() => {
    setMobileMenuOpen(false)
    setRailMenu(null)
    onTogglePeopleHub()
  }} />
  const accountLabel = t('Account menu', 'खाता मेनू')
  const account = <div className={`account-menu ${accountOpen ? 'open' : ''}`} ref={accountMenuRef}>
    <AccountProfileAvatar personName={user.displayName} profileHasPhoto={profile?.hasPhoto} size={peopleHub ? 44 : 34}
      renderAvatar={avatar => <button className="ess-account-avatar-button" type="button" title={accountLabel}
        aria-label={t(`Open account menu for ${user.displayName}`, `${user.displayName} का खाता मेनू खोलें`)} onClick={() => setAccountOpen(open => !open)}
        aria-haspopup="menu" aria-expanded={accountOpen}>{avatar}</button>} />
    {!peopleHub && <div className="ess-account-identity">
      <b>{user.displayName}</b><small title={profile?.attendanceOffice || undefined}>{profile?.attendanceOffice || (clientAttendanceOnly ? 'Client attendance access' : manager ? 'Manager access' : 'Employee access')}</small>
    </div>}
    {accountOpen && <div className="account-dropdown" role="menu">{profile?.attendanceOffice && <div className="account-office"><span>{t('Attendance office', 'उपस्थिति कार्यालय')}</span><b>{profile.attendanceOffice}</b></div>}{employeeSelf && <button role="menuitem" type="button" onClick={() => { setActionSelection(null); onNavigate('My Profile'); setAccountOpen(false) }}>{t('My profile', 'मेरी प्रोफ़ाइल')}</button>}<button role="menuitem" type="button" onClick={() => { setAccountOpen(false); onChangePassword() }}>{t('Change password', 'पासवर्ड बदलें')}</button><button role="menuitem" type="button" onClick={onLogout}>{t('Logout', 'लॉग आउट')}</button></div>}
  </div>

  return <ConfigProvider theme={peopleHub ? peopleHubTheme : classicTheme}>
  <div className={peopleHub ? 'ess-peoplehub' : `ess-shell ess-frevo-shell${compact ? ' ess-frevo-compact' : ''}`} lang={peopleHub ? language : undefined}>
    {peopleHub ? <PeopleHubNavigation permittedViews={permittedViews} view={view} onNavigate={onNavigate} soundEnabled={soundEnabled} onToggleSound={onToggleSound} /> : <>
      {mobileMenuOpen && <div className="ess-frevo-overlay" aria-hidden="true" onClick={closeMobile} />}
      <aside ref={mobileSidebar} id="ess-frevo-sidebar" className={`ess-frevo-sidebar${mobileMenuOpen ? ' is-mobile-open' : ''}`} role={isMobile ? 'dialog' : undefined}
        aria-label={isMobile ? 'Navigation' : undefined} aria-modal={mobileMenuOpen ? true : undefined} inert={isMobile && !mobileMenuOpen}>
        <div className="ess-frevo-brandbar">
          <button type="button" className="ess-frevo-brand" aria-label="Frevo One HR home" title="Dashboard" onClick={() => navigate({ icon: 'home', label: 'Dashboard', view: 'Dashboard' })}>
            <img className="ess-frevo-logo" src="/assets/FrevoOneLogo.png" alt="" />
            <img className="ess-frevo-mark" src="/favicon.svg" alt="" />
          </button>
          {isMobile ? <button ref={mobileCloseButton} type="button" className="ess-frevo-menu-control" aria-label="Close navigation" onClick={closeMobile}>×</button>
            : !compact && <button ref={desktopToggleButton} type="button" className="ess-frevo-menu-control" aria-label="Collapse sidebar" title="Collapse sidebar" onClick={toggleCollapse}><MenuIcon name="collapse" /></button>}
        </div>
        <nav className="ess-frevo-nav" aria-label="Workspaces" onScroll={() => { if (railMenu) setRailMenu(null) }}>
          {groups.map(group => {
            const parent = group.items.length > 1
            const active = group.key === activeGroup?.key
            const expanded = parent && (compact ? railMenu?.key === group.key : openGroup === group.key)
            return <div className="ess-frevo-nav-group" key={group.key}>
              <button className={`ess-frevo-nav-trigger${active ? ' is-active' : ''}`} type="button" aria-label={group.label} title={compact ? group.label : undefined}
                aria-expanded={parent ? expanded : undefined} aria-controls={parent && expanded ? `ess-frevo-submenu-${group.key}` : undefined}
                aria-current={!parent && active ? 'page' : undefined} onClick={event => toggleGroup(group, event)}>
                <MenuIcon name={group.icon} /><span>{group.label}</span>{parent && <NavChevron expanded={expanded} />}
              </button>
              {!compact && expanded && <div className="ess-frevo-submenu" id={`ess-frevo-submenu-${group.key}`}>{submenu(group)}</div>}
            </div>
          })}
        </nav>
        {compact && <button ref={desktopToggleButton} type="button" className="ess-frevo-menu-control ess-frevo-expand" aria-label="Expand sidebar" title="Expand sidebar" onClick={toggleCollapse}><MenuIcon name="expand" /></button>}
      </aside>
      {compact && flyoutGroup && railMenu && <div className="ess-frevo-flyout" ref={railMenuRef} id={`ess-frevo-submenu-${flyoutGroup.key}`}
        style={{ top: `max(8px, min(${Math.round(railMenu.top)}px, calc(100dvh - ${Math.min(240, 60 + flyoutGroup.items.length * 40)}px)))` }}>
        <strong>{flyoutGroup.label}</strong>{submenu(flyoutGroup)}
      </div>}
    </>}
    {peopleHub && permittedViews.has('My Tasks') && <PeopleHubApprovalRail userId={user.id} clientId={user.clientId} refresh={taskRefresh} onOpenTask={onOpenTask} />}
    <main className={peopleHub ? 'peoplehub-main' : 'ess-main'} inert={!peopleHub && isMobile && mobileMenuOpen}>
      {peopleHub ? <PeopleHubHeader name={user.displayName} view={view} account={account} progress={progress} power={power} /> : <header className="ess-topbar">
        <div className="ess-titlebar">
          {isMobile && <button ref={mobileMenuButton} type="button" className="ess-frevo-menu-control" aria-label="Open navigation" aria-expanded={mobileMenuOpen}
            aria-controls="ess-frevo-sidebar" onClick={() => setMobileMenuOpen(true)}><MenuIcon name="expand" /></button>}
          <div className="ess-frevo-heading"><span className="eyebrow">{workspaceLabel}{section && section !== workspaceLabel && <> <span aria-hidden="true">/</span> {section}</>}</span><h2 title={title}>{title}</h2></div>
        </div>
        <div className="ess-topbar-actions">
          {organization?.name && <span className="ess-frevo-organization" title={organization.name}>
            {organization.logoDataUrl && <img src={organization.logoDataUrl} alt="" />}<span>{organization.name}</span>
          </span>}
          {power}<PwaInstallControl />{account}
        </div>
        <div id="ess-classic-page-actions" className="ess-classic-page-actions" ref={setActionHost} />
      </header>}
      <div className={peopleHub ? 'peoplehub-content' : 'ess-classic-content'}>
        <ClassicPageActionsContext.Provider value={peopleHub ? null : actionHost}>{children(permittedViews)}</ClassicPageActionsContext.Provider>
      </div>
    </main>
    {peopleHub && permittedViews.has('Support') && <PeopleHubMascot onClick={() => onNavigate('Support')} />}
  </div>
  </ConfigProvider>
}

function NavChevron({ expanded }: { expanded: boolean }) {
  return <svg className="ess-frevo-chevron" data-expanded={expanded} width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m5.5 3.75 4.25 4.25-4.25 4.25" /></svg>
}

function isEmployeeOnlyView(view: View) {
  return ['My Profile', 'Leave', 'Travel', 'Expense', 'Recruitment', 'Attendance', 'Pay', 'Tax'].includes(view)
}

function canAccessRecruitment(user: User) {
  return user.permissions.some(permission => ['recruitment.rfr.view', 'recruitment.rfr.create', 'recruitment.manage'].includes(permission.toLowerCase()))
}

function MenuIcon({ name }: { name: IconName }) {
  const common = { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true }
  if (name === 'collapse') return <svg viewBox="64 64 896 896" width="1em" height="1em" fill="currentColor" aria-hidden="true"><path d="M408 442h480c4.4 0 8-3.6 8-8v-56c0-4.4-3.6-8-8-8H408c-4.4 0-8 3.6-8 8v56c0 4.4 3.6 8 8 8zm-8 204c0 4.4 3.6 8 8 8h480c4.4 0 8-3.6 8-8v-56c0-4.4-3.6-8-8-8H408c-4.4 0-8 3.6-8 8v56zm504-486H120c-4.4 0-8 3.6-8 8v56c0 4.4 3.6 8 8 8h784c4.4 0 8-3.6 8-8v-56c0-4.4-3.6-8-8-8zm0 632H120c-4.4 0-8 3.6-8 8v56c0 4.4 3.6 8 8 8h784c4.4 0 8-3.6 8-8v-56c0-4.4-3.6-8-8-8zM142.4 642.1L298.7 519c4.9-3.8 4.9-11.2 0-15.1L142.4 380.9c-6.4-5-15.7-.5-15.7 7.6v245.9c0 8.2 9.3 12.7 15.7 7.7z" /></svg>
  if (name === 'expand') return <svg viewBox="64 64 896 896" width="1em" height="1em" fill="currentColor" aria-hidden="true"><path d="M408 442h480c4.4 0 8-3.6 8-8v-56c0-4.4-3.6-8-8-8H408c-4.4 0-8 3.6-8 8v56c0 4.4 3.6 8 8 8zm-8 204c0 4.4 3.6 8 8 8h480c4.4 0 8-3.6 8-8v-56c0-4.4-3.6-8-8-8H408c-4.4 0-8 3.6-8 8v56zm504-486H120c-4.4 0-8 3.6-8 8v56c0 4.4 3.6 8 8 8h784c4.4 0 8-3.6 8-8v-56c0-4.4-3.6-8-8-8zm0 632H120c-4.4 0-8 3.6-8 8v56c0 4.4 3.6 8 8 8h784c4.4 0 8-3.6 8-8v-56c0-4.4-3.6-8-8-8zM325.6 381.9L169.3 505c-4.9 3.8-4.9 11.2 0 15.1l156.3 123c6.4 5 15.7.5 15.7-7.6V389.6c0-8.2-9.3-12.7-15.7-7.7z" /></svg>
  if (name === 'home') return <svg {...common}><path d="M3 11l9-8 9 8" /><path d="M5 10v10h14V10" /><path d="M10 20v-6h4v6" /></svg>
  if (name === 'dashboard') return <svg {...common}><rect x="3" y="3" width="7" height="8" rx="1" /><rect x="14" y="3" width="7" height="5" rx="1" /><rect x="14" y="12" width="7" height="9" rx="1" /><rect x="3" y="15" width="7" height="6" rx="1" /></svg>
  if (name === 'profile') return <svg {...common}><circle cx="12" cy="8" r="4" /><path d="M4 21c1.7-4 14.3-4 16 0" /></svg>
  if (name === 'leave') return <svg {...common}><path d="M8 3v4" /><path d="M16 3v4" /><rect x="4" y="5" width="16" height="16" rx="2" /><path d="M4 10h16" /><path d="M9 15l2 2 4-5" /></svg>
  if (name === 'plus') return <svg {...common}><path d="M12 5v14" /><path d="M5 12h14" /></svg>
  if (name === 'list') return <svg {...common}><path d="M8 6h13" /><path d="M8 12h13" /><path d="M8 18h13" /><path d="M3 6h.01" /><path d="M3 12h.01" /><path d="M3 18h.01" /></svg>
  if (name === 'travel') return <svg {...common}><path d="M10 21l2-6" /><path d="M14 21l-2-6" /><path d="M3 9l18-5-5 18-4-7-7-4z" /></svg>
  if (name === 'expense') return <svg {...common}><path d="M7 3h10l3 3v15H7z" /><path d="M17 3v4h4" /><path d="M10 12h7" /><path d="M10 16h5" /><path d="M4 7v14" /></svg>
  if (name === 'recruitment') return <svg {...common}><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M8 2v4" /><path d="M16 2v4" /><path d="M8 11h8" /><path d="M8 15h5" /></svg>
  if (name === 'work') return <svg {...common}><rect x="3" y="7" width="18" height="13" rx="2" /><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2" /><path d="M3 13h18" /></svg>
  if (name === 'attendance') return <svg {...common}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
  if (name === 'pay') return <svg {...common}><rect x="3" y="6" width="18" height="12" rx="2" /><path d="M7 10h4" /><path d="M7 14h2" /><circle cx="16" cy="12" r="2" /></svg>
  if (name === 'tax') return <svg {...common}><path d="M7 7h10" /><path d="M7 12h10" /><path d="M7 17h6" /><rect x="4" y="3" width="16" height="18" rx="2" /></svg>
  if (name === 'tasks') return <svg {...common}><path d="M9 6h11" /><path d="M9 12h11" /><path d="M9 18h11" /><path d="M4 6l1 1 2-2" /><path d="M4 12l1 1 2-2" /><path d="M4 18l1 1 2-2" /></svg>
  if (name === 'manager') return <svg {...common}><circle cx="9" cy="8" r="3" /><path d="M3 21c.8-3.2 11.2-3.2 12 0" /><path d="M17 8h4" /><path d="M19 6v4" /></svg>
  if (name === 'team') return <svg {...common}><circle cx="8" cy="8" r="3" /><circle cx="17" cy="9" r="2.5" /><path d="M2 21c.8-3.5 11.2-3.5 12 0" /><path d="M14 20c.7-2.3 6.3-2.3 7 0" /></svg>
  if (name === 'chat') return <svg {...common}><path d="M20 4H4a2 2 0 0 0-2 2v12l4-3h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2Z" /><path d="M7 9h10M7 12h6" /></svg>
  return <svg {...common}><path d="M9 12l2 2 4-5" /><path d="M21 12a9 9 0 1 1-3-6.7" /></svg>
}
