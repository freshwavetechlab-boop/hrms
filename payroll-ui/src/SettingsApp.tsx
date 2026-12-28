import { clientChoice, clientSelectProps, ClientOptionLabel } from './components/ClientOption'
import ClientMetadataProvider from './components/ClientMetadataProvider'
import { Fragment, useEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { DownOutlined, LogoutOutlined, MenuFoldOutlined, MenuUnfoldOutlined, UserOutlined } from '@ant-design/icons'
import { AgenticModeButton, AgenticModeProvider } from './components/agentic/AgenticModeProvider'
import { PayrollAgenticProvider } from './components/agentic/PayrollAgenticProvider'
import { Button, Dropdown, Menu, Select, message } from 'antd'
import type { MenuProps } from 'antd'
import AppIcon from './components/AppIcon'
import type { IconName } from './components/AppIcon'
import AppPageHeader from './components/layout/AppPageHeader'
import ModuleArtwork from './components/layout/ModuleArtwork'
import SupportTicketsButton from './components/SupportTicketsButton'
import { canUseGlobalMailbox } from './utils/mailboxAccess'
import { WorkspaceIcon, WorkspaceTheme } from './theme/WorkspaceTheme'
import { useWorkspaceMode } from './theme/workspaceMode'
import { classicDashboardIcon, dashboardIcon, menuArtwork } from './theme/workspaceIcons'
import { ModuleCardContent, ModuleGridDialog, ModuleLauncherButton, TopbarClientScope, type ModulePicker } from './components/layout/WorkspaceControls'
import { AccountProfilePhoto } from './components/EmployeeProfilePhoto'
import AttachmentSettings from './components/AttachmentSettings'
import ClientConfigCheck from './components/ClientConfigCheck'
import EssSettings from './components/EssSettings'
import EngineMonitoring from './components/EngineMonitoring'
import FrevoPilot from './components/FrevoPilot'
import SecurityPanel from './components/SecurityPanel'
import DeleteOperations from './components/DeleteOperations'
import NotificationSettings from './components/NotificationSettings'
import AiIntegrationSettings from './components/AiIntegrationSettings'
import LiveKitSettings from './components/LiveKitSettings'
import AttendanceApiIntegrator from './components/AttendanceApiIntegrator'
import { recruitmentDashboardAccess } from './utils/recruitmentDashboardAccess'
import { billingSettingsPages, billingSettingsPath, navigationIsVisible, navigationVisibleRoutes } from './utils/navigationVisibility'
import { appSettingsMenus, integrationMenus as integrationTabs, leaveAttendanceMenus, org0, reportingMenus, securityMenus, settingsMenus, workflowMenus } from './data/payrollDefaults'
import DashboardPage, { type DashboardView } from './pages/DashboardPage'
import ExcelPayslipDashboard from './pages/ExcelPayslipDashboard'
import EmployeePage, { type EmployeePageView } from './pages/EmployeePage'
import EmployeeCommunicationPage from './pages/EmployeeCommunicationPage'
import LeaveAttendancePage from './pages/LeaveAttendancePage'
import type { LeaveAttendanceMenu } from './pages/LeaveAttendancePage'
import PayHistoryPage from './pages/PayHistoryPage'
import PayrollAttendancePage from './pages/PayrollAttendancePage'
import PayrollPage from './pages/PayrollPage'
import ReportingPage, { reportItems } from './pages/ReportingPage'
import { billingOnlySettings, canOpenReport, hasReportWorkspace } from './utils/workspaceAccess'
import { assignedClients, isSelectedClientUser, isUnrestrictedClientAdmin } from './utils/clientAccess'
import type { ReportDefinition, ReportingMenu } from './pages/ReportingPage'
import RecruitmentPage, { recruitmentViews, type RecruitmentPageView, type RecruitmentRequestNavigation } from './pages/RecruitmentPage'
import { permittedRecruitmentQSections, recruitmentQUrl, windowsRecruitmentSection, type RecruitmentQSection } from './utils/recruitmentQMode'
import RecruitmentOfferClientSelect from './components/RecruitmentOfferClientSelect'
import { apiRequest, getJsonResult } from './services/apiClient'
import { SupportCall } from './shared/SupportCall'
import AdminCallDirectory from './components/AdminCallDirectory'
import { PhoneOutlined } from '@ant-design/icons'
import MyProfilePage from './pages/MyProfilePage'
import TravelAdvancesPage from './pages/TravelAdvancesPage'
import WorkflowPage from './pages/WorkflowPage'
import type { WorkflowMenu } from './pages/WorkflowPage'
import EmployeeTaxProfileManager from './components/EmployeeTaxProfileManager'
import WorkflowTasks from './components/WorkflowTasks'
import ActionNotifications from './components/ActionNotifications'
import PayrollInactivityNotifications from './components/PayrollInactivityNotifications'
import MailAutomationProvider from './components/MailAutomationProvider'
import { useAuthSession } from './components/AuthGate'
import SettingsPage from './pages/SettingsPage'
import BillingInvoiceTemplates from './components/BillingInvoiceTemplates'
import { getOrganization } from './services/settingsService'
import { getClients } from './services/payrollService'
import type { Client, Org } from './types/payroll'
import './OrganizationSetup.css'
import './ModuleDrawer.css'
import './SecurityDrawerCompact.css'
import './RecruitmentExperience.css'
import './AppShell.css'
import './PageContentScroll.css'

type ModuleCode = 'Dashboard' | 'Settings' | 'Employees' | 'Payroll' | 'LeaveAttendance' | 'TalentAcquisition' | 'Security' | 'Reports' | 'Workflows'
type SettingsTab = (typeof settingsMenus)[number]
type SecurityTab = (typeof securityMenus)[number]
type AppSettingsTab = (typeof appSettingsMenus)[number]
type PayrollTab = 'Regular Run' | 'Off-cycle Run' | 'Adjustments' | 'Employee Tax Profile' | 'Travel Advances'
type EmployeeTab = 'Employee Master' | 'Employee Communication' | 'Org Structure'
type SettingsSection = 'General' | 'LeaveAttendance'
const allPayrollSetupMenus: SettingsTab[] = ['Tax Engine', 'Statutory Setup', 'Salary Components', 'Salary Templates', 'Payslip Templates']
const integrationMenus: SettingsTab[] = [...integrationTabs]
const compactSidebarQuery = '(max-width: 640px)'
const productLogo = '/assets/FrevoOneLogo.png'
const productMark = '/favicon.svg'
const dashboardViews: DashboardView[] = ['overview', 'workforce', 'payroll', 'attendance', 'approvals']
const fallbackDashboardAccess = [{ code: 'overview', name: 'Overview Dashboard', description: 'Combined HR, payroll, attendance and approval summary.', route: '/dashboard', sortOrder: 10 }]
const excelDashboardAccess = { code: 'excel-payslips', name: 'Excel Dashboard', description: 'Excel Payslips batches, salary totals and monthly trends.', route: '/dashboard/excel-payslips', sortOrder: 60 }
const talentDashboardAccess = { code: 'recruitment', name: 'Talent Acquisition Dashboard', description: 'Hiring demand, candidates, interviews and recruitment SLA.', route: '/recruitment/dashboard', sortOrder: 70 }
type RecruitmentNavigationLeaf = { view: RecruitmentPageView; label: string; icon: IconName; query?: string }
type RecruitmentNavigationItem = RecruitmentNavigationLeaf | { key: string; label: string; icon: IconName; children: RecruitmentNavigationItem[] }
const recruitmentNavigation: Array<{
  key: string
  label: string
  icon: IconName
  children: RecruitmentNavigationItem[]
}> = [
  {
    key: 'recruitment-workspaces',
    label: 'Talent Acquisition',
    icon: 'talent',
    children: [
      { view: 'Dashboard', label: 'Overview', icon: 'dashboard' },
      { view: 'Work Orders & SLA', label: 'Work Orders', icon: 'document' },
      { view: 'Hiring Pipeline', label: 'Pipeline', icon: 'pipeline' },
      { key: 'hiring-requests', label: 'Hiring Requests', icon: 'request', children: [
        { view: 'Requisitions', label: 'Requests', icon: 'request' },
        { view: 'Requisitions', label: 'Pending for approval', icon: 'request', query: 'status=pending' },
        { view: 'Open Positions', label: 'Open positions', icon: 'job' },
      ] },
      { view: 'Job Postings', label: 'Jobs', icon: 'job' },
      {
        key: 'candidates', label: 'Candidates', icon: 'candidate', children: [
          { view: 'Applications', label: 'Applications', icon: 'application' },
          { key: 'talent-pool', label: 'Talent Pool', icon: 'user', children: [
            { key: 'global-talent-pool', label: 'Global Talent Pool', icon: 'user', children: [
              { view: 'Talent Pool', label: 'Resume Bank', icon: 'document' },
              { view: 'Talent Pool', label: 'ATS Matches', icon: 'candidate', query: 'pool=matches' },
              { view: 'Talent Pool', label: 'Selected', icon: 'candidate', query: 'pool=selected' },
            ] },
            { view: 'Talent Pool', label: 'Client candidate profiles', icon: 'candidate', query: 'pool=client' },
          ] },
        ],
      },
      {
        key: 'interviews-offers', label: 'Interviews & Offers', icon: 'onboarding', children: [
          { view: 'Interview Queue', label: 'Schedule Interviews', icon: 'candidate' },
          { view: 'Interviews', label: 'Interview Tracker', icon: 'onboarding' },
          { key: 'mom-negotiation', label: 'MoM & Negotiation', icon: 'document', children: [
            { view: 'MoM & Negotiation', label: 'Negotiation & approvals', icon: 'document', query: 'section=negotiation' },
            { view: 'MoM & Negotiation', label: 'MoM & stage documents', icon: 'document' },
          ] },
          { view: 'Offers & Pre-Onboarding', label: 'Offers & Pre-boarding', icon: 'document' },
        ],
      },
    ],
  },
]
const recruitmentLeaves = (items: RecruitmentNavigationItem[]): RecruitmentNavigationLeaf[] => items.flatMap(item => 'view' in item ? [item] : recruitmentLeaves(item.children))
const recruitmentNavigationLeaves = recruitmentLeaves(recruitmentNavigation)
const recruitmentNavigationView = (view: RecruitmentPageView): RecruitmentPageView => {
  if (view === 'ATS Screening') return 'Applications'
  return view
}
const recruitmentNavigationLabel = (view: RecruitmentPageView, query = '') => {
  const canonicalView = recruitmentNavigationView(view)
  return recruitmentNavigationLeaves.find(item => item.view === canonicalView && (item.query || '') === query)?.label ?? view
}

const recruitmentDescriptions: Record<string, string> = {
  Overview: 'Hiring demand, approvals, open roles and joining targets in one concise view.',
  'Hiring Requests': 'Raise hiring demand and follow every request through approval to an open vacancy.',
  Jobs: 'Prepare governed role profiles and publish approved openings through the right channels.',
  Candidates: 'Manage reusable talent profiles, applications and explainable ATS screening.',
  Applications: 'Review applications received through published job links and position-linked manual resume uploads.',
  'Global Talent Pool': 'Maintain reusable candidate profiles, resumes, experience and consent details.',
  'Work Orders': 'Register each client hiring order once, then create role-wise Hiring Requests from it.',
  Pipeline: 'Follow client demand and candidates through each stage of the hiring journey.',
  'Interviews & Offers': 'Schedule interviews, send invites, capture panel feedback and manage offers.',
}

const surfaceDescriptions: Record<string, string> = {
  Organization: 'Maintain company identity, registered offices and statutory organization details.',
  Clients: 'Manage client entities, payroll scope and operational ownership.',
  'Work Locations': 'Maintain client locations used across employee, attendance and payroll processes.',
  'Dropdown Masters': 'Govern reusable master values used by forms and business processes.',
  Attachments: 'Configure secure document categories, storage behavior and verification requirements.',
  'Client Config Check': 'Run a client-wise readiness audit across payroll, attendance, billing, travel, recruitment and notifications.',
  'Tax Engine': 'Configure income-tax rules, slabs and calculation behavior for payroll.',
  'Statutory Setup': 'Maintain provident fund, insurance and statutory payroll configuration.',
  'Client Billing Configuration': 'Define payroll billing rules, rates and client charge behavior.',
  'Travel & Expense Policies': 'Configure eligibility, limits and approval rules for employee claims.',
  'Salary Components': 'Maintain earnings, deductions, benefits and calculation behavior.',
  'Salary Templates': 'Build reusable salary structures from approved payroll components.',
  'Payslip Templates': 'Configure the presentation and sections used in employee payslips.',
  Notifications: 'Manage delivery channels, templates, rules and message audit visibility.',
  'AI Integration': 'Configure encrypted, client-scoped AI providers and verify their connection health.',
  'Attendance API Integrator': 'Configure client attendance APIs, field mappings and sync schedules.',
  'Scheduled Jobs': 'Review recurring background jobs, schedules and recent execution status.',
  'Attendance Policies': 'Define attendance rules, shifts and payability behavior by client.',
  'Leave Types': 'Configure leave types and import employee opening balances.',
  Holiday: 'Maintain client calendars and location-specific holidays.',
  Attendance: 'Configure attendance processing and source behavior.',
  'Geo-Fencing': 'Manage attendance boundaries, punch machines and Android app devices.',
  'Import Balance': 'Validate and import employee opening leave balances.',
  'Employee Master': 'Maintain searchable employee records, statutory details and salary information.',
  'Employee Communication': 'Manage private employee conversations and targeted communication campaigns.',
  'Org Structure': 'Review reporting lines, organizational units and client hierarchy.',
  'Attendance Review': 'Review attendance readiness, exceptions and payability before payroll processing.',
  Users: 'Manage user identities, access scope and account status.',
  Roles: 'Define role-based capabilities and business access boundaries.',
  Audit: 'Review immutable security and administrative activity evidence.',
  'ESS Settings': 'Configure employee self-service access and supported capabilities.',
  'Storage Servers': 'Configure governed storage providers for HRMS documents.',
  'Engine Monitor': 'Review live workload, latency, failures and API process health across heavy services.',
  'Workflow Setup': 'Define approval activities, approvers and the actions that start them.',
  'API Catalog': 'Review supported request paths when connecting screen actions to workflows.',
  'Department Head Assignments': 'Map each department to the user responsible for its approvals.',
  'My Tasks': 'Review assigned approvals and complete the work currently waiting for you.',
  'Workflow History': 'Review workflow requests, current outcomes and their complete approval trail.',
  'Regular Run': 'Prepare, validate and process the regular payroll cycle.',
  'Off-cycle Run': 'Process controlled payroll outside the regular cycle.',
  Adjustments: 'Import and review controlled payroll adjustments before final processing.',
  'Employee Tax Profile': 'Review declarations and employee-level income-tax configuration.',
  'Travel Advances': 'Manage employee travel advances, settlement and payroll recovery.',
  'Pay History': 'Review completed and in-progress payroll runs with their payment trail.',
  'My Profile': 'Review your account details, employment documents and personal preferences.',
}

const modules: { code: ModuleCode | 'Reports'; label: string; icon: IconName; description: string; disabled?: boolean }[] = [
  { code: 'Dashboard', label: 'Dashboard', icon: 'dashboard', description: 'Client-wise payroll, attendance and approval overview.' },
  { code: 'Settings', label: 'Settings', icon: 'settings', description: 'Configure organization, clients and payroll setup.' },
  { code: 'Employees', label: 'Employees', icon: 'employees', description: 'Manage employee master, salary and statutory profile.' },
  { code: 'LeaveAttendance', label: 'Leave & Attendance', icon: 'calendar', description: 'Review attendance before payroll processing.' },
  { code: 'Payroll', label: 'Payroll', icon: 'payruns', description: 'Run payroll, compare variances and review history.' },
  { code: 'TalentAcquisition', label: 'Talent Acquisition', icon: 'job', description: 'Monitor requisitions and open positions.' },
  { code: 'Security', label: 'Security', icon: 'security', description: 'Control users, roles, permissions and audit evidence.' },
  { code: 'Workflows', label: 'Workflows', icon: 'workflow', description: 'Configure reusable approval workflows and tasks.' },
  { code: 'Reports', label: 'Reports', icon: 'reports', description: 'Client-scoped reporting and analytics.' }
]

const menuInitial = (label: string) => (label.match(/[A-Za-z0-9]+/g) ?? [])
  .filter(word => !['and', 'of', 'the'].includes(word.toLowerCase()))
  .slice(0, 2)
  .map(word => word[0].toUpperCase())
  .join('') || '*'
const navAttrs = (label: string) => ({ title: label, 'data-initial': menuInitial(label) })
const menuIcon = (label: string): IconName => {
  const value = label.toLowerCase()
  if (value.includes('task')) return 'tasks'
  if (value.includes('dashboard')) return 'dashboard'
  if (value.includes('adjust')) return 'adjustments'
  if (value.includes('run') || value.includes('pay run')) return 'run'
  if (value.includes('history')) return 'history'
  if (value.includes('tax') || value.includes('statutory') || value.includes('tds')) return 'tax'
  if (value.includes('employee')) return 'employees'
  if (value.includes('recruit') || value.includes('talent') || value.includes('position')) return 'employees'
  if (value.includes('org')) return 'org'
  if (value.includes('attendance')) return 'attendance'
  if (value.includes('leave') || value.includes('holiday')) return value.includes('holiday') ? 'holiday' : 'calendar'
  if (value.includes('client')) return 'building'
  if (value.includes('location')) return 'location'
  if (value.includes('dropdown')) return 'dropdown'
  if (value.includes('salary template') || value.includes('payslip template')) return 'template'
  if (value.includes('component')) return 'component'
  if (value.includes('workflow')) return 'workflow'
  if (value.includes('notification')) return 'notification'
  if (value.includes('integration') || value === 'ai') return 'api'
  if (value.includes('scheduled') || value.includes('job')) return 'job'
  if (value.includes('billing')) return 'billing'
  if (value.includes('advance')) return 'money'
  if (value.includes('payroll') || value.includes('pay')) return 'payruns'
  if (value.includes('report') || value.includes('mis') || value.includes('dashboard')) return 'reports'
  if (value.includes('security')) return 'security'
  if (value.includes('user')) return 'user'
  if (value.includes('role')) return 'role'
  if (value.includes('audit')) return 'shield'
  if (value.includes('setting')) return 'settings'
  return 'document'
}
const menuLabel = (label: string, icon: IconName | null = menuIcon(label)) => <span className="menu-label" data-initial={menuInitial(label)}><WorkspaceIcon icon={menuArtwork(label, icon ?? menuIcon(label))}>{icon && <AppIcon name={icon} />}</WorkspaceIcon><span>{label}</span></span>
const menuContent = (label: string, detail?: string, icon: IconName | null = menuIcon(label)) => <>{menuLabel(label, icon)}{detail && <small>{detail}</small>}</>
const payrollSetupIcons: Partial<Record<SettingsTab, IconName>> = {
  'Tax Engine': 'tax',
  'Statutory Setup': 'shield',
  'Salary Components': 'component',
  'Salary Templates': 'template',
  'Payslip Templates': 'payslip',
}
const leaveAttendanceIcons: Record<LeaveAttendanceMenu, IconName> = {
  'Attendance Policies': 'settings',
  'Leave Types': 'calendar',
  Holiday: 'holiday',
  'Geo-Fencing': 'location',
}
const appSettingsIcons: Record<AppSettingsTab, IconName> = {
  'ESS Settings': 'apps',
  'Storage Servers': 'server',
  'Engine Monitor': 'dashboard',
}
const generalSettingsIcons: Partial<Record<SettingsTab, IconName>> = {
  Organization: 'org',
  Clients: 'building',
  'Work Locations': 'location',
  'Dropdown Masters': 'dropdown',
  Attachments: 'paperclip',
  'Client Config Check': 'shield',
  'Client Billing Configuration': 'billing',
  'Travel & Expense Policies': 'money',
  Notifications: 'notification',
  'AI Integration': 'api',
  'Attendance API Integrator': 'api',
  LiveKit: 'server',
  'Scheduled Jobs': 'history',
}
const employeeMenuIcons: Record<EmployeeTab, IconName> = {
  'Employee Master': 'employees',
  'Employee Communication': 'notification',
  'Org Structure': 'org',
}
const securityMenuIcons: Record<SecurityTab, IconName> = { Users: 'user', Roles: 'role', Audit: 'shield', 'Delete Operations': 'trash' }
const workflowMenuIcons: Record<WorkflowMenu, IconName> = {
  'Workflow Setup': 'workflow',
  'API Catalog': 'api',
  'Department Head Assignments': 'org',
  'My Tasks': 'tasks',
  'Workflow History': 'history',
}

const slug = (value: string) => value.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
const fromSlug = <T extends string>(items: readonly T[], value: string | undefined, fallback: T) => items.find(item => slug(item) === value) ?? fallback
const menuClickIsNewTabIntent = (event: MouseEvent<HTMLAnchorElement>) => event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
const modulePaths: Record<ModuleCode, string> = {
  Dashboard: '/dashboard',
  Payroll: '/payroll/regular',
  LeaveAttendance: '/attendance',
  Employees: '/employees/master',
  TalentAcquisition: '/recruitment/dashboard',
  Security: '/security/users',
  Workflows: '/workflows/workflow-setup',
  Settings: '/settings/organization',
  Reports: '/reports/payroll-reports'
}

function readMenuPreference<T extends string>(key: string): T | null {
  try { return localStorage.getItem(key) as T | null } catch { return null }
}

function saveMenuPreference(key: string, value: string) {
  try { localStorage.setItem(key, value) } catch { /* Navigation still works when browser storage is unavailable or full. */ }
}

export default function SettingsApp() {
  const session = useAuthSession()
  const currentUser = session?.user
  const { windows, selectMode } = useWorkspaceMode(currentUser?.id)
  const grantedPermissions = new Set(currentUser?.permissions ?? [])
  const permissions = currentUser?.permissions ?? []
  const permissionsKey = permissions.join(',')
  const selectedClientAccess = isSelectedClientUser(currentUser)
  const canManageBilling = grantedPermissions.has('settings.manage') || ((!currentUser?.clientId || selectedClientAccess) && grantedPermissions.has('billing.manage'))
  const billingOnly = canManageBilling && billingOnlySettings(permissions)
  const assignedClientKey = assignedClients(currentUser).join(',')
  const excelAdminAccess = isUnrestrictedClientAdmin(currentUser)
  const hiddenNavigationIds = currentUser?.hiddenNavigationIds
  const navigationVisible = (id: string) => navigationIsVisible(hiddenNavigationIds, id)
  const authorizedReportItems = (menu: ReportingMenu) => reportItems(menu).filter(report => canOpenReport(permissions, menu, report.code, excelAdminAccess))
  const permittedReportItems = (menu: ReportingMenu) => authorizedReportItems(menu).filter(report => navigationVisible(`/reports/${slug(menu)}?report=${slug(report.name)}`))
  const hasAnyPermission = (...codes: string[]) => codes.some(code => grantedPermissions.has(code))
  const clientScopedAdmin = selectedClientAccess || Boolean(currentUser?.clientId && !grantedPermissions.has('security.manage'))
  const canManageApps = !selectedClientAccess && currentUser?.clientId == null && hasAnyPermission('settings.manage')
  const canManageSecurity = !selectedClientAccess && hasAnyPermission('security.manage', 'client.users.manage', 'client.roles.assign')
  const isSuperAdmin = Boolean(!selectedClientAccess && currentUser?.clientId == null && currentUser?.roles.some(role => role.toLowerCase() === 'super_admin'))
  const [hasAssignedInterviews, setHasAssignedInterviews] = useState(false)
  const canOpenRecruitment = isSuperAdmin || hasAnyPermission('settings.manage') || permissions.some(permission => permission.startsWith('recruitment.'))
  const interviewOnly = !isSuperAdmin && !hasAnyPermission('settings.manage', 'recruitment.manage', 'recruitment.interview.schedule')
    && !permissions.some(permission => permission.startsWith('recruitment.') && permission !== 'recruitment.interview.panel')
  useEffect(() => {
    if (canOpenRecruitment || !currentUser?.id) return
    const controller = new AbortController()
    let fetching = false
    const refresh = async () => {
      if (fetching) return
      fetching = true
      try {
        const result = await getJsonResult<unknown[]>('/api/recruitment/interviews', [], { loader: false, toast: false, signal: controller.signal })
        if (!controller.signal.aborted) setHasAssignedInterviews(result.ok && result.data.length > 0)
      } finally { fetching = false }
    }
    void refresh()
    window.addEventListener('hrms:actions-changed', refresh)
    window.addEventListener('focus', refresh)
    return () => { controller.abort(); window.removeEventListener('hrms:actions-changed', refresh); window.removeEventListener('focus', refresh) }
  }, [currentUser?.id, currentUser?.clientId, canOpenRecruitment])
  const canUseModule = (code: ModuleCode | 'Reports') => {
    if (code === 'Dashboard') return true
    if (code === 'Employees') return hasAnyPermission('employees.view', 'employees.manage')
    if (code === 'Payroll') return hasAnyPermission('payroll.run', 'payroll.approve', 'payroll.payments')
    if (code === 'LeaveAttendance') return hasAnyPermission('attendance.manage', 'leave.manage', 'mss.attendance.manage', 'mss.attendance.client.manage')
    if (code === 'TalentAcquisition') return canOpenRecruitment || hasAssignedInterviews
    if (code === 'Security') return canManageSecurity || canManageApps
    if (code === 'Workflows') return !selectedClientAccess && hasAnyPermission('workflow.manage', 'settings.manage', 'client.settings.manage')
    if (code === 'Settings') return canManageBilling || hasAnyPermission('settings.manage', 'client.settings.manage')
    if (code === 'Reports') return hasReportWorkspace(permissions)
    return false
  }
  const canAccessModule = (code: ModuleCode | 'Reports') => canUseModule(code) && navigationVisible(`module:${code}`) && navigationVisibleRoutes(hiddenNavigationIds, `module:${code}`).length > 0
  const sidebarRef = useRef<HTMLElement | null>(null)
  const canManageStatutory = Boolean(session?.user.permissions.includes('tax.statutory.manage'))
  const canViewEmployeeCommunication = Boolean(session?.user.permissions.includes('employee.communication.view'))
  const routeLocation = useLocation()
  const navigate = useNavigate()
  const isPayHistory = routeLocation.pathname === '/pay-runs/history'
  const isProfile = routeLocation.pathname === '/profile'
  const savedTab = readMenuPreference<SettingsTab>('payroll.tab')
  const savedSecurityTab = readMenuPreference<SecurityTab>('payroll.securityTab')
  const savedLeaveAttendanceTab = readMenuPreference<LeaveAttendanceMenu>('payroll.leaveAttendanceTab')
  const savedReportingTab = readMenuPreference<ReportingMenu>('payroll.reportingTab')
  const savedWorkflowTab = readMenuPreference<WorkflowMenu>('payroll.workflowTab')
  const payrollSetupMenus = allPayrollSetupMenus.filter(item => item !== 'Statutory Setup' || canManageStatutory)
  const visibleAppSettingsMenus = appSettingsMenus.filter(item => item !== 'Engine Monitor' || isSuperAdmin)
  const routeParts = routeLocation.pathname.split('/').filter(Boolean)
  const billingSettingsRoute = routeParts[0] === 'settings' && routeParts[1] === 'client-billing-configuration'
  const billingChild = billingSettingsPages.find(page => page.path === routeLocation.pathname.replace(/\/$/, '')) ?? billingSettingsPages[0]
  const initialReportingTab = routeParts[0] === 'reports' ? fromSlug(reportingMenus, routeParts.at(-1), 'Payroll Reports')
    : savedReportingTab && reportingMenus.includes(savedReportingTab) ? savedReportingTab : 'Payroll Reports'
  const dashboardView = routeParts[0] === 'dashboard' && dashboardViews.includes(routeParts[1] as DashboardView) ? routeParts[1] as DashboardView : 'overview'
  const isExcelDashboard = routeParts[0] === 'dashboard' && routeParts[1] === 'excel-payslips' && excelAdminAccess && hasAnyPermission('reports.view', 'reports.payroll.view')
  const [requestNavigation, setRequestNavigation] = useState<RecruitmentRequestNavigation | null>(null)
  const recruitmentView = routeParts[0] === 'recruitment' ? fromSlug(recruitmentViews, routeParts[1], 'Dashboard') : 'Dashboard'
  const recruitmentQuery = new URLSearchParams(routeLocation.search)
  const recruitmentNavQuery = recruitmentView === 'Talent Pool'
    ? ['matches', 'selected', 'client'].includes(recruitmentQuery.get('pool') || '') ? 'pool=' + recruitmentQuery.get('pool') : ''
    : recruitmentView === 'MoM & Negotiation' && recruitmentQuery.get('section') === 'negotiation' ? 'section=negotiation'
    : recruitmentView === 'Requisitions' && requestNavigation?.workflowEnabled !== false && recruitmentQuery.get('status') === 'pending' ? 'status=pending' : ''
  const recruitmentNavKey = (item: RecruitmentNavigationLeaf) => slug(item.view) + (item.query ? '?' + item.query : '')
  const recruitmentMenuItems = (items: RecruitmentNavigationItem[]): NonNullable<MenuProps['items']> => items.flatMap<NonNullable<MenuProps['items']>[number]>(item => {
    if ('view' in item) {
      if (!navigationVisible(`/recruitment/${slug(item.view)}${item.query ? '?' + item.query : ''}`) || item.query === 'status=pending' && requestNavigation?.workflowEnabled === false) return []
      return [{ key: recruitmentNavKey(item), label: menuLabel(item.label + (item.view === 'Open Positions' && requestNavigation ? ' (' + requestNavigation.openPositions + ')' : item.query === 'status=pending' && requestNavigation ? ' (' + requestNavigation.pendingApproval + ')' : ''), item.icon) }]
    }
    const children = recruitmentMenuItems(item.children)
    return navigationVisible(`group:recruitment:${item.key}`) && children.length ? [{ key: 'recruitment-' + item.key, label: menuLabel(item.label, item.icon), children }] : []
  })
  const securityAppSettingsTab: AppSettingsTab | null = routeParts[0] === 'security' && routeParts[1] === 'app-settings'
    ? fromSlug(appSettingsMenus, routeParts[2], 'ESS Settings')
    : null
  const securityAppsTab = routeParts[0] === 'security' && routeParts[1] === 'apps'
    ? fromSlug(integrationMenus, routeParts[2], 'Notifications') : null
  const routeModule = (() : ModuleCode => {
    if (routeParts[0] === 'pay-runs' || routeParts[0] === 'payroll') return 'Payroll'
    if (routeParts[0] === 'attendance') return 'LeaveAttendance'
    if (routeParts[0] === 'employees') return 'Employees'
    if (routeParts[0] === 'recruitment') return 'TalentAcquisition'
    if (routeParts[0] === 'security') return 'Security'
    if (routeParts[0] === 'reports') return 'Reports'
    if (routeParts[0] === 'workflows') return 'Workflows'
    if (routeParts[0] === 'settings') return 'Settings'
    return 'Dashboard'
  })()
  const moduleForDestination = (destination: string): ModuleCode => destination.startsWith('/recruitment/') ? 'TalentAcquisition'
    : destination.startsWith('/employees/') ? 'Employees' : destination.startsWith('/payroll/') || destination.startsWith('/pay-runs/') ? 'Payroll'
      : destination.startsWith('/settings/') ? 'Settings' : destination.startsWith('/security/') ? 'Security'
        : destination.startsWith('/reports/') ? 'Reports' : destination.startsWith('/workflows/') ? 'Workflows'
          : destination === '/attendance' ? 'LeaveAttendance' : 'Dashboard'
  const canUseDestination = (destination: string) => {
    if (!navigationVisible(destination)) return false
    if (destination === '/tasks') return true
    const code = moduleForDestination(destination)
    if (!canUseModule(code)) return false
    if (destination.startsWith('/reports/')) return reportingMenus.some(menu => permittedReportItems(menu).some(report => destination === `/reports/${slug(menu)}?report=${slug(report.name)}`))
    if (destination === '/security/delete-operations') return canManageSecurity && isSuperAdmin
    if (destination.startsWith('/security/apps/')) return canManageApps
    if (destination.startsWith('/security/app-settings/')) return canManageSecurity && !clientScopedAdmin && (!destination.endsWith('/engine-monitor') || isSuperAdmin)
    if (destination.startsWith('/security/')) return canManageSecurity && (!destination.endsWith('/audit') || grantedPermissions.has('audit.view'))
    if (destination === '/employees/communications') return canViewEmployeeCommunication
    if (destination === '/payroll/tax-profile') return hasAnyPermission('employees.view', 'employees.manage')
    if (destination.startsWith('/settings/')) {
      if (destination === billingSettingsPath || billingSettingsPages.some(page => page.path === destination)) return canManageBilling
      if (billingOnly) return false
      if (destination === '/settings/statutory-setup' && !canManageStatutory) return false
      if (integrationMenus.some(item => destination === `/settings/${slug(item)}`)) return false
      if (clientScopedAdmin) return destination.startsWith('/settings/leave-attendance/') || ['/settings/salary-templates', '/settings/payslip-templates', '/settings/work-locations'].includes(destination)
    }
    if (destination.startsWith('/workflows/') && !hasAnyPermission('workflow.manage')) return destination === '/workflows/api-catalog'
    if (destination.startsWith('/recruitment/') && interviewOnly) return destination === '/recruitment/interviews'
    if (destination === '/dashboard/excel-payslips') return excelAdminAccess && hasAnyPermission('reports.view', 'reports.payroll.view')
    return true
  }
  const quickRecruitmentSections = permittedRecruitmentQSections(currentUser).filter(section => navigationVisible(section.path) && canUseDestination(section.path))
  const windowsSection = windows && routeModule === 'TalentAcquisition'
    ? windowsRecruitmentSection(quickRecruitmentSections, routeLocation.pathname, recruitmentQuery) : undefined
  const talentNavigation = useRef<((section: RecruitmentQSection) => void) | null>(null)
  const firstVisibleDestination = (moduleCode?: ModuleCode) => (moduleCode ? [moduleCode] : modules.map(module => module.code))
    .filter(code => canAccessModule(code)).flatMap(code => navigationVisibleRoutes(hiddenNavigationIds, `module:${code}`)).find(canUseDestination)
  const visibleModules = modules.filter(module => canAccessModule(module.code) && navigationVisibleRoutes(hiddenNavigationIds, `module:${module.code}`).some(canUseDestination))
  const hiddenNavigationKey = hiddenNavigationIds?.join('|') || ''
  const routeIsTasks = routeParts[0] === 'tasks'
  const initialModule: ModuleCode = routeIsTasks ? 'Dashboard' : routeModule
  const [tab, setActiveTab] = useState<SettingsTab>(savedTab && settingsMenus.includes(savedTab) && (savedTab !== 'Statutory Setup' || canManageStatutory) ? savedTab : 'Organization')
  const [navOpen, setNavOpen] = useState(() => typeof window === 'undefined' || !window.matchMedia(compactSidebarQuery).matches)
  const [mobileShell, setMobileShell] = useState(() => typeof window !== 'undefined' && window.matchMedia(compactSidebarQuery).matches)
  const [modulePicker, setModulePicker] = useState<ModulePicker | null>(null)
  const appDrawerOpen = modulePicker === 'drawer'
  // Escape can arrive while the page is turning, before focus reaches the dialog.
  useEffect(() => {
    if (!modulePicker) return
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) setModulePicker(null)
    }
    document.addEventListener('keydown', close)
    return () => document.removeEventListener('keydown', close)
  }, [modulePicker])
  const [showMyTasks, setShowMyTasks] = useState(false)
  const [adminCallsOpen, setAdminCallsOpen] = useState(false)
  const [collapsedFlyout, setCollapsedFlyout] = useState<string | null>(null)
  const [payrollSetupOpen, setPayrollSetupOpen] = useState(() => allPayrollSetupMenus.includes(savedTab ?? 'Organization'))
  const [integrationsOpen, setIntegrationsOpen] = useState(() => securityAppsTab !== null)
  const [leaveAttendanceOpen, setLeaveAttendanceOpen] = useState(false)
  const [billingGroupOpen, setBillingGroupOpen] = useState(billingSettingsRoute)
  const [securityAppSettingsOpen, setSecurityAppSettingsOpen] = useState(() => securityAppSettingsTab !== null)
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('General')
  const [securityTab, setSecurityTab] = useState<SecurityTab>(savedSecurityTab && securityMenus.includes(savedSecurityTab) ? savedSecurityTab : 'Users')
  const [employeeTab, setEmployeeTab] = useState<EmployeeTab>('Employee Master')
  const [payrollTab, setPayrollTab] = useState<PayrollTab>(() => readMenuPreference<PayrollTab>('payroll.payrollTab') ?? 'Regular Run')
  const [leaveAttendanceTab, setLeaveAttendanceTab] = useState<LeaveAttendanceMenu>(savedLeaveAttendanceTab && leaveAttendanceMenus.includes(savedLeaveAttendanceTab) ? savedLeaveAttendanceTab : 'Attendance Policies')
  const [reportingTab, setReportingTab] = useState<ReportingMenu>(initialReportingTab)
  const [workflowTab, setWorkflowTab] = useState<WorkflowMenu>(savedWorkflowTab && workflowMenus.includes(savedWorkflowTab) ? savedWorkflowTab : 'Workflow Setup')
  const [reportingReport, setReportingReport] = useState<ReportDefinition>(() => {
    const reports = reportItems(initialReportingTab)
    const requested = routeParts[0] === 'reports' ? new URLSearchParams(routeLocation.search).get('report') : null
    return reports.find(report => slug(report.name) === requested) ?? reports[0]
  })
  const [reportDisclosure, setReportDisclosure] = useState<{ route: string; open: ReportingMenu | null }>()
  const reportRoute = `${reportingTab}/${reportingReport.name}`
  const openReportGroup = reportDisclosure?.route === reportRoute ? reportDisclosure.open : reportingTab
  const [mainModule, setMainModule] = useState<ModuleCode>(initialModule)
  const [shellOrg, setShellOrg] = useState<Org>(org0)
  const [scopedClient, setScopedClient] = useState<Client | null>(null)
  const [assignedClientOptions, setAssignedClientOptions] = useState<Client[]>([])
  const [assignedClientLoading, setAssignedClientLoading] = useState(false)
  useEffect(() => {
    let active = true
    if (!selectedClientAccess) { setAssignedClientOptions([]); setAssignedClientLoading(false); return }
    setAssignedClientLoading(true)
    const allowed = new Set(assignedClients(currentUser))
    void getClients(true, true).then(rows => { if (active) setAssignedClientOptions(rows.filter(row => allowed.has(row.id) && row.isActive)) }).finally(() => { if (active) setAssignedClientLoading(false) })
    return () => { active = false }
  }, [selectedClientAccess, assignedClientKey, currentUser?.id, currentUser?.clientId])
  const activeModule = visibleModules.find(module => module.code === mainModule) ?? modules.find(module => module.code === mainModule) ?? modules[0]
  const dashboardAccess = [...(currentUser?.dashboardAccess?.length ? currentUser.dashboardAccess : fallbackDashboardAccess)]
    .filter(item => item.code !== excelDashboardAccess.code || excelAdminAccess && hasAnyPermission('reports.view', 'reports.payroll.view'))
  if (excelAdminAccess && hasAnyPermission('reports.view', 'reports.payroll.view') && !dashboardAccess.some(item => item.code === excelDashboardAccess.code)) dashboardAccess.push(excelDashboardAccess)
  const talentAccess = recruitmentDashboardAccess(currentUser?.permissions || [])
  if ((talentAccess.positions || talentAccess.cases || talentAccess.requisitions || talentAccess.applications || talentAccess.interviews || talentAccess.offers) && !dashboardAccess.some(item => item.code === talentDashboardAccess.code)) dashboardAccess.push(talentDashboardAccess)
  for (let index = dashboardAccess.length - 1; index >= 0; index--) if (!navigationVisible(dashboardAccess[index].route)) dashboardAccess.splice(index, 1)
  if (!dashboardAccess.length && !hiddenNavigationKey) dashboardAccess.push(...fallbackDashboardAccess)
  dashboardAccess.sort((left, right) => left.sortOrder - right.sortOrder)
  const activeDashboard = dashboardAccess.find(item => item.code === (mainModule === 'TalentAcquisition' ? talentDashboardAccess.code : isExcelDashboard ? excelDashboardAccess.code : dashboardView)) ?? dashboardAccess[0] ?? { code: 'profile', name: 'My Profile', route: '/profile', description: '', sortOrder: 0 }
  const dashboardMenu: MenuProps = {
    items: dashboardAccess.map(item => ({ key: item.code, label: <div className="dashboard-switch-item">
      <WorkspaceIcon icon={dashboardIcon(item.code)}><AppIcon name={classicDashboardIcon(item.code)} /></WorkspaceIcon>
      <strong>{item.name}</strong><small>{item.description}</small>
    </div> })),
    selectedKeys: [activeDashboard.code],
    onClick: ({ key }) => {
      const item = dashboardAccess.find(option => option.code === key)
      if (!item) return
      setShowMyTasks(false)
      setMainModule(item.code === talentDashboardAccess.code ? 'TalentAcquisition' : 'Dashboard')
      navigate(item.route || '/dashboard')
    }
  }
  const pageTitle = isProfile ? 'My Profile' : showMyTasks ? 'My Tasks' : mainModule === 'Dashboard' ? activeDashboard.name : mainModule === 'Settings' ? billingSettingsRoute ? billingChild.label : settingsSection === 'LeaveAttendance' ? leaveAttendanceTab : tab : mainModule === 'LeaveAttendance' ? 'Attendance Review' : mainModule === 'Employees' ? employeeTab : mainModule === 'TalentAcquisition' ? windowsSection?.label ?? recruitmentNavigationLabel(recruitmentView, recruitmentNavQuery) : mainModule === 'Security' ? securityAppsTab === 'LiveKit' ? 'FrevMeet' : securityAppsTab ?? securityAppSettingsTab ?? securityTab : mainModule === 'Reports' ? reportingReport.name : mainModule === 'Workflows' ? workflowTab : isPayHistory ? 'Pay History' : mainModule === 'Payroll' ? payrollTab : 'Pay Run'
  const breadcrumbItems = isProfile
    ? [{ title: 'Account' }, { title: pageTitle }]
    : billingSettingsRoute
      ? [{ title: 'Settings' }, { title: 'Client Billing Configuration' }, { title: billingChild.label }]
    : mainModule === 'Reports'
      ? [{ title: activeModule.label }, { title: reportingTab }, { title: pageTitle }]
      : mainModule === 'Security' && securityAppsTab
      ? [{ title: activeModule.label }, { title: 'Integrations' }, { title: pageTitle }]
      : mainModule === 'Security' && securityAppSettingsTab
      ? [{ title: activeModule.label }, { title: 'App Settings' }, { title: pageTitle }]
      : mainModule === 'Settings' && integrationMenus.includes(tab)
      ? [{ title: activeModule.label }, { title: 'Integrations' }, { title: pageTitle }]
    : [{ title: activeModule.label }, { title: pageTitle }]
  const pageDescription = isProfile
    ? surfaceDescriptions['My Profile']
    : showMyTasks
      ? surfaceDescriptions['My Tasks']
      : mainModule === 'Dashboard'
        ? activeDashboard.description
        : mainModule === 'Reports'
          ? reportingReport.code ? `Refine client and period filters, review ${reportingReport.name.toLowerCase()} data and export the current view.` : 'This report is configured and will become available when its source module is enabled.'
          : mainModule === 'TalentAcquisition'
            ? recruitmentDescriptions[pageTitle] ?? activeModule.description
            : surfaceDescriptions[pageTitle] ?? activeModule.description
  const pageIconName: IconName = isProfile ? 'user' : showMyTasks ? 'tasks' : windowsSection?.icon ?? activeModule.icon
  const accountMenu: MenuProps = {
    items: [
      { key: 'account-info', disabled: true, label: <div className="account-menu-card"><strong>{currentUser?.displayName}</strong><small>{currentUser?.email}</small><span>{currentUser?.roles.join(', ')}</span></div> },
      { key: 'profile', icon: <UserOutlined />, label: 'My Profile & Documents' },
      { key: 'admin-call', icon: <span style={{ width: 22 }}><WorkspaceIcon icon="handset"><PhoneOutlined /></WorkspaceIcon></span>, label: 'Call an admin' },
      { type: 'divider' },
      { key: 'logout', danger: true, icon: <LogoutOutlined />, label: 'Logout' }
    ],
    onClick: ({ key }) => {
      if (key === 'profile') navigate('/profile')
      if (key === 'admin-call') setAdminCallsOpen(true)
      if (key === 'logout') void session?.logout()
    }
  }

  useEffect(() => {
    const query = window.matchMedia(compactSidebarQuery)
    const syncShell = () => {
      setMobileShell(query.matches)
      setNavOpen(!query.matches)
    }
    syncShell()
    query.addEventListener('change', syncShell)
    return () => query.removeEventListener('change', syncShell)
  }, [])

  useEffect(() => {
    document.documentElement.classList.add('portal-shell-mounted')
    document.body.classList.add('portal-shell-mounted')
    return () => {
      document.documentElement.classList.remove('portal-shell-mounted')
      document.body.classList.remove('portal-shell-mounted')
    }
  }, [])

  useEffect(() => {
    void getOrganization(org0).then(organization => setShellOrg({ ...org0, ...organization }))
    const syncOrganization = (event: Event) => {
      const detail = (event as CustomEvent<Org>).detail
      if (detail) setShellOrg({ ...org0, ...detail })
    }
    window.addEventListener('organization-updated', syncOrganization)
    return () => window.removeEventListener('organization-updated', syncOrganization)
  }, [])

  useEffect(() => {
    document.body.classList.toggle('client-scoped-session', clientScopedAdmin)
    return () => document.body.classList.remove('client-scoped-session')
  }, [clientScopedAdmin])

  useEffect(() => {
    if (!clientScopedAdmin || !currentUser?.clientId) {
      setScopedClient(null)
      return
    }
    const clientId = currentUser.clientId
    let active = true
    void getClients().then(rows => {
      if (!active) return
      setScopedClient(rows.find(row => row.id === clientId) ?? { id: clientId, name: `Client #${clientId}`, code: '', contactPerson: '', email: '', phone: '', address: '', logoDataUrl: '', payScheduleJson: '{}', isActive: true })
    })
    return () => { active = false }
  }, [clientScopedAdmin, currentUser?.clientId])

  useEffect(() => {
    const clearCollapsedSidebarFocus = (event: PointerEvent) => {
      if (navOpen) return
      const sidebar = sidebarRef.current
      if (!sidebar || sidebar.contains(event.target as Node)) return
      setCollapsedFlyout(null)
      const activeElement = document.activeElement
      if (activeElement instanceof HTMLElement && sidebar.contains(activeElement)) activeElement.blur()
    }

    document.addEventListener('pointerdown', clearCollapsedSidebarFocus, true)
    return () => document.removeEventListener('pointerdown', clearCollapsedSidebarFocus, true)
  }, [navOpen])

  useEffect(() => {
    const parts = routeLocation.pathname.split('/').filter(Boolean)
    const tabSlug = parts.at(-1)
    // Visibility shapes entry points only; legitimate feature/dependency links
    // continue using the existing permission checks below.
    if (hiddenNavigationKey && (!parts.length || parts[0] === 'dashboard' && parts.length === 1 && !navigationVisible('/dashboard'))) {
      const requestedModule = new URLSearchParams(routeLocation.search).get('workspace')
      const startModule = modules.find(module => module.code === requestedModule)?.code
      navigate((startModule ? firstVisibleDestination(startModule) : undefined) || firstVisibleDestination() || '/profile', { replace: true })
      return
    }
    if (parts[0] === 'dashboard' && parts[1] === 'excel-payslips' && !excelAdminAccess) { navigate('/dashboard', { replace: true }); return }

    if (parts[0] === 'tasks') {
      setShowMyTasks(true)
      setMainModule('Dashboard')
      return
    }

    setShowMyTasks(false)
    if (parts[0] === 'pay-runs') {
      setMainModule('Payroll')
      return
    }
    if (parts[0] === 'payroll') {
      const nextTab: PayrollTab = parts[1] === 'adjustments' ? 'Adjustments' : parts[1] === 'off-cycle' ? 'Off-cycle Run' : parts[1] === 'tax-profile' ? 'Employee Tax Profile' : parts[1] === 'travel-advances' ? 'Travel Advances' : 'Regular Run'
      setPayrollTab(nextTab)
      saveMenuPreference('payroll.payrollTab', nextTab)
      setMainModule('Payroll')
      return
    }
    if (parts[0] === 'attendance') {
      setMainModule('LeaveAttendance')
      return
    }
    if (parts[0] === 'employees') {
      if (parts[1] === 'communications' && !canViewEmployeeCommunication) {
        navigate('/employees/master', { replace: true })
        return
      }
      setEmployeeTab(parts[1] === 'org-structure' ? 'Org Structure' : parts[1] === 'communications' ? 'Employee Communication' : 'Employee Master')
      setMainModule('Employees')
      return
    }
    if (parts[0] === 'recruitment') {
      if (!canUseModule('TalentAcquisition')) {
        navigate('/dashboard', { replace: true })
        return
      }
      setMainModule('TalentAcquisition')
      return
    }
    if (parts[0] === 'security') {
      if (parts[1] === 'apps') {
        if (!canManageApps) { navigate('/dashboard', { replace: true }); return }
        if (!parts[2]) { navigate('/security/apps/notifications', { replace: true }); return }
        setIntegrationsOpen(true)
        setMainModule('Security')
        return
      }
      if (!canManageSecurity) { navigate(canManageApps ? '/security/apps/notifications' : '/dashboard', { replace: true }); return }
      if (parts[1] === 'app-settings') {
        if (clientScopedAdmin) {
          navigate('/security/users', { replace: true })
          return
        }
        if (parts[2] === 'engine-monitor' && !isSuperAdmin) {
          navigate('/security/app-settings/ess-settings', { replace: true })
          return
        }
        setSecurityAppSettingsOpen(true)
        setMainModule('Security')
        return
      }
      const nextTab = fromSlug(securityMenus, tabSlug, 'Users')
      if ((nextTab === 'Audit' && !grantedPermissions.has('audit.view')) || (nextTab === 'Delete Operations' && !isSuperAdmin)) {
        navigate('/security/users', { replace: true })
        return
      }
      setSecurityTab(nextTab)
      saveMenuPreference('payroll.securityTab', nextTab)
      setMainModule('Security')
      return
    }
    if (parts[0] === 'reports') {
      const requestedTab = fromSlug(reportingMenus, tabSlug, 'Payroll Reports')
      const reportSlug = new URLSearchParams(routeLocation.search).get('report') || ''
      const explicitReport = reportSlug ? authorizedReportItems(requestedTab).find(report => slug(report.name) === reportSlug || report.code === reportSlug) : undefined
      const nextTab = explicitReport || permittedReportItems(requestedTab).length ? requestedTab : reportingMenus.find(menu => permittedReportItems(menu).length)
      if (!nextTab) { navigate(hiddenNavigationKey ? firstVisibleDestination() || '/profile' : '/dashboard', { replace: true }); return }
      const reports = permittedReportItems(nextTab)
      const nextReport = explicitReport ?? reports[0]
      setReportingTab(nextTab)
      setReportingReport(nextReport)
      setMainModule('Reports')
      saveMenuPreference('payroll.reportingTab', nextTab)
      return
    }
    if (parts[0] === 'workflows') {
      if (!canUseModule('Workflows')) {
        navigate('/dashboard', { replace: true })
        return
      }
      const nextTab = hasAnyPermission('workflow.manage') ? fromSlug(workflowMenus, tabSlug, 'Workflow Setup') : 'API Catalog'
      setWorkflowTab(nextTab)
      saveMenuPreference('payroll.workflowTab', nextTab)
      setMainModule('Workflows')
      return
    }
    if (parts[0] === 'recruitment' && parts[1] === 'job-descriptions') {
      navigate(`/recruitment/requisitions${routeLocation.search}`, { replace: true })
      return
    }
    if (parts[0] === 'settings') {
      if (billingSettingsRoute && !canManageBilling) { navigate('/dashboard', { replace: true }); return }
      if (billingOnly && parts[1] !== 'client-billing-configuration') { navigate('/settings/client-billing-configuration', { replace: true }); return }
      if (integrationMenus.some(item => slug(item) === parts[1])) {
        navigate(canManageApps ? `/security/apps/${parts[1]}${routeLocation.search}` : '/dashboard', { replace: true })
        return
      }
      if (clientScopedAdmin) {
        const clientAllowed = parts[1] === 'salary-templates' || parts[1] === 'payslip-templates' || parts[1] === 'leave-attendance' || parts[1] === 'work-locations' || (parts[1] === 'client-billing-configuration' && canManageBilling)
        if (!clientAllowed) {
          navigate('/settings/salary-templates', { replace: true })
          return
        }
      }
      if (parts[1] === 'recruitment-administration') {
        const legacySection = parts[2] || ''
        const legacyParams = new URLSearchParams(routeLocation.search)
        if (!legacySection || legacySection === 'ats') {
          legacyParams.set('manage', '1')
          legacyParams.delete('tool')
          navigate(`/recruitment/applications?${legacyParams.toString()}`, { replace: true })
          return
        }
        if (legacySection === 'forms') {
          legacyParams.delete('manage')
          legacyParams.set('tool', 'forms')
          navigate(`/recruitment/job-postings?${legacyParams.toString()}`, { replace: true })
          return
        }
        if (legacySection === 'templates') {
          legacyParams.set('manage', '1')
          legacyParams.set('tool', legacySection)
          navigate(`/recruitment/hiring-pipeline?${legacyParams.toString()}`, { replace: true })
          return
        }
        if (legacySection === 'sla') {
          navigate(`/recruitment/work-orders-and-sla${routeLocation.search}`, { replace: true })
          return
        }
        if (legacySection === 'checklist') {
          navigate(`/recruitment/open-positions${routeLocation.search}`, { replace: true })
          return
        }
        if (legacySection === 'approvals') {
          navigate('/workflows/workflow-setup', { replace: true })
          return
        }
        if (legacySection === 'pipelines') {
          legacyParams.set('manage', '1')
          legacyParams.delete('tool')
          navigate(`/recruitment/hiring-pipeline?${legacyParams.toString()}`, { replace: true })
          return
        }
        if (['settings', 'consultants', 'vendors', 'assignment'].includes(legacySection)) {
          navigate(`/recruitment/requisitions${routeLocation.search}`, { replace: true })
          return
        }
      }
      if (parts[1] === 'ess-settings') {
        navigate('/security/app-settings/ess-settings', { replace: true })
        return
      }
      if (parts[1] === 'leave-attendance') {
        const legacy = parts[2] === 'attendance' ? { page: 'attendance-policies', section: 'attendance-rules' }
          : parts[2] === 'shift-master' ? { page: 'attendance-policies', section: 'shifts' }
          : parts[2] === 'import-balance' ? { page: 'leave-types', section: 'opening-balances' } : null
        if (legacy) {
          const query = new URLSearchParams(routeLocation.search)
          query.set('section', legacy.section)
          navigate(`/settings/leave-attendance/${legacy.page}?${query}`, { replace: true })
          return
        }
        const nextTab = fromSlug(leaveAttendanceMenus, parts[2], 'Attendance Policies')
        setSettingsSection('LeaveAttendance')
        setPayrollSetupOpen(false)
        setLeaveAttendanceOpen(true)
        setLeaveAttendanceTab(nextTab)
        saveMenuPreference('payroll.leaveAttendanceTab', nextTab)
      } else {
        const nextTab = billingSettingsRoute ? 'Client Billing Configuration' : fromSlug(settingsMenus, tabSlug, 'Organization')
        const allowedTab = nextTab === 'Statutory Setup' && !canManageStatutory ? 'Organization' : nextTab
        setSettingsSection('General')
        setActiveTab(allowedTab)
        setBillingGroupOpen(billingSettingsRoute)
        setLeaveAttendanceOpen(false)
        setPayrollSetupOpen(allPayrollSetupMenus.includes(allowedTab))
        setIntegrationsOpen(integrationMenus.includes(allowedTab))
        saveMenuPreference('payroll.tab', allowedTab)
      }
      setMainModule('Settings')
      return
    }
    setMainModule('Dashboard')
  }, [canManageStatutory, canViewEmployeeCommunication, clientScopedAdmin, isSuperAdmin, excelAdminAccess, permissionsKey, hiddenNavigationKey, navigate, routeLocation.pathname, routeLocation.search])

  useEffect(() => {
    if (!navOpen) return
    const frame = window.requestAnimationFrame(() => {
      const nav = sidebarRef.current?.querySelector<HTMLElement>('nav')
      const activeDestination = nav?.querySelector<HTMLElement>('a.active, .ant-menu-item-selected')
      if (!nav || !activeDestination) return
      const navRect = nav.getBoundingClientRect()
      const activeRect = activeDestination.getBoundingClientRect()
      if (activeRect.top < navRect.top + 8) nav.scrollTop -= navRect.top + 8 - activeRect.top
      if (activeRect.bottom > navRect.bottom - 8) nav.scrollTop += activeRect.bottom - navRect.bottom + 8
    })
    return () => window.cancelAnimationFrame(frame)
  }, [integrationsOpen, leaveAttendanceOpen, navOpen, payrollSetupOpen, reportingTab, routeLocation.pathname, routeLocation.search, securityAppSettingsOpen])

  const navigateFromMenu = (action: () => void) => {
    action()
    setCollapsedFlyout(null)
    if (mobileShell) setNavOpen(false)
  }

  const menuLink = (to: string, label: string, active: boolean, action: () => void, detail?: string, icon?: IconName | null) =>
    navigationVisible(to) ? <Link {...navAttrs(label)} className={active ? 'active' : ''} to={to} onClick={event => {
      if (menuClickIsNewTabIntent(event)) return
      navigateFromMenu(action)
    }}>{menuContent(label, detail, icon === undefined ? menuIcon(label) : icon)}</Link> : null

  const toggleNavGroup = (key: string, action: () => void) => {
    if (!navOpen) {
      action()
      setCollapsedFlyout(current => current === key ? null : key)
      return
    }
    action()
  }

  const setTab = (nextTab: SettingsTab) => { setShowMyTasks(false); setSettingsSection('General'); saveMenuPreference('payroll.tab', nextTab); setActiveTab(nextTab); navigate(`/settings/${slug(nextTab)}`) }
  const moduleDestination = (code: ModuleCode, grid = windows) => grid && code === 'TalentAcquisition' && quickRecruitmentSections.length
    ? recruitmentQUrl(quickRecruitmentSections[0].key, { embedded: true })
    : hiddenNavigationKey ? firstVisibleDestination(code) || '/profile'
    : code === 'Security' && !canManageSecurity ? '/security/apps/notifications' : modulePaths[code]
  const setModule = (nextModule: ModuleCode) => { setShowMyTasks(false); setMainModule(nextModule); navigate(moduleDestination(nextModule)) }
  const setPayrollModuleTab = (nextTab: PayrollTab) => { saveMenuPreference('payroll.payrollTab', nextTab); setPayrollTab(nextTab); setShowMyTasks(false); setMainModule('Payroll'); navigate(nextTab === 'Adjustments' ? '/payroll/adjustments' : nextTab === 'Off-cycle Run' ? '/payroll/off-cycle' : nextTab === 'Employee Tax Profile' ? '/payroll/tax-profile' : nextTab === 'Travel Advances' ? '/payroll/travel-advances' : '/payroll/regular') }
  const setEmployeeModuleTab = (nextTab: EmployeeTab) => { setEmployeeTab(nextTab); setShowMyTasks(false); setMainModule('Employees'); navigate(nextTab === 'Org Structure' ? '/employees/org-structure' : nextTab === 'Employee Communication' ? '/employees/communications' : '/employees/master') }
  const setRecruitmentModuleView = (nextView: RecruitmentPageView, query = '') => {
    setShowMyTasks(false)
    setMainModule('TalentAcquisition')
    const params = new URLSearchParams(query)
    const client = recruitmentQuery.get('clientId')
    if (client) params.set('clientId', client)
    navigate(`/recruitment/${slug(nextView)}${params.size ? '?' + params.toString() : ''}`)
  }
  const setPayHistory = () => { setShowMyTasks(false); setMainModule('Payroll'); navigate('/pay-runs/history') }
  const setSecurityModuleTab = (nextTab: SecurityTab) => { saveMenuPreference('payroll.securityTab', nextTab); setSecurityTab(nextTab); setShowMyTasks(false); setMainModule('Security'); navigate(`/security/${slug(nextTab)}`) }
  const setSecurityAppSettingsTab = (nextTab: AppSettingsTab) => { setSecurityAppSettingsOpen(true); setShowMyTasks(false); setMainModule('Security'); navigate(`/security/app-settings/${slug(nextTab)}`) }
  const setLeaveAttendanceSettingsTab = (nextTab: LeaveAttendanceMenu) => { setShowMyTasks(false); setSettingsSection('LeaveAttendance'); saveMenuPreference('payroll.leaveAttendanceTab', nextTab); setLeaveAttendanceTab(nextTab); setMainModule('Settings'); navigate(`/settings/leave-attendance/${slug(nextTab)}`) }
  const setWorkflowModuleTab = (nextTab: WorkflowMenu) => { saveMenuPreference('payroll.workflowTab', nextTab); setWorkflowTab(nextTab); setShowMyTasks(false); setMainModule('Workflows'); navigate(`/workflows/${slug(nextTab)}`) }
  const renderContextMenu = () => {
    if (mainModule === 'Dashboard') return <>
      {menuLink('/dashboard', 'Dashboard', !showMyTasks, () => setModule('Dashboard'), 'Overview')}
    </>
    if (mainModule === 'Settings') {
      const settingsGroup = (label: string, key: string, icon: IconName, open: boolean, active: boolean, toggle: () => void, children: React.ReactNode) => {
        const groupId = key === 'settings-billing' ? billingSettingsPath : key === 'settings-leave-attendance' ? 'group:settings:leave-attendance' : 'group:settings:payroll-setup'
        const paths = key === 'settings-billing' ? billingSettingsPages.map(page => page.path) : key === 'settings-leave-attendance' ? leaveAttendanceMenus.map(item => `/settings/leave-attendance/${slug(item)}`) : payrollSetupMenus.map(item => `/settings/${slug(item)}`)
        if (!navigationVisible(groupId) || !paths.some(navigationVisible)) return null
        const expanded = navOpen ? open : collapsedFlyout === key
        return <div className={`settings-nav-group flyout-align-end ${expanded ? 'expanded' : ''} ${collapsedFlyout === key ? 'flyout-open' : ''}`}>
          <button {...navAttrs(label)} type="button" className={active ? 'active' : ''} aria-expanded={expanded}
            onClick={() => toggleNavGroup(key, toggle)}>
            {menuLabel(label, icon)}<DownOutlined aria-hidden="true" className="nav-group-chevron" />
          </button>
          {expanded && <div className="settings-nav-submenu">{children}</div>}
        </div>
      }
      const billingGroup = canManageBilling && settingsGroup('Client Billing Configuration', 'settings-billing', 'billing', billingGroupOpen, billingSettingsRoute,
        () => setBillingGroupOpen(open => !navOpen || !open),
        billingSettingsPages.map(page => <Fragment key={page.path}>{menuLink(page.path, page.label,
          billingSettingsRoute && billingChild === page, () => navigate(page.path), undefined, page === billingSettingsPages[1] ? 'template' : 'billing')}</Fragment>))
      if (billingOnly) return billingGroup
      const attendanceGroup = settingsGroup('Leave & Attendance', 'settings-leave-attendance', 'calendar', leaveAttendanceOpen, settingsSection === 'LeaveAttendance',
        () => { setPayrollSetupOpen(false); setIntegrationsOpen(false); setLeaveAttendanceOpen(open => !navOpen || !open) },
        leaveAttendanceMenus.map(item => <Fragment key={item}>{menuLink(`/settings/leave-attendance/${slug(item)}`, item, settingsSection === 'LeaveAttendance' && leaveAttendanceTab === item, () => setLeaveAttendanceSettingsTab(item), undefined, leaveAttendanceIcons[item])}</Fragment>))
      if (clientScopedAdmin) return <>
        {billingGroup}
        {menuLink('/settings/client-config-check', 'Client Config Check', settingsSection === 'General' && tab === 'Client Config Check', () => setTab('Client Config Check'), 'Readiness', 'shield')}
        {menuLink('/settings/salary-templates', 'Salary Templates', settingsSection === 'General' && tab === 'Salary Templates', () => setTab('Salary Templates'), 'Client-wise', 'template')}
        {menuLink('/settings/payslip-templates', 'Payslip Templates', settingsSection === 'General' && tab === 'Payslip Templates', () => setTab('Payslip Templates'), 'Client-wise', 'payslip')}
        {menuLink('/settings/work-locations', 'Work Locations', settingsSection === 'General' && tab === 'Work Locations', () => setTab('Work Locations'), undefined, 'location')}
        {attendanceGroup}
      </>
      const generalSettings = settingsMenus.filter(item => !allPayrollSetupMenus.includes(item) && !integrationMenus.includes(item))
      const payrollSetupActive = payrollSetupMenus.includes(tab)
      return <>
        {generalSettings.map(item => <Fragment key={item}>{item === 'Client Billing Configuration' ? billingGroup : menuLink(`/settings/${slug(item)}`, item, settingsSection === 'General' && tab === item, () => setTab(item), undefined, generalSettingsIcons[item])}</Fragment>)}
        {settingsGroup('Payroll Setup', 'settings-payroll', 'payruns', payrollSetupOpen, settingsSection === 'General' && payrollSetupActive,
          () => { setLeaveAttendanceOpen(false); setIntegrationsOpen(false); setPayrollSetupOpen(open => !navOpen || !open) },
          payrollSetupMenus.map(item => <Fragment key={item}>{menuLink(`/settings/${slug(item)}`, item, settingsSection === 'General' && tab === item, () => setTab(item), item === 'Salary Templates' ? 'Client-wise' : undefined, payrollSetupIcons[item])}</Fragment>))}
        {attendanceGroup}
      </>
    }
    if (mainModule === 'Payroll') return <>
      {menuLink('/payroll/adjustments', 'Adjustments', !isPayHistory && payrollTab === 'Adjustments', () => setPayrollModuleTab('Adjustments'), 'Variable pay')}
      {navigationVisible('group:payroll:pay-run') && ['/payroll/regular', '/payroll/off-cycle'].some(navigationVisible) && <div className={`settings-nav-group expanded ${collapsedFlyout === 'payroll-run' ? 'flyout-open' : ''}`}><button {...navAttrs('Pay Run')} className={!isPayHistory && ['Regular Run', 'Off-cycle Run'].includes(payrollTab) ? 'active' : ''} type="button" onClick={() => toggleNavGroup('payroll-run', () => undefined)}>{menuLabel('Pay Run', null)}</button><div className="settings-nav-submenu">{menuLink('/payroll/regular', 'Regular Run', !isPayHistory && payrollTab === 'Regular Run', () => setPayrollModuleTab('Regular Run'), undefined, 'run')}{menuLink('/payroll/off-cycle', 'Off-cycle Run', !isPayHistory && payrollTab === 'Off-cycle Run', () => setPayrollModuleTab('Off-cycle Run'), undefined, 'offcycle')}</div></div>}
      {hasAnyPermission('employees.view', 'employees.manage') && menuLink('/payroll/tax-profile', 'Employee Tax Profile', !isPayHistory && payrollTab === 'Employee Tax Profile', () => setPayrollModuleTab('Employee Tax Profile'), 'TDS profile')}
      {menuLink('/payroll/travel-advances', 'Travel Advances', !isPayHistory && payrollTab === 'Travel Advances', () => setPayrollModuleTab('Travel Advances'), 'Pay & settle')}
      {menuLink('/pay-runs/history', 'Pay History', isPayHistory, setPayHistory)}
    </>
    if (mainModule === 'LeaveAttendance') return <>{menuLink('/attendance', 'Attendance Review', true, () => setModule('LeaveAttendance'), 'Pre-payroll')}</>
    if (mainModule === 'Employees') return <>{menuLink('/employees/master', 'Employee Master', employeeTab === 'Employee Master', () => setEmployeeModuleTab('Employee Master'), 'Core HR', employeeMenuIcons['Employee Master'])}{canViewEmployeeCommunication && menuLink('/employees/communications', 'Employee Communication', employeeTab === 'Employee Communication', () => setEmployeeModuleTab('Employee Communication'), 'Engage', employeeMenuIcons['Employee Communication'])}{menuLink('/employees/org-structure', 'Org Structure', employeeTab === 'Org Structure', () => setEmployeeModuleTab('Org Structure'), 'Hierarchy', employeeMenuIcons['Org Structure'])}</>
    if (mainModule === 'TalentAcquisition' && windows && quickRecruitmentSections.length) {
      return quickRecruitmentSections.map(section => <Link key={section.key} {...navAttrs(section.label)}
        to={recruitmentQUrl(section.key, { embedded: true, clientId: Number(recruitmentQuery.get('clientId')) })}
        className={windowsSection?.key === section.key ? 'active' : ''}
        aria-current={windowsSection?.key === section.key ? 'page' : undefined}
        onClick={event => {
          if (menuClickIsNewTabIntent(event)) return
          const go = talentNavigation.current
          if (go) event.preventDefault()
          navigateFromMenu(() => go?.(section.key))
        }}>{menuContent(section.label, undefined, section.icon)}</Link>)
    }
    if (mainModule === 'TalentAcquisition') return <>
      <Menu
        className="recruitment-nav-menu"
        mode="inline"
        inlineIndent={10}
        selectedKeys={[slug(recruitmentNavigationView(recruitmentView)) + (recruitmentNavQuery ? '?' + recruitmentNavQuery : '')]}
        defaultOpenKeys={[...recruitmentNavigation.map(group => `recruitment-${group.key}`), 'recruitment-hiring-requests', 'recruitment-candidates', 'recruitment-talent-pool', 'recruitment-global-talent-pool', 'recruitment-interviews-offers', 'recruitment-mom-negotiation']}
        items={interviewOnly ? navigationVisible('/recruitment/interviews') ? [{ key: slug('Interviews'), label: menuLabel('Interview Tracker', 'onboarding') }] : [] : recruitmentMenuItems(recruitmentNavigation)}
        onClick={({ key }) => {
          const next = recruitmentNavigationLeaves.find(item => recruitmentNavKey(item) === key)
          if (next) navigateFromMenu(() => setRecruitmentModuleView(next.view, next.query))
        }}
      />
    </>
    if (mainModule === 'Security') {
      const integrationsExpanded = navOpen ? integrationsOpen : collapsedFlyout === 'security-apps'
      const appSettingsExpanded = navOpen ? securityAppSettingsOpen : collapsedFlyout === 'security-app-settings'
      return <>
        {canManageSecurity && securityMenus.filter(item => (item !== 'Audit' || grantedPermissions.has('audit.view')) && (item !== 'Delete Operations' || isSuperAdmin)).map(item => <Fragment key={item}>{menuLink(`/security/${slug(item)}`, item, !securityAppsTab && !securityAppSettingsTab && securityTab === item, () => setSecurityModuleTab(item), undefined, securityMenuIcons[item])}</Fragment>)}
        {canManageApps && navigationVisible('group:security:integrations') && integrationMenus.some(item => navigationVisible(`/security/apps/${slug(item)}`)) && <div className={`settings-nav-group flyout-align-end ${integrationsExpanded ? 'expanded' : ''} ${collapsedFlyout === 'security-apps' ? 'flyout-open' : ''}`}>
          <button {...navAttrs('Integrations')} className={securityAppsTab ? 'active' : ''} type="button" aria-expanded={integrationsExpanded} onClick={() => toggleNavGroup('security-apps', () => setIntegrationsOpen(open => navOpen ? !open : true))}>{menuLabel('Integrations', 'api')}<DownOutlined aria-hidden="true" className="nav-group-chevron" /></button>
          {integrationsExpanded && <div className="settings-nav-submenu">{integrationMenus.map(item => <Fragment key={item}>{menuLink(`/security/apps/${slug(item)}`, item === 'LiveKit' ? 'FrevMeet' : item, securityAppsTab === item, () => { setShowMyTasks(false); navigate(`/security/apps/${slug(item)}`) }, undefined, generalSettingsIcons[item])}</Fragment>)}</div>}
        </div>}
        {canManageSecurity && !clientScopedAdmin && navigationVisible('group:security:app-settings') && visibleAppSettingsMenus.some(item => navigationVisible(`/security/app-settings/${slug(item)}`)) && <div className={`settings-nav-group flyout-align-end ${appSettingsExpanded ? 'expanded' : ''} ${collapsedFlyout === 'security-app-settings' ? 'flyout-open' : ''}`}>
          <button {...navAttrs('App Settings')} className={securityAppSettingsTab ? 'active' : ''} type="button" aria-expanded={appSettingsExpanded} onClick={() => toggleNavGroup('security-app-settings', () => setSecurityAppSettingsOpen(open => navOpen ? !open : true))}>{menuLabel('App Settings', 'settings')}<DownOutlined aria-hidden="true" className="nav-group-chevron" /></button>
          {appSettingsExpanded && <div className="settings-nav-submenu">{visibleAppSettingsMenus.map(item => <Fragment key={item}>{menuLink(`/security/app-settings/${slug(item)}`, item, securityAppSettingsTab === item, () => setSecurityAppSettingsTab(item), undefined, appSettingsIcons[item])}</Fragment>)}</div>}
        </div>}
      </>
    }
    if (mainModule === 'Reports') return <>{reportingMenus.map(item => {
      const reports = permittedReportItems(item)
      if (!reports.length) return null
      const key = `reports-${slug(item)}`
      const active = reportingTab === item
      const flyoutOpen = !navOpen && collapsedFlyout === key
      const expanded = navOpen ? openReportGroup === item : flyoutOpen
      return <div className={`report-nav-group ${['Leave Reports', 'Tax Reports'].includes(item) ? 'flyout-align-end' : ''} ${expanded ? 'expanded' : ''} ${flyoutOpen ? 'flyout-open' : ''}`} key={item}>
        <button {...navAttrs(item)} className={active ? 'active' : ''} type="button" aria-expanded={expanded}
          onClick={() => toggleNavGroup(key, () => { if (navOpen) setReportDisclosure({ route: reportRoute, open: expanded ? null : item }) })}>{menuLabel(item, null)}<DownOutlined aria-hidden="true" className="nav-group-chevron" /></button>
        {expanded && <div className="report-nav-submenu">{reports.map(report => <Fragment key={report.name}>{menuLink(`/reports/${slug(item)}?report=${slug(report.name)}`, report.name, active && reportingReport.name === report.name, () => { setReportDisclosure(undefined); setShowMyTasks(false) }, undefined, null)}</Fragment>)}</div>}
      </div>
    })}</>
    if (mainModule === 'Workflows') return workflowMenus.filter(item => item !== 'My Tasks' && (hasAnyPermission('workflow.manage') || item === 'API Catalog')).map(item => <Fragment key={item}>{menuLink(`/workflows/${slug(item)}`, item, workflowTab === item, () => setWorkflowModuleTab(item), undefined, workflowMenuIcons[item])}</Fragment>)
    return menuLink('/employees/master', 'Employee Master', true, () => setModule('Employees'), 'Core HR')
  }
  const renderPage = () => {
    if (isProfile && currentUser) return <MyProfilePage user={currentUser} />
    if (hiddenNavigationKey && (!routeParts.length || routeLocation.pathname === '/dashboard' && !navigationVisible('/dashboard'))) return <div className="card" role="status">Opening your workspace...</div>
    if (showMyTasks) return <WorkflowTasks />
    if (!canUseModule(mainModule)) return <DashboardPage view={dashboardView} />
    if (mainModule === 'Dashboard') return isExcelDashboard ? <ExcelPayslipDashboard /> : <DashboardPage view={dashboardView} />
    if (mainModule === 'Security' && securityAppsTab) {
      if (!canManageApps) return <DashboardPage view={dashboardView} />
      if (securityAppsTab === 'LiveKit') return <LiveKitSettings />
      if (securityAppsTab === 'AI Integration') return <AiIntegrationSettings />
      if (securityAppsTab === 'Attendance API Integrator') return <AttendanceApiIntegrator />
      return <NotificationSettings />
    }
    if (mainModule === 'Security' && !canManageSecurity) return <DashboardPage view={dashboardView} />
    if (mainModule === 'Security' && !securityAppSettingsTab && securityTab === 'Delete Operations')
      return isSuperAdmin ? <DeleteOperations /> : <SecurityPanel initialTab="Users" />
    const directoryTab = securityTab === 'Delete Operations' ? 'Users' : securityTab
    if (mainModule === 'Security') return clientScopedAdmin
      ? <SecurityPanel initialTab={directoryTab === 'Audit' ? 'Users' : directoryTab} />
      : securityAppSettingsTab === 'ESS Settings' ? <EssSettings /> : securityAppSettingsTab === 'Storage Servers' ? <AttachmentSettings mode="storage" /> : securityAppSettingsTab === 'Engine Monitor' && isSuperAdmin ? <EngineMonitoring /> : <SecurityPanel initialTab={directoryTab} />
    if (mainModule === 'LeaveAttendance') return <PayrollAttendancePage />
    if (mainModule === 'Payroll') return isPayHistory ? <PayHistoryPage /> : payrollTab === 'Employee Tax Profile' ? hasAnyPermission('employees.view', 'employees.manage') ? <EmployeeTaxProfileManager /> : <div className="card">Employee tax profile access is not assigned to this login.</div> : payrollTab === 'Travel Advances' ? <TravelAdvancesPage /> : <PayrollPage key={payrollTab} mode={payrollTab === 'Adjustments' ? 'adjustments' : 'payrun'} runType={payrollTab === 'Off-cycle Run' ? 'Off-cycle Run' : 'Regular Run'} />
    if (mainModule === 'Employees') return employeeTab === 'Employee Communication' ? <EmployeeCommunicationPage /> : <EmployeePage view={(employeeTab === 'Org Structure' ? 'org' : 'master') as EmployeePageView} />
    if (mainModule === 'TalentAcquisition') return <RecruitmentPage view={interviewOnly ? 'Interviews' : recruitmentView}
      onRequestNavigationChange={setRequestNavigation} quickSections={quickRecruitmentSections}
      windowsNavigation={windowsSection ? talentNavigation : undefined} canViewQuickTasks={canUseDestination('/tasks')} />
    if (mainModule === 'Reports') return <ReportingPage activeMenu={reportingTab} activeReport={reportingReport} />
    if (mainModule === 'Workflows') return <WorkflowPage activeMenu={hasAnyPermission('workflow.manage') ? workflowTab : 'API Catalog'} />
    if (billingOnly || (billingSettingsRoute && canManageBilling)) return billingChild === billingSettingsPages[1]
      ? <BillingInvoiceTemplates /> : <SettingsPage tab="Client Billing Configuration" onMessage={() => undefined} />
    return settingsSection === 'LeaveAttendance'
      ? <LeaveAttendancePage activeMenu={leaveAttendanceTab} onSelectMenu={setLeaveAttendanceSettingsTab} />
      : tab === 'Client Config Check'
        ? <ClientConfigCheck fixedClientId={clientScopedAdmin ? currentUser?.clientId ?? undefined : undefined} />
        : <SettingsPage tab={clientScopedAdmin && !['Client Config Check', 'Salary Templates', 'Payslip Templates', 'Work Locations'].includes(tab) ? 'Salary Templates' : tab} onMessage={() => undefined} />
  }

  const pageWorkspace = showMyTasks || isProfile ? undefined
    : mainModule === 'Security' && securityAppsTab === 'Attendance API Integrator' ? 'attendance-adapters'
    : mainModule === 'Security' && securityAppsTab === 'LiveKit' ? 'livekit'
    : mainModule === 'Security' && !securityAppsTab && !securityAppSettingsTab ? 'security'
    : mainModule === 'Workflows' && (workflowTab === 'Workflow Setup' || workflowTab === 'API Catalog' || workflowTab === 'Department Head Assignments') ? 'workflows'
    : billingSettingsRoute && billingChild === billingSettingsPages[1] ? 'billing-template'
    : mainModule === 'Settings' && settingsSection === 'LeaveAttendance' ? 'attendance-settings'
    : mainModule === 'Settings' && settingsSection === 'General' && tab === 'Statutory Setup' ? 'statutory-settings'
    : mainModule === 'Settings' && settingsSection === 'General' && tab === 'Work Locations' ? 'work-locations'
    : mainModule === 'Settings' && settingsSection === 'General' && tab === 'Clients' ? 'clients'
    : mainModule === 'Settings' && settingsSection === 'General' && tab === 'Salary Templates' ? 'salary-templates'
    : mainModule === 'Settings' && settingsSection === 'General' && tab === 'Payslip Templates' ? 'payslip-settings'
    : mainModule === 'Dashboard' ? 'dashboard'
    : mainModule === 'LeaveAttendance' ? 'attendance-review'
    : mainModule === 'Payroll' && isPayHistory ? 'pay-history'
    : mainModule === 'Payroll' && !isPayHistory && payrollTab === 'Regular Run' ? 'regular-payroll'
    : mainModule === 'Employees' && (employeeTab === 'Employee Master' || employeeTab === 'Org Structure') ? 'employees'
    : mainModule === 'Reports' && reportingReport.code === 'payslip-register' ? 'payslips'
    : mainModule === 'Reports' && reportingReport.code === 'excel-payslips' ? 'excel-payslips'
    : mainModule === 'Reports' && reportingReport.code === 'client-billing-final-report' ? 'client-billing-final'
    : mainModule === 'TalentAcquisition' ? 'recruitment' : undefined
  const clientScopeControl = selectedClientAccess
    ? mainModule === 'TalentAcquisition' && recruitmentView === 'Offers & Pre-Onboarding'
      ? <RecruitmentOfferClientSelect aria-label="Assigned client" allowClear={false} style={{ width: 280, maxWidth: '100%' }} value={session?.activeClientId || undefined} placeholder="Select assigned client" loading={assignedClientLoading} disabled={!assignedClientOptions.length} options={assignedClientOptions.map(clientChoice)} onChange={value => { if (value && !session?.selectClient(value)) void message.info('Wait for the current save or upload to finish before switching clients.') }} />
      : <Select aria-label="Assigned client" style={{ width: 280, maxWidth: '100%' }} value={session?.activeClientId || undefined} placeholder="Select assigned client" loading={assignedClientLoading} disabled={!assignedClientOptions.length} {...clientSelectProps(assignedClientOptions.map(clientChoice))} onChange={value => { if (!session?.selectClient(value)) void message.info('Wait for the current save or upload to finish before switching clients.') }} />
    : clientScopedAdmin && scopedClient ? <span className="scoped-client-chip" data-testid="scoped-client-chip"><ClientOptionLabel choice={clientChoice(scopedClient)} selected /></span> : undefined
  const moduleChoices = (mode: ModulePicker, query = '') => visibleModules.filter(module => module.label.toLowerCase().includes(query)).map((module, index) => {
    const active = mainModule === module.code
    const icon = <ModuleArtwork icon={module.icon} />
    const contents = mode === 'grid'
      ? <ModuleCardContent active={active} label={module.label} icon={icon} />
      : <>{icon}<strong>{module.label}</strong><small>{module.description}</small></>
    const props = {
      className: active ? 'active' : undefined,
      'data-module': module.code,
      title: mode === 'grid' ? module.description : undefined,
      style: mode === 'grid' ? { '--tile-index': index } as CSSProperties : undefined,
    }
    if (module.disabled) return <button {...props} type="button" disabled key={module.code}>{contents}</button>
    return <Link {...props} key={module.code} to={moduleDestination(module.code, mode === 'grid')} aria-current={active ? 'page' : undefined}
      onClick={event => {
        if (menuClickIsNewTabIntent(event)) return
        selectMode(mode === 'grid')
        setShowMyTasks(false)
        setMainModule(module.code)
        setModulePicker(null)
      }}>{contents}</Link>
  })
  const shellClassName = ['hrms-shell', windows ? 'windows-workspace' : '', navOpen ? '' : 'rail-collapsed', appDrawerOpen ? 'drawer-open' : '', mobileShell && navOpen ? 'mobile-nav-open' : ''].filter(Boolean).join(' ')

  const standalone = routeModule === 'TalentAcquisition' && recruitmentQuery.get('q') === '1'
    && quickRecruitmentSections.some(section => section.path === routeLocation.pathname)
  // A portal call belongs to the signed-in user, even while switching recruitment views.
  return <WorkspaceTheme windows={windows && !standalone}><SupportCall request={callRequest} key={currentUser?.id}>
    {standalone ? <ClientMetadataProvider><RecruitmentPage view={recruitmentView} returnToWindows={windows}
      quickSections={quickRecruitmentSections} canViewQuickTasks={canUseDestination('/tasks')} /></ClientMetadataProvider>
    : <AgenticModeProvider><PayrollAgenticProvider enabled={!showMyTasks && !isProfile && ['Settings', 'Employees', 'LeaveAttendance', 'Payroll'].includes(mainModule)}><ClientMetadataProvider><div className={shellClassName}>
    <MailAutomationProvider enabled={!selectedClientAccess && Boolean(currentUser?.permissions.includes('settings.manage'))} />
    {mobileShell && navOpen && <button className="hrms-sidebar-scrim" type="button" aria-label="Close sidebar" onClick={() => setNavOpen(false)} />}
    <aside className="hrms-sidebar" ref={sidebarRef} inert={appDrawerOpen}>
      <div className="hrms-sidebar-head">
        <a className="hrms-brand" aria-label="Frevo One HR"><img className="product-brand-logo" src={productLogo} alt="Frevo One HR" /><img className="product-brand-mark" src={productMark} alt="Frevo One HR" /></a>
        <Button className="hrms-sidebar-toggle" type="text" title={navOpen ? 'Collapse sidebar' : 'Expand sidebar'} aria-label={navOpen ? 'Collapse sidebar' : 'Expand sidebar'} aria-expanded={navOpen} icon={navOpen ? <MenuFoldOutlined /> : <MenuUnfoldOutlined />} onClick={() => setNavOpen(open => !open)} />
      </div>
      <div className="hrms-sidebar-context"><i><WorkspaceIcon icon={activeModule.icon}><AppIcon name={activeModule.icon} /></WorkspaceIcon></i><div><span>Module</span><strong>{activeModule.label}</strong></div></div>
      <nav aria-label={`${activeModule.label} navigation`}><div className="submenu context-menu">{renderContextMenu()}</div></nav>
    </aside>
    <main className="hrms-main" inert={appDrawerOpen}>
      <div className="hrms-topbar">
        <div className="hrms-topbar-left">
          <Button className="hrms-mobile-nav-trigger" type="text" aria-label="Open navigation" icon={<MenuUnfoldOutlined />} onClick={() => setNavOpen(true)} />
          {shellOrg.logoDataUrl && <img className="topbar-org-logo" src={shellOrg.logoDataUrl} alt={`${shellOrg.name || 'Organization'} logo`} title={shellOrg.name || 'Organization'} />}
        </div>
        <div className="hrms-topbar-tools">
          <div className="hrms-topbar-primary-actions" role="group" aria-label="Workspace controls">
          <AgenticModeButton />
          {dashboardAccess.length > 1 && <Dropdown menu={dashboardMenu} trigger={['click']} placement="bottomRight">
            <button className="dashboard-switcher" type="button" aria-label="Switch dashboard" title={activeDashboard.name}>
              <WorkspaceIcon icon={dashboardIcon(activeDashboard.code)}><AppIcon name={classicDashboardIcon(activeDashboard.code)} /></WorkspaceIcon>
              <span>{activeDashboard.name}</span>
              <DownOutlined />
            </button>
          </Dropdown>}
          <div className="hrms-work-links">
          {canUseDestination('/tasks') && <Link className="hrms-tasks-link" to="/tasks"
            aria-current={showMyTasks || (mainModule === 'Workflows' && workflowTab === 'My Tasks') ? 'page' : undefined}
            onClick={event => {
              if (menuClickIsNewTabIntent(event)) return
              navigateFromMenu(() => setShowMyTasks(true))
            }}>
            <WorkspaceIcon icon="tasks"><AppIcon name="tasks" /></WorkspaceIcon><span>My Tasks</span>
          </Link>}
          {currentUser && canUseDestination('/security/apps/notifications') && canUseGlobalMailbox(currentUser) && <SupportTicketsButton key={currentUser.id} userId={currentUser.id} />}
          </div>
          </div>
          <TopbarClientScope workspace={pageWorkspace} external={clientScopedAdmin && !(windowsSection && selectedClientAccess)}>{clientScopeControl}</TopbarClientScope>
          <div className="hrms-topbar-utilities" role="group" aria-label="Notifications and account">
          <ActionNotifications />
          <PayrollInactivityNotifications />
          <ModuleLauncherButton mode={modulePicker} onOpen={setModulePicker} />
          {currentUser && <AccountProfilePhoto user={currentUser} size={42} renderAvatar={(avatar, hasImage) =>
            <Dropdown menu={accountMenu} trigger={['click']} placement="bottomRight">
              <button className="account-trigger" type="button" aria-label="Open account menu" aria-haspopup="menu">
                {windows && !hasImage ? <ModuleArtwork icon="avatar" /> : avatar}
              </button>
            </Dropdown>} />}
          </div>
        </div>
        <AppPageHeader workspace={pageWorkspace} externalClientScope title={pageTitle} description={pageDescription}
          actions={isSuperAdmin && mainModule === 'Dashboard' && !showMyTasks && !isProfile ? <FrevoPilot /> : undefined}
          icon={<WorkspaceIcon icon={mainModule === 'Dashboard' && !showMyTasks && !isProfile ? dashboardIcon(activeDashboard.code) : menuArtwork(pageTitle, pageIconName)}><AppIcon name={pageIconName} /></WorkspaceIcon>} breadcrumbs={breadcrumbItems} />
      </div>
      <div className="hrms-content">
        <div className="hrms-page-body">{renderPage()}</div>
      </div>
      <div id="workspace-page-footer" className="hrms-page-footer" />
    </main>
    {adminCallsOpen && currentUser && <AdminCallDirectory onClose={() => setAdminCallsOpen(false)} />}
    <div className="drawer-scrim" aria-hidden onClick={() => setModulePicker(null)} />
    <aside id="hrms-module-drawer" className="module-drawer" aria-label="Choose module" aria-hidden={!appDrawerOpen} inert={!appDrawerOpen}>
      <header><div><span className="eyebrow purple">App Launcher</span><h3>Choose module</h3></div><button type="button" aria-label="Close app modules" onClick={() => setModulePicker(null)}><AppIcon name="close" /></button></header>
      {moduleChoices('drawer')}
    </aside>
    <ModuleGridDialog open={modulePicker === 'grid'} onClose={() => setModulePicker(null)}
      renderChoices={query => moduleChoices('grid', query)} />
  </div></ClientMetadataProvider></PayrollAgenticProvider></AgenticModeProvider>}
  </SupportCall></WorkspaceTheme>
}

function callRequest(path: string, init: RequestInit) {
  return apiRequest(path, { ...init, loader: false })
}
