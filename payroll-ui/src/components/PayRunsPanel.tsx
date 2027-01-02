import { clientChoice } from './ClientOption'
import { usePayrollAgenticPage, usePayrollNativeTool, usePayrollNativeState } from './agentic/PayrollAgenticBridge'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AuditOutlined, CalendarOutlined, CheckCircleOutlined, DownOutlined, EnvironmentOutlined, PlusOutlined, ExclamationCircleOutlined, FileTextOutlined, MoreOutlined, RocketOutlined, TeamOutlined, WalletOutlined, WarningOutlined, ReloadOutlined } from '@ant-design/icons'
import { Alert, Button, Checkbox, Drawer, Dropdown, Modal, Popover, Select } from 'antd'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { getDefaultPayrollAttendancePolicyResult, getMonthlyAttendanceResult, type DefaultPayrollAttendancePolicy } from '../services/leaveAttendanceService'
import { cancelPayrollAdjustment, createPayRun, createSelectedPayRunDraft, deletePayRun, getPayRun, getPayRunDiagnostics, getPayRunRegister, getPayrollBonusOptions, getPayrollEmployeeMonthlyGross, retryPayRun, runPayRunAction, saveBulkPayrollAdjustments, savePayrollAdjustment, type PayrollBonusOption } from '../services/payrollService'
import { getDropdownsResult } from '../services/settingsService'
import { getPayrollWorkspaceResult } from '../services/payrollWorkspaceService'
import { onEmployeeMasterSaved } from '../services/employeeMasterChanges'
import type { AttendanceGroup, AuthUser, Client, Component, Drop, Employee, EmployeeMonthlyAttendance, PayRun, PayRunDiagnostics, PayrollAdjustment, PayRunSalaryLine, RunEmployee, Setup, WorkLocation } from '../types/payroll'
import { savedPayrollDays } from '../utils/savedPayrollAttendance'
import { setup0 } from '../data/payrollDefaults'
import { canCreateSelectedPayRunDraft, matchesSelectedPayRunDraftResponse, selectedPayRunDraftRequest, selectedDraftApplicableAdjustments, selectedDraftAdjustmentReviewKey, selectedDraftSourceReviewKey, withSelectedDraftSourceReview, type SelectedDraftSourceReviewChoice } from '../utils/selectedPayRunDraft'
import { presentDayText, presentDayTotal } from '../utils/payrollAttendanceDisplay'
import { matchesAttendanceReturnDraft, matchesPayRunEmployees, matchesPayRunReviewScope, payRunEmployeeIds } from '../utils/payRunReviewScope'
import { adjustmentReasonKey, adjustmentReasonOptions, clientAdjustmentReasonLabels, resolveAdjustmentComponentId, resolveAdjustmentReasonCode } from '../utils/payrollAdjustmentIdentity'
import { money } from '../utils/salary'
import { monthlyAttendanceHasIssue } from '../utils/reviewedExtraPaidUnits'
import { defaultPayrollPolicyKey, payrollAttendanceReviewUrl, readAttendancePayrollReturn, resolveAttendancePayrollBatch } from '../utils/payrollAttendanceNavigation'
import { attendanceCycleRange } from '../utils/attendanceCycle'
import PageTabs from './PageTabs'
import PayRunBillingTable from './PayRunBillingTable'
import { canOpenReport } from '../utils/workspaceAccess'
import DataTable, { type Column } from './DataTable'
import FileDropZone from './FileDropZone'
import SearchSelect from './SearchSelect'
import { prepareAdjustmentImports, type AdjustmentImportMode } from '../features/payroll/adjustmentImport'
import { useAuthSession } from './AuthGate'
import SelectedPayRunProcessing from './SelectedPayRunProcessing'
import RegularEmployeeCodeSelection from './RegularEmployeeCodeSelection'
import SelectedDraftAdjustmentSelection from './SelectedDraftAdjustmentSelection'
import DraftPayrollAdjustments from './DraftPayrollAdjustments'
import EmployeePayrollRecalculation from './EmployeePayrollRecalculation'
import DraftEmployerCosts from './DraftEmployerCosts'
import type { EmployeeCodeScope } from '../utils/regularEmployeeCodeSelection'
import { getPayrollFormulaWorkbook } from '../services/payrollCalculationService'
import { buildPayrollFormulaWorkbook, preparePayrollFormulaWorkbookRequest } from '../utils/payrollFormulaWorkbook'
import { downloadOfficeBlob, downloadXlsx } from '../utils/xlsx'
import { toast } from './ToastProvider'
import { exportExcludedPayroll } from '../utils/excludedPayrollWorkbook'
import { getPayrollLocationAttendance, type LocationAttendanceContext } from '../services/payrollLocationService'
import { payrollLocationOptions } from '../utils/payrollLocationAttendance'
import { useSessionPreference } from '../hooks/useRecruitmentPreferences'
import PayrollLocationPayslips from './PayrollLocationPayslips'
import { PageHeaderPortal } from './layout/AppPageHeader'
import RegularRunJourney from './RegularRunJourney'
import RegularPayrollEmployeePicker from './RegularPayrollEmployeePicker'
import RegularPayrollPaymentPlan from './RegularPayrollPaymentPlan'
import RegularPayrollProgress from './RegularPayrollProgress'
import MonthlyAttendanceInputs from './MonthlyAttendanceInputs'
import { useToast } from './ToastProvider'
import PayrollFlight, { FlightIcon } from './PayrollFlight'
import TapIcon from './TapIcon'
import { pendingAttendanceWorkbook, pendingSalaryDivisors } from '../utils/monthlyAttendanceTemplate'
import { processingPayrollProgress, progressWorkbook, regularPayrollProgress, regularPayrollTemplates, unavailableRegularPayrollEmployeeIds, type ProgressStatus } from '../utils/regularPayrollProgress'
import PayrollScopeSelect from './PayrollScopeSelect'
import { buildPayrollReviewIssues, buildRegularRunJourney, formatReconciliationAmount, payRunActionDisabledReason, type PayRunAction, type PayRunBlocker } from '../utils/regularRunJourney'
import { regularPayrollLocations } from '../utils/regularPayrollLocations'
import { payrollClientIndicators } from '../utils/payrollScopeIndicators'
import './PayrollLocationFlow.css'
import './RegularRunWorkspace.css'
import './PayrollReview.css'

const currentPeriod = (() => {
  const date = new Date()
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
})()
const daysInPeriod = (period: string) => {
  const [year, month] = period.split('-').map(Number)
  return year && month ? new Date(year, month, 0).getDate() : 30
}
type PayrollTab = 'Regular Run' | 'Adjustments' | 'Off-cycle Run'
type PayrollStage = 'Setup' | 'Employees' | 'Review'
type AdjustmentStage = 'Entry' | 'Import'
type AttendancePolicyBatch = { id: string; name: string; groups: AttendanceGroup[]; groupIds: number[]; employeeIds: number[]; employeeCount: number; comboCount: number }
const stageItems: readonly PayrollStage[] = ['Employees', 'Setup', 'Review']
const adjustmentStages: readonly AdjustmentStage[] = ['Entry', 'Import']
function PayrollLockIcon() {
  return <svg viewBox="0 0 36 36" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" aria-hidden="true">
    <path className="regular-lock-shackle" d="M10.5 17v-6a7.5 7.5 0 0 1 15 0v6" />
    <rect x="5" y="15" width="26" height="18" rx="5" fill="currentColor" stroke="none" />
    <path d="M18 23v4" stroke="#097652" />
    <circle cx="18" cy="22" r="2.5" fill="#097652" stroke="none" />
  </svg>
}

function payrollButtonContent(icon: ReactNode, label: string, detail: string) {
  return <span className="regular-launch-content">
    <span className="regular-launch-icon" aria-hidden="true">{icon}</span>
    <span className="regular-launch-copy"><strong>{label}</strong><span>{detail}</span></span>
    <span className="regular-launch-tap" aria-hidden="true"><TapIcon /></span>
  </span>
}

function PayrollTemplateBadge({ context, locationId, employees, run, structures, loading }: {
  context: LocationAttendanceContext | null; locationId: number; employees: number[]; run?: PayRun; structures: Setup['salaryStructures']; loading: boolean
}) {
  const { templates, rosterFallback } = useMemo(() => regularPayrollTemplates(context, locationId, employees, run, structures),
    [context, locationId, employees, run, structures])
  const label = rosterFallback ? 'Roster template' : 'Salary template'
  const value = templates.length ? templates[0] : loading ? 'Loading…' : 'Unavailable'
  const content = <><span className="regular-context-label"><FileTextOutlined aria-hidden /> {label}</span>
    <span className="regular-template-value"><strong>{value}</strong>{templates.length > 1 && <b>+{templates.length - 1}</b>}</span></>
  if (!templates.length) return <div className="regular-header-field regular-template-badge">{content}</div>
  return <Popover placement="bottom" trigger={['hover', 'click']} title={label}
    content={<div className="regular-template-list">{templates.map((name, index) => <div key={index}>{name}</div>)}</div>}>
    <button type="button" className="regular-header-field regular-template-badge" aria-label={`${label} · ${templates.join(', ')}`}>{content}</button>
  </Popover>
}

const processingStatuses = new Set(['Queued', 'Processing'])
function notifyRegularPayrollChanged(run: PayRun) {
  if ((run.runType || 'Regular') === 'Regular') window.dispatchEvent(new Event('frevo:regular-payroll-changed'))
}
const failedPayrollHint = 'Fix the issue, then open Review & correct and choose Retry calculation for this saved run.'
const restartableStatuses = new Set(['Draft', 'Pending Approval', 'Failed', 'Queued', 'Processing', 'AwaitingProcessing'])
const regularRunCodeFor = (policyBatchId: string, ids: number[]) => {
  const batchId = policyBatchId.trim()
  if (batchId) return `REG-B-${stableRunHash(batchId)}`
  const selected = Array.from(new Set(ids.filter(id => id > 0))).sort((a, b) => a - b)
  if (!selected.length) return 'REGULAR'
  if (selected.length === 1) return `REG-G${selected[0]}`
  return `REG-M-${stableRunHash(selected.join(','))}`
}
const stableRunHash = (value: string) => {
  let hash = 2166136261
  for (const ch of value) {
    hash ^= ch.charCodeAt(0)
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return hash.toString(16).toUpperCase().padStart(8, '0')
}
const policyBatchKey = (group: AttendanceGroup) => group.policyBatchId?.trim() || `group:${group.id}`
const policyBaseName = (group: AttendanceGroup) => {
  const suffix = ` - ${group.workLocationName || 'Location'} - ${group.department} - ${group.designation}`
  return group.name.endsWith(suffix) ? group.name.slice(0, -suffix.length).trim() : group.name
}
const buildPolicyBatches = (groups: AttendanceGroup[]): AttendancePolicyBatch[] => {
  const map = new Map<string, AttendanceGroup[]>()
  groups.forEach(group => {
    const key = policyBatchKey(group)
    map.set(key, [...(map.get(key) ?? []), group])
  })
  return Array.from(map.entries()).map(([id, batchGroups]) => {
    const names = Array.from(new Set(batchGroups.map(policyBaseName).filter(Boolean)))
    const employeeIds = Array.from(new Set(batchGroups.flatMap(group => group.employeeIds ?? [])))
    return {
      id,
      name: names.length === 1 ? names[0] : batchGroups[0]?.name || 'Attendance policy',
      groups: batchGroups,
      groupIds: batchGroups.map(group => group.id),
      employeeIds,
      employeeCount: employeeIds.length,
      comboCount: batchGroups.length
    }
  }).sort((a, b) => a.name.localeCompare(b.name))
}

function buildClientPolicyBatches(clientId: number, groups: AttendanceGroup[], employees: Employee[], client: Client | undefined, policy: DefaultPayrollAttendancePolicy | null) {
  const scoped = buildPolicyBatches(groups.filter(group => group.clientId === clientId && group.isActive))
  if (!policy || policy.clientId !== clientId) return scoped
  const assigned = new Set(scoped.flatMap(batch => batch.employeeIds))
  const employeeIds = employees.filter(employee => employee.clientId === clientId && !assigned.has(employee.id)).map(employee => employee.id)
  if (scoped.length && !employeeIds.length) return scoped
  const clientLabel = client?.code?.trim() || client?.name || 'Client'
  return [...scoped, { id: defaultPayrollPolicyKey(clientId), name: `${clientLabel} Attendance Policy`, groups: [], groupIds: [],
    employeeIds, employeeCount: employeeIds.length, comboCount: 0 }]
}

const payrollReadyEmployeeIds = (employees: Employee[], rows: EmployeeMonthlyAttendance[], context: LocationAttendanceContext, clientId: number, period: string) => {
  const attendance = new Map(rows.filter(row => row.month === period).map(row => [row.employeeId, row]))
  const roster = new Set(context.rows.map(row => row.employeeId))
  const unavailable = unavailableRegularPayrollEmployeeIds(context)
  const locationIssues = new Set(context.rows.filter(row => row.nativePart && (!row.recorded || !!row.issue)).map(row => row.employeeId))
  return employees.filter(employee => {
    const row = attendance.get(employee.id)
    return employee.clientId === clientId && employee.isActive && employee.annualCtc > 0 && roster.has(employee.id) && !unavailable.has(employee.id) && !!row && row.payableDays > 0
      && !monthlyAttendanceHasIssue(row, clientId) && !locationIssues.has(employee.id)
  }).map(employee => employee.id)
}

type RegularEmployeeSelection = { only: number[] } | { scope: string; excluded: Set<number> }

const adjustment0: PayrollAdjustment = { id: 0, clientId: 0, employeeId: 0, employeeName: '', employeeCode: '', componentId: 0, componentCode: '', componentName: '', adjustmentType: 'Earning', amount: 0, payPeriod: currentPeriod, payRunType: 'Regular', reasonCode: 'Overtime', notes: '', taxable: true, status: 'Approved', payRunId: null }
type AdjustmentDraft = Omit<PayrollAdjustment, 'amount'> & { amount: string }
const emptyAdjustment: AdjustmentDraft = { ...adjustment0, amount: '', reasonCode: 'Arrears' }

export default function PayRunsPanel({ mode = 'payrun', initialRunType = 'Regular Run' }: { mode?: 'payrun' | 'adjustments'; initialRunType?: Exclude<PayrollTab, 'Adjustments'> }) {
  const assistant = usePayrollNativeTool()
  const navigate = useNavigate()
  const notify = useToast()
  const [searchParams, setSearchParams] = useSearchParams()
  const attendanceReturnKey = !assistant && mode === 'payrun' && initialRunType === 'Regular Run' && searchParams.get('source') === 'attendance-review' ? searchParams.toString() : ''
  const attendanceReturn = useMemo(() => attendanceReturnKey ? readAttendancePayrollReturn(new URLSearchParams(attendanceReturnKey)) : null, [attendanceReturnKey])
  const appliedAttendanceReturn = useRef('')
  const attendanceReturnPending = !!attendanceReturnKey && appliedAttendanceReturn.current !== attendanceReturnKey
  const linkedEmployeeId = !assistant && mode === 'adjustments' && ['employee-links', 'travel-advances'].includes(searchParams.get('source') || '') ? Number(searchParams.get('employeeId')) || 0 : 0
  const linkedClientId = linkedEmployeeId ? Number(searchParams.get('clientId')) || 0 : 0
  const linkedMonth = linkedEmployeeId && /^\d{4}-\d{2}$/.test(searchParams.get('month') || '') ? searchParams.get('month')! : ''
  const appliedLinkedRoute = useRef('')
  const [formulaBusy, setFormulaBusy] = useState(false)
  const formulaScope = useRef('')
  const session = useAuthSession()
  const scopedClientId = Number(session?.user.clientId || 0)
  const clientScoped = scopedClientId > 0 && !session?.user.permissions.includes('security.manage')
  const [clients, setClients] = useState<Client[]>([]), [employees, setEmployees] = useState<Employee[]>([]), [runs, setRuns] = useState<PayRun[]>([]), [attendanceGroups, setAttendanceGroups] = useState<AttendanceGroup[]>([])
  const [workLocations, setWorkLocations] = useState<WorkLocation[]>([])
  const [setup, setSetup] = useState<Setup>(setup0), [selected, setSelected] = useState<PayRun | null>(null)
  const [diagnostics, setDiagnostics] = useState<PayRunDiagnostics | null>(null)
  const [clientId, setClientId] = useSessionPreference(`${assistant ? `payroll.assistant:${assistant.clientId}` : 'payroll'}.context.client:${session?.user.id}:${mode}:${initialRunType}`, assistant?.clientId || scopedClientId)
  const [period, setPeriod] = useSessionPreference(`${assistant ? `payroll.assistant:${assistant.clientId}:${assistant.period}` : 'payroll'}.context.period:${session?.user.id}:${mode}:${initialRunType}`, assistant?.period || currentPeriod)
  const [bonusChoice, setBonusChoice] = useSessionPreference(`payroll.${assistant ? 'assistant.' : ''}bonus:${session?.user.id}:${clientId}:${period}`, 0)
  const [bonusOptions, setBonusOptions] = useState<{ scope: string; rows: PayrollBonusOption[] }>({ scope: '', rows: [] })
  const [workingDays] = useState(30)
  const [regularSelection, setIncludedIds] = useState<RegularEmployeeSelection | null>(null)
  const [attendancePolicyBatchId, setAttendancePolicyBatchId] = useState(''), [offcycleEmployeeIds, setOffcycleEmployeeIds] = useState<number[]>([]), [offcycleAdjustmentIds, setOffcycleAdjustmentIds] = useState<number[]>([])
  const scopeChoice = useRef({ clientId: assistant?.clientId || (clientScoped ? scopedClientId : attendanceReturn?.clientId || linkedClientId || clientId), policyBatchId: '' })
  const loadSequence = useRef(0)
  const [workspaceReady, setWorkspaceReady] = useState(false)
  const [workspaceError, setWorkspaceError] = useState('')
  const [loadingReviewId, setLoadingReviewId] = useState<number | null>(null)
  const [defaultPolicyRead, setDefaultPolicyRead] = useState<{ clientId: number; policy: DefaultPayrollAttendancePolicy | null; error: string } | null>(null)
  const [adjustments, setAdjustments] = useState<PayrollAdjustment[]>([]), [adjustment, setAdjustment] = useState<AdjustmentDraft>(emptyAdjustment)
  const adjustmentSavePending = useRef(false)
  const [tab] = useState<PayrollTab>(mode === 'adjustments' ? 'Adjustments' : initialRunType), [busy, setBusy] = useState(false), [message, setMessage] = useState('Select client, verify employees, then run payroll.')
  const bonusScope = tab === 'Regular Run' && clientId > 0 && workspaceReady && session?.user.isActive && session.user.permissions.includes('payroll.run') ? `${session.user.id}:${clientId}` : ''
  const bonusComponents = bonusScope && bonusOptions.scope === bonusScope ? bonusOptions.rows : []
  const selectedBonus = bonusComponents.find(component => component.id === bonusChoice)
  useEffect(() => {
    if (!bonusScope) return
    let current = true
    const load = () => { void getPayrollBonusOptions(clientId).then(rows => { if (current) setBonusOptions({ scope: bonusScope, rows }) }) }
    load()
    window.addEventListener('statutory-policies-updated', load)
    return () => { current = false; window.removeEventListener('statutory-policies-updated', load) }
  }, [bonusScope, clientId])
  usePayrollNativeState({ busy: busy || formulaBusy })
  const [stage, setStage] = useState<PayrollStage>('Employees')
  const [savedView, setRegularView] = useSessionPreference<'Run payroll' | 'Review & correct' | 'Run history'>(`payroll.regular.view:${session?.user.id}:${clientId}`, 'Run payroll')
  // Sessions from the five-tab workspace may still contain an obsolete view.
  const regularView = savedView === 'Review & correct' || savedView === 'Run history' ? savedView : 'Run payroll'
  const [regularDialog, setRegularDialog] = useState<'employees' | 'roster' | 'locations' | 'register' | { preview: ProgressStatus } | null>(null)
  const employeeDialogOpen = regularDialog === 'employees' || regularDialog === 'roster'
  const closeRegularDialog = () => setRegularDialog(null)
  const regularContent = useRef<HTMLDivElement>(null)
  const [grossPreview, setGrossPreview] = useState<{ clientId: number; amounts?: Record<number, number>; error?: string } | null>(null)
  const [grossRetry, setGrossRetry] = useState(0)
  const currentGrossPreview = grossPreview?.clientId === clientId ? grossPreview : null
  useEffect(() => {
    if (!workspaceReady || !clientId || tab !== 'Regular Run' || !employeeDialogOpen) return
    const controller = new AbortController()
    setGrossPreview(null)
    void getPayrollEmployeeMonthlyGross(clientId, controller.signal).then(result => {
      if (controller.signal.aborted) return
      setGrossPreview(result.ok ? { clientId, amounts: result.data } : { clientId, error: 'Monthly Gross could not be loaded.' })
    }).catch(() => {
      if (!controller.signal.aborted) setGrossPreview({ clientId, error: 'Monthly Gross could not be loaded.' })
    })
    return () => controller.abort()
  }, [clientId, grossRetry, employeeDialogOpen, session?.user.id, tab, workspaceReady])
  const [preparingRegularScope, setPreparingRegularScope] = useState('')
  const [flight, setFlight] = useState<{ x: number; y: number } | null>(null)
  const [attendanceDraftRead, setAttendanceDraftRead] = useState<{ id: number; sequence: number; failedRun?: boolean; unavailable?: boolean } | null>(null)
  const runOpenSequence = useRef(0)
  const selectedDraftPending = useRef(false)
  const payrollActionPending = useRef(false)
  const [lockingRunId, setLockingRunId] = useState<number | null>(null)
  const restartPending = useRef(false)
  const restartDialogOpen = useRef(false)
  const [restartingPayroll, setRestartingPayroll] = useState(false)
  const [restartError, setRestartError] = useState('')
  const mutationContext = useRef({ clientId, period, selectedId: selected?.id, userId: session?.user.id })
  mutationContext.current = { clientId, period, selectedId: selected?.id, userId: session?.user.id }
  const retryPending = useRef(false)
  const [retryError, setRetryError] = useState<{ runId: number; message: string } | null>(null)
  const retryContext = useRef({ clientId, period, selected, busy, user: session?.user })
  retryContext.current = { clientId, period, selected, busy, user: session?.user }
  const explicitlyStartedRuns = useRef(new Set<number>())
  const explicitlyOpenedRunId = useRef(0)
  const [selectedDraftUncertain, setSelectedDraftUncertain] = useState(false)
  const [selectedAdjustmentReview, setSelectedAdjustmentReview] = useState<{ key: string; ids: number[]; sourceReview?: SelectedDraftSourceReviewChoice }>({ key: '', ids: [] })
  const canCreateSelectedDraft = canCreateSelectedPayRunDraft(session?.user)
  const [adjustmentStage, setAdjustmentStage] = useState<AdjustmentStage>('Entry')
  const [adjustmentDrawerOpen, setAdjustmentDrawerOpen] = useState(false)
  const [adjustmentEmployeeIds, setAdjustmentEmployeeIds] = useState<number[]>([])
  const [adjustmentError, setAdjustmentError] = useState('')
  const [adjustmentReasons, setAdjustmentReasons] = useState<Drop[]>([])
  const adjustmentReasonLabels = useMemo(() => clientAdjustmentReasonLabels(adjustmentReasons, clientId), [adjustmentReasons, clientId])
  useEffect(() => {
    if (tab !== 'Adjustments') return
    let active = true
    void getDropdownsResult().then(result => {
      if (active && result.ok) setAdjustmentReasons(result.data.filter(row => row.type === 'Adjustment Reason' && row.isActive))
    })
    return () => { active = false }
  }, [tab, clientId])
  useEffect(() => {
    setAdjustmentDrawerOpen(false)
    setAdjustmentEmployeeIds([])
    setAdjustmentError('')
  }, [clientId, period])
  const [attendanceRead, setAttendanceRead] = useState<{ clientId: number; period: string; revision: number; rows: EmployeeMonthlyAttendance[]; error?: string } | null>(null)
  const [attendanceReload, setAttendanceReload] = useState(0)
  const attendanceReadSequence = useRef(0)
  const currentAttendanceRead = attendanceRead?.clientId === clientId && attendanceRead.period === period
    && (!attendanceRead.error || attendanceRead.revision === attendanceReload) ? attendanceRead : null
  const attendanceRows = useMemo(() => currentAttendanceRead?.rows ?? [], [currentAttendanceRead])
  const attendanceRefreshing = !!clientId && !!period && currentAttendanceRead?.revision !== attendanceReload
  const [offcycleName, setOffcycleName] = useState('Off-cycle payment'), [offcycleReason, setOffcycleReason] = useState('Missed employee / reimbursement payment')
  const linkedAdjustment = linkedEmployeeId > 0 && clientId === linkedClientId
  useEffect(() => {
    if (!linkedEmployeeId) { appliedLinkedRoute.current = ''; return }
    if (!workspaceReady || !clients.some(row => row.id === linkedClientId) || clientScoped && linkedClientId !== scopedClientId) return
    const key = `${linkedClientId}:${linkedEmployeeId}:${linkedMonth}`
    if (appliedLinkedRoute.current === key) return
    appliedLinkedRoute.current = key
    setClientId(linkedClientId)
    scopeChoice.current = { clientId: linkedClientId, policyBatchId: '' }
    if (linkedMonth) setPeriod(linkedMonth)
    setAdjustmentStage('Entry')
    setAdjustment({ ...emptyAdjustment, clientId: linkedClientId, employeeId: linkedEmployeeId, payPeriod: linkedMonth || period })
  }, [linkedEmployeeId, linkedClientId, linkedMonth, workspaceReady, clients, clientScoped, scopedClientId]) // eslint-disable-line react-hooks/exhaustive-deps

  const clientEmployees = useMemo(() => employees.filter(employee => employee.clientId === clientId && employee.isActive && (!assistant?.employeeIds || assistant.employeeIds.includes(employee.id))), [clientId, employees, assistant?.employeeIds])
  const payrollEmployees = useMemo(() => clientEmployees.filter(employee => employee.annualCtc > 0), [clientEmployees])
  const payrollEmployeeIds = useMemo(() => new Set(payrollEmployees.map(employee => employee.id)), [payrollEmployees])
  const defaultPolicy = defaultPolicyRead?.clientId === clientId ? defaultPolicyRead.policy : null
  const defaultPolicyError = defaultPolicyRead?.clientId === clientId ? defaultPolicyRead.error : ''
  const attendancePolicyBatches = useMemo(() => buildClientPolicyBatches(clientId, attendanceGroups, employees, clients.find(client => client.id === clientId), defaultPolicy),
    [attendanceGroups, clientId, clients, defaultPolicy, employees])
  const selectedPolicyBatch = useMemo(() => attendancePolicyBatches.find(batch => batch.id === attendancePolicyBatchId) || null, [attendancePolicyBatches, attendancePolicyBatchId])
  const defaultPolicySelected = selectedPolicyBatch?.id === defaultPayrollPolicyKey(clientId)
  const canUseAdvancedDraft = canCreateSelectedDraft && !defaultPolicySelected
  const selectedAttendanceGroups = selectedPolicyBatch?.groups ?? []
  const selectedAttendanceGroupIds = useMemo(() => selectedAttendanceGroups.map(group => group.id), [selectedAttendanceGroups])
  const selectedRegularRunCode = useMemo(() => regularRunCodeFor(selectedPolicyBatch?.id ?? '', selectedAttendanceGroupIds), [selectedAttendanceGroupIds, selectedPolicyBatch?.id])
  const selectedLegacyRegularRunCode = useMemo(() => regularRunCodeFor('', selectedAttendanceGroupIds), [selectedAttendanceGroupIds])
  const selectedPolicyLabel = selectedPolicyBatch?.name ?? ''
  const [locationRead, setLocationRead] = useState<{ key: string; revision: number; context: LocationAttendanceContext | null; error?: string } | null>(null)
  const [locationReload, setLocationReload] = useState(0)
  const [payrollLocationId, setPayrollLocationId] = useSessionPreference(`payroll.location:${session?.user.id}:${clientId}:${attendancePolicyBatchId}`, 0)
  const locationKey = JSON.stringify([clientId, period, selectedPolicyBatch?.id, selectedAttendanceGroupIds])
  const currentLocationRead = locationRead?.key === locationKey ? locationRead : null
  const locationContext = currentLocationRead?.context ?? null
  const locationLoading = !!clientId && !!selectedPolicyBatch && currentLocationRead?.revision !== locationReload
  const locationReadError = currentLocationRead?.revision === locationReload ? currentLocationRead.error ?? '' : ''
  useEffect(() => {
    let active = true
    if (clientId && selectedPolicyBatch) void getPayrollLocationAttendance(clientId, period, selectedPolicyBatch.id, selectedPolicyBatch.groupIds).then(result => {
      if (!active) return
      const valid = result.ok && result.data?.clientId === clientId && result.data.month === period && result.data.policyBatchId === selectedPolicyBatch.id && Array.isArray(result.data.rows)
      setLocationRead({ key: locationKey, revision: locationReload, context: valid ? result.data : null,
        error: valid ? undefined : result.error || 'Payroll roster could not be checked.' })
    }).catch(() => {
      if (active) setLocationRead({ key: locationKey, revision: locationReload, context: null, error: 'Payroll roster could not be checked.' })
    })
    return () => { active = false }
  }, [locationKey, locationReload]) // eslint-disable-line react-hooks/exhaustive-deps
  const locationOptions = useMemo(() => {
    const existing = payrollLocationOptions(locationContext)
    const ids = new Set(existing.map(option => option.value))
    return [...existing, ...workLocations.filter(location => location.clientId === clientId && location.isActive && !ids.has(location.id)).map(location => ({ value: location.id, label: location.name }))]
  }, [locationContext, workLocations, clientId])
  const selectedPayrollLocationId = locationOptions.some(option => option.value === payrollLocationId) ? payrollLocationId : 0
  const regularSelectionScope = JSON.stringify([clientId, period, attendancePolicyBatchId, selectedPayrollLocationId])
  useEffect(() => { setRestartError('') }, [regularSelectionScope])
  const currentLocationContext = locationContext?.clientId === clientId && locationContext.month === period && locationContext.policyBatchId === attendancePolicyBatchId ? locationContext : null
  const policyLoading = !!clientId && !selectedPolicyBatch && (defaultPolicyRead?.clientId !== clientId
    || !attendancePolicyBatchId && !scopeChoice.current.policyBatchId && attendancePolicyBatches.some(batch => batch.id === defaultPayrollPolicyKey(clientId)))
  const inputReadFailed = !!(locationReadError || currentAttendanceRead?.error || (!selectedPolicyBatch && defaultPolicyError))
  const inputsStatus = inputReadFailed ? 'unavailable'
    : policyLoading || !!selectedPolicyBatch && (!currentLocationContext || !currentAttendanceRead) ? 'loading' : 'loaded'
  const locationEmployeeIds = useMemo(() => new Set(currentLocationContext?.rows.filter(row => !selectedPayrollLocationId || row.workLocationId === selectedPayrollLocationId).map(row => row.employeeId)), [currentLocationContext, selectedPayrollLocationId])
  const defaultRosterCurrent = !defaultPolicySelected || !!currentLocationContext
  const groupEmployeeIds = useMemo(() => new Set(defaultPolicySelected && defaultRosterCurrent
    ? currentLocationContext?.rows.map(row => row.employeeId) : selectedPolicyBatch?.employeeIds), [defaultPolicySelected, defaultRosterCurrent, currentLocationContext, selectedPolicyBatch])
  const activeRegularEmployees = useMemo(() => clientEmployees.filter(employee => locationEmployeeIds.has(employee.id)), [clientEmployees, locationEmployeeIds])
  const regularEmployees = useMemo(() => {
    const unavailable = unavailableRegularPayrollEmployeeIds(currentLocationContext)
    return activeRegularEmployees.filter(employee => employee.annualCtc > 0 && !unavailable.has(employee.id))
  }, [activeRegularEmployees, currentLocationContext])
  const regularEmployeeIds = useMemo(() => new Set(regularEmployees.map(employee => employee.id)), [regularEmployees])
  const readyEmployeeIds = useMemo(() => currentLocationContext && currentAttendanceRead && !currentAttendanceRead.error
    ? payrollReadyEmployeeIds(regularEmployees, attendanceRows, currentLocationContext, clientId, period) : [], [currentLocationContext, currentAttendanceRead, clientId, period, regularEmployees, attendanceRows])
  const readyEmployeeSet = useMemo(() => new Set(readyEmployeeIds), [readyEmployeeIds])
  const includedIds = useMemo(() => {
    if (regularSelection && 'only' in regularSelection) return regularSelection.only.filter(id => readyEmployeeSet.has(id))
    return regularSelection?.scope === regularSelectionScope
      ? readyEmployeeIds.filter(id => !regularSelection.excluded.has(id)) : readyEmployeeIds
  }, [regularSelection, regularSelectionScope, readyEmployeeIds, readyEmployeeSet])
  const payrollProgress = useMemo(() => currentLocationContext && currentAttendanceRead && !currentAttendanceRead.error
    ? regularPayrollProgress(activeRegularEmployees, attendanceRows, currentLocationContext, readyEmployeeIds, period) : null,
  [currentLocationContext, currentAttendanceRead, activeRegularEmployees, attendanceRows, readyEmployeeIds, period])
  useEffect(() => {
    if (!attendanceReturnKey || !workspaceReady || appliedAttendanceReturn.current === attendanceReturnKey) return
    const reject = (reason: string) => {
      appliedAttendanceReturn.current = attendanceReturnKey
      ++runOpenSequence.current
      setPreparingRegularScope('')
      scopeChoice.current = { clientId, policyBatchId: 'invalid-attendance-return' }
      setAttendancePolicyBatchId(''); setIncludedIds({ only: [] }); setSelected(null); setDiagnostics(null)
      setRegularView('Run payroll'); closeRegularDialog(); setStage('Employees'); setMessage(reason)
    }
    if (!attendanceReturn) return reject('The attendance return link is incomplete. Select the payroll client, month and employees again.')
    if (clientScoped && attendanceReturn.clientId !== scopedClientId || !clients.some(client => client.id === attendanceReturn.clientId && client.isActive))
      return reject('The attendance client is unavailable. Select an accessible payroll client before continuing.')
    const targetDefault = attendanceReturn.policyBatchId === defaultPayrollPolicyKey(attendanceReturn.clientId)
    if (targetDefault) {
      if (clientId !== attendanceReturn.clientId) { setClientId(attendanceReturn.clientId); return }
      if (defaultPolicyRead?.clientId !== attendanceReturn.clientId) return
      if (defaultPolicyError) return reject(defaultPolicyError)
    }
    const batches = buildClientPolicyBatches(attendanceReturn.clientId, attendanceGroups, employees,
      clients.find(client => client.id === attendanceReturn.clientId), defaultPolicy)
    const activeIds = employees.filter(employee => employee.clientId === attendanceReturn.clientId && (employee.isActive || targetDefault)).map(employee => employee.id)
    const resolved = resolveAttendancePayrollBatch(attendanceReturn, batches, activeIds)
    if (!resolved.batch) return reject(resolved.error)
    if (attendanceReturn.workLocationId && !workLocations.some(location => location.id === attendanceReturn.workLocationId && location.clientId === attendanceReturn.clientId && location.isActive))
      return reject('The attendance location changed. Select the current payroll location and review its employees.')
    appliedAttendanceReturn.current = attendanceReturnKey
    scopeChoice.current = { clientId: attendanceReturn.clientId, policyBatchId: resolved.batch.id }
    ++runOpenSequence.current
    setPreparingRegularScope(JSON.stringify([attendanceReturn.clientId, attendanceReturn.period, resolved.batch.id, attendanceReturn.workLocationId]))
    setClientId(attendanceReturn.clientId); setPeriod(attendanceReturn.period); setAttendancePolicyBatchId(resolved.batch.id)
    setPayrollLocationId(attendanceReturn.workLocationId); setIncludedIds({ only: [...attendanceReturn.employeeIds] })
    setSelected(null); setDiagnostics(null); setStage('Employees')
    setRegularView('Run payroll')
    setRegularDialog(attendanceReturn.step === 'employees' ? 'roster' : null)
    const scope = { clientId: attendanceReturn.clientId, offCycle: false, policyBatchId: resolved.batch.id,
      regularRunCode: regularRunCodeFor(resolved.batch.id, resolved.batch.groupIds), legacyRegularRunCode: regularRunCodeFor('', resolved.batch.groupIds) }
    const matchesDraft = (run: PayRun) => matchesAttendanceReturnDraft(run, attendanceReturn, scope)
    const drafts = runs.filter(matchesDraft)
    if (drafts.length !== 1) {
      setMessage(drafts.length > 1 ? 'Multiple saved drafts match this selection. Choose the draft from Run history.' : 'Attendance scope restored. Review payroll readiness before explicitly running payroll.')
      return
    }
    const draft = drafts[0]
    setMessage('')
    const pending = open(draft.id, matchesDraft)
    const sequence = runOpenSequence.current
    setAttendanceDraftRead({ id: draft.id, sequence })
    void pending.then(opened => {
      if (sequence !== runOpenSequence.current) return
      setAttendanceDraftRead(null)
      if (opened) {
        setPreparingRegularScope('')
        setMessage(`Saved draft #${opened.id} reopened. Review its saved calculation and checks.`)
      } else setMessage(`Saved draft #${draft.id} could not be restored. Open Run history to check its current status.`)
    })
  }, [attendanceReturnKey, attendanceReturn, workspaceReady, clients, attendanceGroups, employees, workLocations, runs, clientScoped, scopedClientId, clientId, defaultPolicy, defaultPolicyRead, defaultPolicyError]) // eslint-disable-line react-hooks/exhaustive-deps
  const variableComponents = useMemo(() => setup.salaryComponents.filter(isAdjustmentComponent), [setup.salaryComponents])
  const pendingAdjustments = adjustments.filter(item => item.status === 'Approved' && item.clientId === clientId && item.payPeriod === period)
  const regularAdjustments = pendingAdjustments.filter(item => item.payRunType !== 'Off Cycle' && (!selectedPolicyBatch || groupEmployeeIds.has(item.employeeId)))
  const includedRegularAdjustments = regularAdjustments.filter(item => includedIds.includes(item.employeeId))
  const offcycleAdjustments = pendingAdjustments.filter(item => item.payRunType === 'Off Cycle' && payrollEmployeeIds.has(item.employeeId))
  const includedCount = includedIds.length
  const estimatedMonthlyCost = regularEmployees.filter(employee => includedIds.includes(employee.id)).reduce((sum, employee) => sum + Number(employee.annualCtc || 0) / 12, 0)
  const offcycleEmployeeCost = payrollEmployees.filter(employee => offcycleEmployeeIds.includes(employee.id)).reduce((sum, employee) => sum + Number(employee.annualCtc || 0) / 12, 0)
  const offcycleAdjustmentCost = offcycleAdjustments.filter(item => offcycleAdjustmentIds.includes(item.id)).reduce((sum, item) => sum + (isDeductionAdjustment(item) ? -Number(item.amount || 0) : Number(item.amount || 0)), 0)
  const selectedEstimate = tab === 'Off-cycle Run' ? offcycleEmployeeCost + offcycleAdjustmentCost : estimatedMonthlyCost
  const estimateLabel = tab === 'Off-cycle Run' ? 'Off-cycle estimate' : 'Estimated monthly cost'
  const attendanceByEmployee = useMemo(() => new Map(attendanceRows.map(row => [row.employeeId, row])), [attendanceRows])
  const adjustmentContext = tab === 'Adjustments' || mode === 'adjustments'
  const attendanceScopeIds = adjustmentContext ? attendanceRows.map(row => row.employeeId) : includedIds
  const attendanceWorkingDays = attendanceScopeIds.map(id => {
    const row = attendanceByEmployee.get(id)
    return row?.workingDays || row?.payrollDays || 0
  }).filter(days => days > 0)
  const differentDivisors = [...new Set(attendanceWorkingDays)].sort((a, b) => a - b)
  const policyWorkingDays = ((defaultPolicySelected || adjustmentContext) && defaultPolicy ? [defaultPolicy] : selectedAttendanceGroups)
    .map(group => attendanceCycleRange(period, group.attendanceCycleStartDay, group.attendanceCycleEndDay)?.days ?? 0)
  const fallbackWorkingDays = setup.schedule.salaryDays === 'Fixed days' ? Number(setup.schedule.fixedDays || 30) : daysInPeriod(period) || workingDays || 30
  const derivedWorkingDays = Math.max(1, Math.min(31, Math.ceil(attendanceWorkingDays.length ? Math.max(...attendanceWorkingDays) : Math.max(0, ...policyWorkingDays) || fallbackWorkingDays)))
  const varianceEmployees = selected?.employees.filter(employee => !employee.isSkipped && Math.abs(employee.netPayVariance || 0) > 0) ?? []
  const materialVarianceCount = varianceEmployees.filter(employee => Math.abs(employee.variancePercent || 0) >= 10 || Math.abs(employee.netPayVariance || 0) >= 5000).length
  const attendanceBlockers = useMemo<PayRunBlocker[]>(() => {
    const roster = new Map(regularEmployees.map(employee => [employee.id, employee]))
    const locationIssues = new Map<number, string>()
    const nativePending = new Set<number>()
    if (locationContext?.clientId === clientId && locationContext.month === period && locationContext.policyBatchId === attendancePolicyBatchId) {
      for (const row of locationContext.rows) {
        if (row.issue) locationIssues.set(row.employeeId, row.issue)
        if (row.nativePart && (!row.recorded || row.issue)) nativePending.add(row.employeeId)
      }
    }
    return includedIds.flatMap(employeeId => {
      const row = attendanceByEmployee.get(employeeId)
      const nativeIssue = nativePending.has(employeeId)
      if (row && !monthlyAttendanceHasIssue(row, clientId) && !nativeIssue) return []
      const employee = roster.get(employeeId)
      const employeeCode = row?.employeeCode || employee?.employeeCode || `Employee #${employeeId}`
      const employeeName = row?.employeeName || (employee ? `${employee.firstName} ${employee.lastName}`.trim() : '')
      const message = locationIssues.get(employeeId) || (nativeIssue ? 'Review location-wise attendance.' : !row || row.workingDays <= 0
        ? 'Save attendance for this month.' : row.payrollDaysIssue || 'Review saved Present and Payable days.')
      return [{ employeeId, employeeCode, employeeName, message, stepName: 'Attendance & leave' }]
    })
  }, [regularEmployees, includedIds, attendanceByEmployee, locationContext, attendancePolicyBatchId, clientId, period])
  const rosterMismatch = includedIds.some(id => !regularEmployeeIds.has(id))
  const attendanceIssues = attendanceBlockers.length
  const savedAttendanceReady = inputsStatus === 'loaded' && defaultRosterCurrent && !rosterMismatch && includedCount > 0 && attendanceRows.length > 0 && attendanceIssues === 0
  const attendanceReady = !locationLoading && !attendanceRefreshing && savedAttendanceReady
  const reviewScope = useMemo(() => ({
    clientId,
    offCycle: tab === 'Off-cycle Run',
    policyBatchId: selectedPolicyBatch?.id,
    regularRunCode: selectedRegularRunCode,
    legacyRegularRunCode: selectedLegacyRegularRunCode,
  }), [clientId, selectedLegacyRegularRunCode, selectedRegularRunCode, selectedPolicyBatch?.id, tab])
  const reviewRuns = useMemo(() => runs.filter(run => run.status !== 'Restarted' && matchesPayRunReviewScope(run, reviewScope)), [runs, reviewScope])
  const scopedReviewRuns = useMemo(() => {
    if (tab !== 'Regular Run' || !selectedPayrollLocationId) return reviewRuns
    if (!currentLocationContext) return []
    const ids = new Set(regularPayrollLocations(clientId, period, workLocations, employees, currentLocationContext, reviewRuns).find(row => row.id === selectedPayrollLocationId)?.runIds ?? [])
    return reviewRuns.filter(run => ids.has(run.id))
  }, [tab, selectedPayrollLocationId, reviewRuns, currentLocationContext, clientId, period, workLocations, employees])
  const attendanceReviewLinkFor = (employeeIds: number[]) => payrollAttendanceReviewUrl({
    clientId, period, groupIds: selectedAttendanceGroupIds, policyBatchId: selectedPolicyBatch?.id ?? '',
    employeeIds, workLocationId: selectedPayrollLocationId,
  })
  const attendanceReviewLink = attendanceReviewLinkFor(includedIds)

  const load = async (forceRefresh = false) => {
    const sequence = ++loadSequence.current
    // Only the first regular-run read needs a loading screen. Keep tabs, filters and scroll on refresh.
    if (tab !== 'Regular Run' || mode === 'adjustments') setWorkspaceReady(false)
    setWorkspaceError('')
    const result = await getPayrollWorkspaceResult(tab === 'Regular Run' && mode !== 'adjustments', forceRefresh, 20000, {
      salarySetup: !!session?.user.permissions.some(permission => ['settings.manage', 'client.settings.manage'].includes(permission)),
      adjustments: !!session?.user.permissions.includes('payroll.run'),
    }).catch(error => ({ ok: false as const, data: null, error: error instanceof Error ? error.message : 'Payroll data could not be loaded.' }))
    if (sequence !== loadSequence.current) return
    if (!result.ok || !result.data) {
      if ('status' in result && (result.status === 401 || result.status === 403)) setWorkspaceReady(false)
      setWorkspaceError(result.error || 'Payroll data could not be loaded. Retry the current workspace.')
      return
    }
    const { clients: clientRows, employees: employeeRows, runs: runRows, setup: setupRow, adjustments: adjustmentRows, groups: groupRows, locations: locationRows } = result.data
    setClients(clientRows)
    const choice = scopeChoice.current
    const nextClientId = assistant?.clientId || (clientScoped ? scopedClientId : clientRows.some(row => row.id === choice.clientId) ? choice.clientId : clientRows[0]?.id || 0)
    const activeGroups = groupRows.filter(group => group.isActive)
    const nextBatches = buildPolicyBatches(activeGroups.filter(group => group.clientId === nextClientId))
    // A direct refresh has no policy choice yet. Resume the latest failed regular run before falling back to the first policy.
    const lastRun = tab === 'Regular Run' && mode === 'payrun' && !assistant && !choice.policyBatchId && !attendanceReturnKey && nextClientId === clientId
      ? runRows.find(run => run.clientId === clientId && run.payPeriod === period && run.runType !== 'Off Cycle' && run.status !== 'Restarted') : null
    const resumePolicy = lastRun?.status === 'Failed' ? lastRun.attendancePolicyBatchId : ''
    const nextBatch = nextBatches.find(batch => batch.id === (choice.policyBatchId || resumePolicy)) || null
    const fallbackBatch = resumePolicy === defaultPayrollPolicyKey(nextClientId) ? null : nextBatches[0] || null
    setWorkspaceReady(true)
    if (nextClientId !== clientId) setClientId(nextClientId)
    setEmployees(employeeRows)
    setAttendanceGroups(groupRows)
    setWorkLocations(locationRows)
    if (nextClientId && (!choice.policyBatchId || choice.clientId !== nextClientId)) {
      const selectedBatch = nextBatch || fallbackBatch
      scopeChoice.current = { clientId: nextClientId, policyBatchId: selectedBatch?.id || '' }
      setAttendancePolicyBatchId(selectedBatch?.id || '')
      setIncludedIds(null)
    }
    setRuns(runRows)
    if (tab === 'Regular Run') setLocationReload(value => value + 1)
    setSetup({ ...setup0, ...setupRow, salaryComponents: setupRow?.salaryComponents ?? [] })
    setAdjustments(adjustmentRows)
    setSelectedAdjustmentReview({ key: '', ids: [] })
  }

  const open = async (id: number, matches?: (run: PayRun) => boolean) => {
    const sequence = ++runOpenSequence.current
    try {
      const [payRun, diagnosticRows] = await Promise.all([getPayRun(id), getPayRunDiagnostics(id)])
      if (sequence !== runOpenSequence.current || payRun?.id !== id || (matches && !matches(payRun))) return null
      setSelected(payRun)
      setDiagnostics(diagnosticRows?.payRunId === id ? diagnosticRows : null)
      return payRun
    } catch { return null }
  }

  const restoreFailedRun = async (id: number, employeeIds: number[], fromConflict = false) => {
    const pending = open(id, run => run.status === 'Failed' && run.payPeriod === period && matchesPayRunReviewScope(run, reviewScope)
      && (!employeeIds.length || matchesPayRunEmployees(run, employeeIds)))
    const sequence = runOpenSequence.current
    setAttendanceDraftRead({ id, sequence, failedRun: true })
    const opened = await pending
    if (sequence !== runOpenSequence.current) return
    if (!opened && !fromConflict) {
      setAttendanceDraftRead({ id, sequence, failedRun: true, unavailable: true })
      return
    }
    setAttendanceDraftRead(null)
    if (!opened) return false
    if (fromConflict) setRuns(current => [opened, ...current.filter(row => row.id !== id)])
    const requested = payRunEmployeeIds(opened)
    if (requested.length) setIncludedIds({ only: requested })
    setPreparingRegularScope('')
    setMessage('')
    return true
  }

  useEffect(() => { void load(); return () => { ++loadSequence.current; ++runOpenSequence.current } }, [])
  useEffect(() => {
    if (mode !== 'payrun' || !clientId || busy) return
    return onEmployeeMasterSaved(clientId, change => {
      if (change?.payrollEligibilityChanged || change?.salaryTemplateRevisionChanged) void load(true)
    })
  }, [mode, clientId, busy, tab, session?.user.id]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!workspaceReady || !clientId || (tab !== 'Regular Run' && !adjustmentContext)) return
    let active = true
    setDefaultPolicyRead(null)
    void getDefaultPayrollAttendancePolicyResult(clientId).then(result => {
      if (!active) return
      const policy = result.ok && result.data?.clientId === clientId ? result.data : null
      setDefaultPolicyRead({ clientId, policy, error: policy ? '' : result.error || 'The Default Policy could not be loaded.' })
    }).catch(() => {
      if (active) setDefaultPolicyRead({ clientId, policy: null, error: 'The Default Policy could not be loaded.' })
    })
    return () => { active = false }
  }, [workspaceReady, clientId, tab, adjustmentContext])
  useEffect(() => {
    if (!workspaceReady || adjustmentContext || !defaultPolicy || attendancePolicyBatchId || scopeChoice.current.policyBatchId
      || attendanceReturnKey && appliedAttendanceReturn.current !== attendanceReturnKey) return
    const batch = attendancePolicyBatches.find(candidate => candidate.id === defaultPayrollPolicyKey(clientId)) ?? attendancePolicyBatches[0]
    if (!batch) return
    scopeChoice.current = { clientId, policyBatchId: batch.id }
    setAttendancePolicyBatchId(batch.id)
    setIncludedIds(null)
  }, [workspaceReady, adjustmentContext, defaultPolicy, attendancePolicyBatchId, attendanceReturnKey, attendancePolicyBatches, clientId]) // eslint-disable-line react-hooks/exhaustive-deps
  usePayrollAgenticPage({ clientId, period, task: 'payroll', onClientChange: id => { if (!busy && !assistant) { scopeChoice.current = { clientId: id, policyBatchId: '' }; setClientId(id); void load() } } })
  useEffect(() => {
    const sequence = ++attendanceReadSequence.current
    if (clientId && period) void getMonthlyAttendanceResult(clientId, period).then(result => {
      if (sequence !== attendanceReadSequence.current) return
      if (result.ok && Array.isArray(result.data)) setAttendanceRead({ clientId, period, revision: attendanceReload, rows: result.data })
      else setAttendanceRead({ clientId, period, revision: attendanceReload, rows: [], error: result.error || 'Monthly attendance could not be checked.' })
    }).catch(() => {
      if (sequence === attendanceReadSequence.current) setAttendanceRead({ clientId, period, revision: attendanceReload, rows: [], error: 'Monthly attendance could not be checked.' })
    })
    return () => { ++attendanceReadSequence.current }
  }, [clientId, period, attendanceReload])
  useEffect(() => {
    // Returning from the Excel file picker must not replace the embedded editor or its unsaved rows.
    if (typeof window === 'undefined' || tab !== 'Regular Run' || !clientId || !period || busy || !workspaceReady
      || (typeof regularDialog === 'object' && regularDialog?.preview === 'attendancePending')) return
    // Attendance may have been saved in another tab while this workspace stayed open.
    const refresh = () => { setAttendanceReload(value => value + 1); setLocationReload(value => value + 1) }
    window.addEventListener('focus', refresh)
    window.addEventListener('hrms:actions-changed', refresh)
    return () => { window.removeEventListener('focus', refresh); window.removeEventListener('hrms:actions-changed', refresh) }
  }, [tab, clientId, period, busy, workspaceReady, regularDialog])
  const restorableRun = useMemo(() => {
    const preparing = tab === 'Regular Run' && (preparingRegularScope === regularSelectionScope
      || preparingRegularScope === JSON.stringify([clientId, period, attendancePolicyBatchId, payrollLocationId]))
    if (!preparing) return scopedReviewRuns.find(run => run.payPeriod === period)
    // Attendance may link the whole roster even when only a subset was ready to run.
    if (busy || attendanceReturn?.step !== 'run' || !regularSelection || !('only' in regularSelection)) return
    return scopedReviewRuns.find(run => run.payPeriod === period && run.status === 'Failed'
      && (matchesPayRunEmployees(run, attendanceReturn.employeeIds) || matchesPayRunEmployees(run, includedIds)))
  }, [clientId, period, scopedReviewRuns, tab, preparingRegularScope, regularSelectionScope, attendancePolicyBatchId, payrollLocationId, attendanceReturn, regularSelection, includedIds, busy])
  useEffect(() => {
    if (mode === 'adjustments' || (stage !== 'Review' && tab !== 'Regular Run') || !clientId || !period || !restorableRun) return
    if (attendanceReturnPending || attendanceDraftRead?.sequence === runOpenSequence.current) return
    if (selected?.clientId === clientId && selected.payPeriod === period && scopedReviewRuns.some(run => run.id === selected.id)) return
    if (tab === 'Regular Run' && restorableRun.status === 'Failed') {
      if (selectedPolicyBatch) void restoreFailedRun(restorableRun.id, payRunEmployeeIds(restorableRun))
    } else void open(restorableRun.id)
  }, [mode, stage, clientId, period, selected?.id, selected?.clientId, selected?.payPeriod, scopedReviewRuns, tab, restorableRun, attendanceReturnPending, attendanceDraftRead])
  useEffect(() => {
    if (!selected || !processingStatuses.has(selected.status)) return
    const controller = new AbortController()
    const options = { loader: false, signal: controller.signal }
    let inFlight = false
    const timer = window.setInterval(async () => {
      if (inFlight || controller.signal.aborted) return
      inFlight = true
      try {
        const payRun = await getPayRun(selected.id, options)
        if (!payRun || controller.signal.aborted || payRun.id !== selected.id || payRun.clientId !== selected.clientId || payRun.payPeriod !== selected.payPeriod) return
        if (processingStatuses.has(payRun.status)) {
          if (payRun.status !== selected.status) setSelected(payRun)
          return
        }
        if (payRun.status === 'Draft') setLoadingReviewId(payRun.id)
        if (payRun.status !== 'Failed') notifyRegularPayrollChanged(payRun)
        const nextDiagnostics = await getPayRunDiagnostics(payRun.id, options)
        if (controller.signal.aborted) return
        setLoadingReviewId(null)
        setSelected(payRun)
        setDiagnostics(nextDiagnostics?.payRunId === payRun.id ? nextDiagnostics : null)
        setMessage(payRun.status !== 'Failed' ? 'Payroll draft is ready for review.'
          : tab === 'Regular Run' ? failedPayrollHint : 'Payroll failed. Review diagnostics below, fix the issue, then run the draft again.')
        await load()
      } finally { inFlight = false }
    }, tab === 'Regular Run' ? 1500 : 5000)
    return () => { controller.abort(); window.clearInterval(timer) }
  }, [selected?.id, selected?.status])

  const changeClient = (id: number) => {
    closeRegularDialog()
    if (assistant && id !== assistant.clientId) return
    ++runOpenSequence.current
    setPreparingRegularScope('')
    setMessage('')
    setSelectedAdjustmentReview({ key: '', ids: [] })
    const nextBatch = buildPolicyBatches(attendanceGroups.filter(group => group.clientId === id && group.isActive))[0] || null
    scopeChoice.current = { clientId: id, policyBatchId: nextBatch?.id || '' }
    setClientId(id)
    setAttendancePolicyBatchId(nextBatch?.id || '')
    setIncludedIds(null)
    setOffcycleEmployeeIds([])
    setOffcycleAdjustmentIds([])
    setSelected(null)
    setDiagnostics(null)
  }

  const changeAttendancePolicyBatch = (id: string) => {
    closeRegularDialog()
    ++runOpenSequence.current
    setPreparingRegularScope('')
    setMessage('')
    setSelectedAdjustmentReview({ key: '', ids: [] })
    const nextBatch = attendancePolicyBatches.find(batch => batch.id === id) || null
    scopeChoice.current = { clientId, policyBatchId: nextBatch?.id || '' }
    setAttendancePolicyBatchId(nextBatch?.id || '')
    setIncludedIds(null)
    setSelected(null)
    setDiagnostics(null)
  }

  const changePeriod = (value: string) => {
    closeRegularDialog()
    ++runOpenSequence.current
    setPreparingRegularScope('')
    setMessage('')
    setSelectedAdjustmentReview({ key: '', ids: [] })
    setPeriod(value)
    setIncludedIds(null)
    setSelected(null)
    setDiagnostics(null)
  }

  const changeRegularEmployeeSelection = (change: number[] | ((ids: number[]) => number[])) => {
    if (busy || locationLoading || attendanceRefreshing || !workspaceReady || selectedDraftPending.current || !session?.user.isActive || !session.user.permissions.includes('payroll.run')
      || selected && (processingStatuses.has(selected.status) || selected.status === 'AwaitingProcessing')) return
    const ids = typeof change === 'function' ? change(includedIds) : change
    const picked = new Set(ids)
    if (ids.length !== picked.size || ids.some(id => !Number.isSafeInteger(id) || !readyEmployeeSet.has(id))) {
      setMessage('Review employees in the selected client, policy and location before running payroll.')
      return
    }
    if (ids.length === includedIds.length && includedIds.every(id => picked.has(id))) return
    ++runOpenSequence.current
    setPreparingRegularScope(regularSelectionScope)
    setIncludedIds(current => {
      const excluded = new Set(current && 'excluded' in current && current.scope === regularSelectionScope ? current.excluded : [])
      for (const id of readyEmployeeIds) {
        if (picked.has(id)) excluded.delete(id)
        else excluded.add(id)
      }
      return { scope: regularSelectionScope, excluded }
    })
    setSelected(null); setDiagnostics(null)
    setSelectedAdjustmentReview({ key: '', ids: [] })
    setMessage(ids.length ? `${ids.length} employee${ids.length === 1 ? '' : 's'} selected. Choose Run payroll to calculate this selection.` : 'Select an employee before running payroll.')
  }

  const createRegular = async (trigger?: HTMLElement) => {
    if (busy || selectedDraftPending.current || !session?.user.isActive || !session.user.permissions.includes('payroll.run')) return
    if (!selectedPolicyBatch) return setMessage('Select an attendance policy before running regular payroll.')
    if (locationLoading || rosterMismatch) return setMessage('Wait for the selected location roster, then review the employee selection.')
    if (!attendanceReady) return setMessage(`Attendance is not ready. Resolve ${attendanceIssues || includedCount} attendance issue${(attendanceIssues || includedCount) === 1 ? '' : 's'} first.`)
    if (bonusChoice > 0 && !selectedBonus) {
      if (bonusOptions.scope !== bonusScope) return setMessage('Wait for the saved bonus options to load, then run payroll.')
      setBonusChoice(0)
      return setMessage('The statutory bonus setting changed. Review the checkbox before running payroll.')
    }
    setPreparingRegularScope(regularSelectionScope)
    setBusy(true)
    const origin = trigger?.querySelector('.regular-launch-icon')?.getBoundingClientRect()
    if (origin && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setFlight({ x: origin.left + origin.width / 2, y: origin.top + origin.height / 2 })
    }
    const sequence = runOpenSequence.current
    const excludedEmployeeIds = defaultPolicySelected ? [] : clientEmployees.filter(employee => !includedIds.includes(employee.id)).map(employee => employee.id)
    const response = await createPayRun({ clientId, payPeriod: period, payDate: `${period}-28`, totalWorkingDays: derivedWorkingDays, runType: 'Regular', runName: `Regular payroll - ${selectedPolicyLabel}`, reason: selectedPolicyLabel, attendanceGroupId: selectedAttendanceGroupIds[0] || 0, attendanceGroupIds: selectedAttendanceGroupIds, attendancePolicyBatchId: selectedPolicyBatch?.id || '', attendanceGroupName: selectedPolicyLabel, includedEmployeeIds: includedIds, excludedEmployeeIds, adjustmentIds: includedRegularAdjustments.map(item => item.id), ...(selectedBonus && { bonusComponentId: selectedBonus.id }) })
    if (response.status === 409 && response.existingPayRunId) {
      if (sequence !== runOpenSequence.current) { setBusy(false); return }
      const opened = await restoreFailedRun(response.existingPayRunId, includedIds, true)
      if (opened !== false) { setBusy(false); return }
    }
    await afterCreate(response, 'Draft payroll prepared with approved one-time adjustments.')
  }

  const adjustmentScope = { clientId, period, policyBatchId: selectedPolicyBatch?.id || '', employeeIds: includedIds, adjustments }
  const adjustmentReviewKey = selectedDraftAdjustmentReviewKey(adjustmentScope)
  const selectedDraftAdjustmentIds = selectedAdjustmentReview.key === adjustmentReviewKey ? selectedAdjustmentReview.ids : []
  const applicableSelectedAdjustments = selectedDraftApplicableAdjustments(adjustmentScope)
  const selectedDraftBase = selectedPayRunDraftRequest({ ...adjustmentScope, workingDays: derivedWorkingDays, policyLabel: selectedPolicyLabel, groupIds: selectedAttendanceGroupIds, eligibleEmployeeIds: regularEmployees.map(employee => employee.id), selectedAdjustmentIds: selectedDraftAdjustmentIds })
  const sourceReviewKey = selectedDraftSourceReviewKey(selectedDraftBase.request, adjustmentReviewKey)
  const reviewedSelectedDraft = withSelectedDraftSourceReview(selectedDraftBase.request, sourceReviewKey, selectedAdjustmentReview.sourceReview)
  const selectedDraft = { request: reviewedSelectedDraft.request, error: selectedDraftBase.error || reviewedSelectedDraft.error }
  const createSelectedDraft = async () => {
    if (selectedDraftPending.current || busy || selectedDraftUncertain || !canUseAdvancedDraft || tab !== 'Regular Run' || mode === 'adjustments') return
    if (!selectedDraft.request) { setMessage(selectedDraft.error); return }
    if (!attendanceReady) { setMessage('Attendance payable inputs are not ready. Review the selected employees before creating this draft.'); return }
    const body = selectedDraft.request
    setPreparingRegularScope(regularSelectionScope)
    selectedDraftPending.current = true; setBusy(true)
    try {
      const response = await createSelectedPayRunDraft(body)
      if (!response.ok || !matchesSelectedPayRunDraftResponse(response.data, body)) {
        setSelectedAdjustmentReview({ key: '', ids: [] })
        setSelectedDraftUncertain(true)
        setMessage((response.error || 'Selected draft creation could not be confirmed for this exact scope.') + ' No automatic retry was made. Refresh this page and inspect saved payroll runs before creating again.')
        return
      }
      const run = response.data!
      ++runOpenSequence.current
      explicitlyStartedRuns.current.add(run.id)
      setSelected(run); setStage('Review'); setMessage('Run ' + run.id + ' saved as AwaitingProcessing. Review selected draft processing to verify its persisted employee scope, then explicitly process it. No calculation, approval or delivery has run.')
      try { setDiagnostics(await getPayRunDiagnostics(run.id)); await load(); setPreparingRegularScope('') }
      catch { setMessage('Run ' + run.id + ' was saved as AwaitingProcessing, but its review context could not be refreshed. Do not create it again; refresh and review this exact saved run before processing.'); setSelectedDraftUncertain(true) }
    } catch {
      setSelectedAdjustmentReview({ key: '', ids: [] })
      setSelectedDraftUncertain(true); setMessage('Selected draft outcome is unconfirmed. No automatic retry was made. Refresh this page and inspect saved payroll runs before creating again.')
    } finally { selectedDraftPending.current = false; setBusy(false) }
  }

  const createOffcycle = async () => {
    const employeeIds = offcycleEmployeeIds.filter(id => payrollEmployeeIds.has(id))
    const adjustmentIds = offcycleAdjustments.filter(item => offcycleAdjustmentIds.includes(item.id)).map(item => item.id)
    if (!employeeIds.length && !adjustmentIds.length) return setMessage('Select active employees with a positive CTC for off-cycle payroll.')
    setBusy(true)
    const response = await createPayRun({ clientId, payPeriod: period, payDate: `${period}-28`, totalWorkingDays: derivedWorkingDays, runType: 'Off Cycle', runName: offcycleName, reason: offcycleReason, includedEmployeeIds: employeeIds, adjustmentIds })
    await afterCreate(response, 'Off-cycle draft prepared for selected employees/payments.')
  }

  const afterCreate = async (response: { ok: boolean; data: PayRun | null; error?: string }, success: string) => {
    if (response.ok && response.data) {
      ++runOpenSequence.current
      const run = response.data
      explicitlyStartedRuns.current.add(run.id)
      if (tab === 'Regular Run') setRuns(current => [run, ...current.filter(row => row.id !== run.id)])
      setSelected(run)
      const queued = tab === 'Regular Run' && processingStatuses.has(run.status)
      if (!queued && run.status === 'Draft') notifyRegularPayrollChanged(run)
      // The create response already identifies this run. Refresh the workspace once, on completion.
      setDiagnostics(queued ? null : await getPayRunDiagnostics(run.id, { loader: false }))
      setStage('Review')
      setMessage(processingStatuses.has(run.status) ? 'Payroll request is under process. Review will refresh automatically and show pass/fail here.'
        : run.status !== 'Failed' ? success : tab === 'Regular Run' ? failedPayrollHint : 'Payroll validation failed. Open diagnostics below to trace and fix blocking issues.')
      if (!queued) await load()
      setPreparingRegularScope('')
    } else {
      if (tab === 'Regular Run') {
        setMessage(response.error || 'Payroll could not be created for the selected employees. Review this selection or open Run history.')
        setBusy(false)
        return
      }
      const existing = runs.find(run => run.clientId === clientId && run.payPeriod === period && (run.runType || 'Regular') === 'Regular' && (selectedPolicyBatch?.id ? (run.attendancePolicyBatchId ? run.attendancePolicyBatchId === selectedPolicyBatch.id : [selectedRegularRunCode, selectedLegacyRegularRunCode].includes(run.runCode)) : run.runCode === selectedRegularRunCode))
      if (existing) { await open(existing.id); setMessage('Existing regular draft opened for this attendance policy and period.') }
      else setMessage(response.error || 'Payroll could not be created. Check client, period, selected employees and adjustments.')
    }
    setBusy(false)
  }

  const retryFailedRun = async (failedRun: PayRun) => {
    const current = retryContext.current
    if (retryPending.current || current.busy || selectedDraftPending.current || !current.user?.isActive || !current.user.permissions.includes('payroll.run')
      || mode === 'adjustments' || tab !== 'Regular Run' || !Number.isSafeInteger(failedRun.id) || failedRun.id <= 0
      || failedRun.status !== 'Failed' || current.selected?.id !== failedRun.id || current.selected.status !== 'Failed'
      || failedRun.clientId !== current.clientId || failedRun.payPeriod !== current.period
      || current.user.clientId && current.user.clientId !== failedRun.clientId) return
    const sequence = ++runOpenSequence.current
    const stillCurrent = () => {
      const next = retryContext.current
      return next.clientId === failedRun.clientId && next.period === failedRun.payPeriod && next.selected?.id === failedRun.id
        && !!next.user?.isActive && next.user.permissions.includes('payroll.run') && (!next.user.clientId || next.user.clientId === failedRun.clientId)
    }
    retryPending.current = true; setBusy(true); setRetryError(null); setMessage(`Retrying saved payroll run #${failedRun.id}…`)
    let accepted = false
    try {
      const response = await retryPayRun(failedRun.id)
      if (sequence !== runOpenSequence.current || !stillCurrent()) return
      if (!response.ok || !response.data) throw Error(response.error || 'The saved payroll run could not be retried. Refresh this run before trying again.')
      if (response.data.id !== failedRun.id || response.data.clientId !== failedRun.clientId || response.data.payPeriod !== failedRun.payPeriod
        || (response.data.runType || 'Regular') !== (failedRun.runType || 'Regular')) throw Error('The retry response did not match this saved payroll run. Refresh this run to confirm its status.')
      accepted = true
      await afterCreate(response, `Saved payroll run #${failedRun.id} retried. Review its calculation and diagnostics.`)
    } catch (error) {
      if (stillCurrent()) {
        const detail = error instanceof Error ? error.message : 'The saved payroll retry could not be confirmed.'
        const text = accepted ? `Retry was accepted for run #${failedRun.id}, but its review could not be refreshed. Refresh this saved run to confirm its status. ${detail}` : detail
        setRetryError({ runId: failedRun.id, message: text }); setMessage(text)
      }
    } finally { retryPending.current = false; setBusy(false) }
  }

  const saveAdjustment = async () => {
    if (adjustmentSavePending.current) return
    if (!adjustmentEmployeeIds.length || !adjustment.componentName.trim() || !adjustment.reasonCode.trim())
      return setAdjustmentError('Select employees, a salary component and a reason.')
    const amount = readAdjustmentAmount(adjustment.amount)
    if (!amount) return setAdjustmentError('Enter a non-zero amount with up to two decimal places. Use a minus sign for recovery.')
    const component = variableComponents.find(item => item.id === adjustment.componentId)
    const employeeId = adjustmentEmployeeIds[0]
    const payload = { ...adjustment, clientId, payPeriod: period, employeeId,
      componentCode: component?.code || adjustment.componentCode, componentName: component?.name || adjustment.componentName, amount: Math.abs(amount) }
    adjustmentSavePending.current = true
    setBusy(true)
    setAdjustmentError('')
    try {
      const response = adjustmentEmployeeIds.length > 1
        ? await saveBulkPayrollAdjustments(adjustmentEmployeeIds, payload)
        : await savePayrollAdjustment(payload)
      if (!response.ok) return setAdjustmentError(response.error || 'The adjustment could not be saved.')
      setAdjustmentDrawerOpen(false)
      setAdjustment({ ...emptyAdjustment, clientId, payPeriod: period })
      setMessage(adjustmentEmployeeIds.length > 1 ? 'Adjustments saved for ' + adjustmentEmployeeIds.length + ' employees.' : 'Adjustment saved.')
      await load()
    } catch (error) {
      setAdjustmentError(error instanceof Error ? error.message : 'The adjustment could not be saved.')
    } finally {
      adjustmentSavePending.current = false
      setBusy(false)
    }
  }

  const importAdjustments = async (file: File, mode: AdjustmentImportMode) => {
    if (!clientId) return setMessage('Select client before importing adjustments.')
    if (file.size > 1024 * 1024) return setMessage('Import file is too large. Keep CSV under 1 MB.')
    const prepared = prepareAdjustmentImports({ text: await file.text(), mode, employees: clientEmployees, components: variableComponents, clientId, period, seed: adjustment0 })
    if (!prepared.rows.length && !prepared.skipped) return setMessage('CSV has no import rows.')
    let imported = 0, skipped = prepared.skipped
    for (const row of prepared.rows) {
      const response = await savePayrollAdjustment({ ...row, reasonCode: resolveAdjustmentReasonCode(row.reasonCode, adjustmentReasonLabels) })
      response.ok ? imported += 1 : skipped += 1
    }
    setMessage(`${mode === 'arrears' ? 'Arrears' : 'Scheduled earning'} import completed. Imported ${imported}, skipped ${skipped}.${prepared.errors[0] ? ` ${prepared.errors[0]}` : ''}`)
    await load()
  }

  const action = async (runId: number, path: PayRunAction, success: string) => {
    if (!selected || busy || payrollActionPending.current || restartPending.current) return
    const run = selected
    const context = mutationContext.current
    if (run.id !== runId || context.selectedId !== runId || context.clientId !== run.clientId
      || context.period !== run.payPeriod || context.userId !== session?.user.id) return
    const unavailable = payRunActionDisabledReason(path, run, session?.user, diagnostics)
    if (unavailable) return setMessage(unavailable)
    const sequence = ++runOpenSequence.current
    const current = () => sequence === runOpenSequence.current && mutationContext.current.clientId === run.clientId
      && mutationContext.current.period === run.payPeriod && mutationContext.current.selectedId === run.id && mutationContext.current.userId === session?.user.id
    payrollActionPending.current = true
    if (path === 'submit') setLockingRunId(run.id)
    setBusy(true)
    try {
      const response = await runPayRunAction(run.id, path, { toast: false })
      if (!current()) return
      const sameRun = (value: PayRun | null): value is PayRun => !!value && value.id === run.id
        && value.clientId === run.clientId && value.payPeriod === run.payPeriod && Array.isArray(value.employees)
      let updated = response.ok && sameRun(response.data) ? response.data : null
      let notice = success
      if (!updated) {
        const ambiguous = [0, 408, 502, 503, 504].includes(response.status) || (response.status >= 200 && response.status < 300)
        if (!response.ok && !ambiguous)
          throw Error(response.error || 'The payroll action failed.')
        const saved = await getPayRun(run.id, { timeoutMs: 20000, loader: false, toast: false })
        if (!current()) return
        if (!sameRun(saved) || saved.status === run.status) {
          setDiagnostics(null)
          setMessage(`Could not confirm the action on run #${run.id}. Refresh its saved status before retrying.`)
          return
        }
        updated = saved
        notice = `Saved run #${run.id} is now ${saved.status}.`
      }
      setSelected(updated); setMessage(notice); setDiagnostics(null)
      const updatedStatus = updated.status
      setRuns(currentRuns => currentRuns.map(item => item.id === run.id ? { ...item, status: updatedStatus } : item))
      const diagnosticRows = await getPayRunDiagnostics(run.id)
      if (!current()) return
      setDiagnostics(diagnosticRows?.payRunId === run.id ? diagnosticRows : null)
    } catch (error) {
      if (current()) setMessage(error instanceof Error ? error.message : 'Payroll action failed. Refresh this run before retrying.')
    } finally { payrollActionPending.current = false; setLockingRunId(null); setBusy(false) }
  }

  const chooseComponent = (id: number) => {
    const component = variableComponents.find(item => item.id === id)
    setAdjustment(current => ({ ...current, componentId: component?.id ?? 0, componentCode: component?.code ?? '', componentName: component?.name ?? '', taxable: component?.taxable ?? true }))
  }

  const openReviewRun = async (run: PayRun) => {
    explicitlyOpenedRunId.current = run.id
    setPreparingRegularScope('')
    setMessage('')
    setSelected(run); setDiagnostics(null)
    if (run.payPeriod !== period) setPeriod(run.payPeriod)
    const pending = open(run.id)
    const sequence = runOpenSequence.current
    await pending
    if (tab === 'Regular Run' && sequence === runOpenSequence.current) setRegularView('Run payroll')
  }

  const hardDeleteRun = async (run: PayRun) => {
    if (busy) return
    if (!window.confirm(`Hard delete payroll run "${run.runName || run.runCode}" for ${run.payPeriod}?`)) return
    setBusy(true)
    try {
      const response = await deletePayRun(run.id)
      if (!response.ok) return setMessage(response.error || 'Unable to hard delete payroll run.')
      notifyRegularPayrollChanged(run)
      setRuns(rows => rows.filter(row => row.id !== run.id))
      explicitlyStartedRuns.current.delete(run.id)
      if (mutationContext.current.selectedId === run.id) {
        ++runOpenSequence.current
        setSelected(null); setDiagnostics(null)
      }
      setMessage('Payroll run hard deleted.')
      await load()
    } finally { setBusy(false) }
  }

  const restartPayroll = (run: PayRun) => {
    if (busy || restartPending.current || restartDialogOpen.current || payrollActionPending.current || selectedDraftPending.current
      || !session?.user.isActive || !session.user.permissions.includes('payroll.run') || !restartableStatuses.has(run.status)
      || run.status === 'Pending Approval' && !session.user.permissions.includes('payroll.approve')) return
    const context = mutationContext.current, sequence = runOpenSequence.current
    const sameScope = () => mutationContext.current.clientId === context.clientId && mutationContext.current.period === context.period
      && mutationContext.current.selectedId === context.selectedId && mutationContext.current.userId === context.userId && sequence === runOpenSequence.current
    const resetScreen = () => {
      ++runOpenSequence.current
      setPreparingRegularScope(regularSelectionScope)
      setSelected(null); setDiagnostics(null); setIncludedIds(null); setRetryError(null)
      setLocationReload(value => value + 1)
      setSelectedAdjustmentReview({ key: '', ids: [] })
      setRestartError('')
      setStage('Employees'); setRegularView('Run payroll')
      setMessage('The previous payroll run was deleted. Review the payroll-ready selection, then choose Run payroll.')
    }
    restartDialogOpen.current = true
    Modal.confirm({
      title: 'Restart payroll?', okText: 'Restart payroll', cancelText: 'Cancel', okButtonProps: { danger: true },
      content: `Run #${run.id} · ${run.clientName} · ${run.payPeriod} · ${run.employeeCount} employees. Restart deletes this run and its calculated results. Your saved salary and attendance inputs will be used for the next run.`,
      afterClose: () => { restartDialogOpen.current = false },
      onOk: async () => {
        if (!sameScope() || restartPending.current || payrollActionPending.current) return
        restartPending.current = true; setRestartingPayroll(true); setRestartError(''); setBusy(true)
        try {
          const response = await runPayRunAction(run.id, 'restart')
          if (!sameScope()) return
          if (!response.ok || !response.data) throw Error(response.error || 'Payroll restart could not be confirmed. Refresh this run before retrying.')
          if (response.data.id !== run.id || response.data.clientId !== run.clientId || response.data.payPeriod !== run.payPeriod || response.data.status !== 'Restarted')
            throw Error('The restart response did not match this payroll. Refresh this run to check its saved status.')
          notifyRegularPayrollChanged(run)
          setRuns(rows => rows.filter(row => row.id !== run.id))
          explicitlyStartedRuns.current.delete(run.id)
          resetScreen()
          await load(true)
        } catch (error) {
          if (sameScope()) {
            const detail = error instanceof Error ? error.message : 'Payroll could not be restarted. Refresh the saved run before retrying.'
            setRestartError(detail); setMessage(detail)
          }
        } finally { restartPending.current = false; setRestartingPayroll(false); setBusy(false) }
      },
    })
  }

  const selectedReviewRun = selected && (scopedReviewRuns.some(run => run.id === selected.id) || selected.status === 'AwaitingProcessing' && selected.clientId === clientId && selected.payPeriod === period && canUseAdvancedDraft) ? selected : null
  const registerRequest = useRef<AbortController | null>(null)
  const [downloadingRegister, setDownloadingRegister] = useState(false)
  const canExportRegister = session?.user.isActive && session.user.permissions.some(permission =>
    ['payroll.run', 'payroll.approve', 'payroll.payments'].includes(permission))
  useEffect(() => () => registerRequest.current?.abort(), [selectedReviewRun?.id, session?.user.id, clientId, period])
  const downloadRegister = async () => {
    if (!selectedReviewRun || !canExportRegister || busy || registerRequest.current) return
    const controller = new AbortController()
    registerRequest.current = controller
    setDownloadingRegister(true)
    try {
      const result = await getPayRunRegister(selectedReviewRun.id, controller.signal)
      if (controller.signal.aborted) return
      if (!result.ok) throw Error(result.error || 'Unable to download the payroll register.')
      if (!result.data?.size || !/^text\/csv(?:;|$)/i.test(result.data.type))
        throw Error('The payroll register was not returned as a CSV file. Please try again.')
      downloadOfficeBlob(`pay-register-${selectedReviewRun.payPeriod}.csv`, result.data)
    } catch (error) {
      if (!controller.signal.aborted) toast.error(error instanceof Error ? error.message : 'Payroll download failed.')
    } finally {
      registerRequest.current = null
      setDownloadingRegister(false)
    }
  }
  const registerDownload = canExportRegister ? (close: () => void) =>
    <Button loading={downloadingRegister} disabled={busy} onClick={() => { close(); return downloadRegister() }}>Download payroll file</Button> : undefined
  const reviewPanel = <>
    <ReviewRunPicker runs={reviewRuns} selectedId={selectedReviewRun?.id} openRun={openReviewRun} deleteRun={hardDeleteRun} />
    {selectedReviewRun && <SelectedPayRunProcessing run={selectedReviewRun}
      permitted={!!session?.user.isActive && session.user.clientId == null && !!session.user.roles.includes('super_admin') && !!session?.user.permissions.includes('payroll.run')}
      onChanged={async () => { notifyRegularPayrollChanged(selectedReviewRun); await load(); await open(selectedReviewRun.id) }} />}
    {selectedReviewRun ? <PayRunReview key={selectedReviewRun.id} selected={selectedReviewRun} registerDownload={registerDownload} diagnostics={diagnostics} busy={busy} action={action} onChanged={session?.user.permissions.includes('payroll.run') ? async () => { await open(selectedReviewRun.id); await load() } : undefined} materialVarianceCount={materialVarianceCount} /> : <section className="card report-empty"><p>Select a draft payroll run to review.</p></section>}
  </>
  const policyPlaceholder = defaultPolicyError ? 'Policy could not be loaded' : clientId && !defaultPolicyRead ? 'Loading policy…' : 'No policy configured'
  const attendancePolicyOptions = attendancePolicyBatches.length
    ? attendancePolicyBatches.map(batch => {
      const name = batch.id === defaultPayrollPolicyKey(clientId) ? `${batch.name} · Default` : batch.name
      const count = currentLocationContext?.policyBatchId === batch.id
        ? new Set(currentLocationContext.rows.map(row => row.employeeId)).size : batch.employeeCount
      return { value: batch.id, name, label: `${name} · ${count} ${count === 1 ? 'employee' : 'employees'}` }
    })
    : [{ value: '', name: policyPlaceholder, label: policyPlaceholder, disabled: true }]
  formulaScope.current = JSON.stringify([clientId, period, attendancePolicyBatchId, selectedAttendanceGroupIds, includedIds, selectedPayrollLocationId, locationContext?.version])
  const formulaSelection=(()=>{try{return {request:defaultPolicySelected ? null : preparePayrollFormulaWorkbookRequest(clientId,period,selectedPolicyBatch,includedIds),error:''}}catch(error){return {request:null,error:error instanceof Error?error.message:'Select an attendance policy and its employees.'}}})()
  const downloadFormulaWorkbook = async () => {
    if (busy || formulaBusy) return
    if(!formulaSelection.request)return setMessage(formulaSelection.error)
    const requestedScope = formulaScope.current
    const clientName = clients.find(client => client.id === clientId)?.name.trim() || `Client-${clientId}`
    const filenameClient = clientName.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '').slice(0, 160) || `Client-${clientId}`
    const filenameLocation = selectedPayrollLocationId ? '-' + (locationContext?.rows.find(row => row.workLocationId === selectedPayrollLocationId)?.workLocationName || String(selectedPayrollLocationId)).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 80) : ''
    setFormulaBusy(true); setMessage('Preparing Excel formulas from saved employee salary and attendance...')
    try {
      const response = await getPayrollFormulaWorkbook({ ...formulaSelection.request, includeLocationParts: !!locationContext,
        attendanceContextVersion: locationContext?.version || '', workLocationId: selectedPayrollLocationId })
      if (formulaScope.current !== requestedScope) return
      if (!response.ok || !response.data.length) throw Error(response.error || 'Formula workbook could not be prepared.')
      const sheets = buildPayrollFormulaWorkbook(clientName, period, response.data)
      downloadXlsx(`${filenameClient}${filenameLocation}-payroll-formulas-${period}.xlsx`, sheets)
      setMessage(`${response.data.length} salary rows exported with editable attendance and salary formulas. This download does not create a payroll run.`)
    } catch (error) { if (formulaScope.current === requestedScope) setMessage(error instanceof Error ? error.message : 'Formula workbook download failed.') }
    finally { setFormulaBusy(false) }
  }
  if (!workspaceReady) return <section className="pay-runs payroll-cockpit">{workspaceError ? <Alert type="error" showIcon message="Payroll data unavailable" description={`${workspaceError} Employee and policy counts have not been treated as zero.`} action={<Button icon={<ReloadOutlined />} onClick={() => void load(true)}>Retry payroll data</Button>} /> : <p role="status">Loading payroll data…</p>}</section>
  const clientInput = !clientScoped && !assistant && <PageHeaderPortal slot="workspace-client-controls">
    <SearchSelect ariaLabel="Payroll client" disabled={busy} value={clientId} onChange={value => changeClient(Number(value))} options={clients.filter(client => client.isActive).map(clientChoice)} />
  </PageHeaderPortal>
  const contextPanel = <div className="card payroll-control-panel">
    <header><i className="blue">R</i><div><h3>Run context</h3><p>Client, attendance policy and pay period are selected before draft processing. Working days come from Attendance Review.</p></div></header>
    <div className={`pay-run-form enterprise${tab === 'Off-cycle Run' ? ' offcycle-context' : ''}`}>
      {clientInput}
      {tab === 'Regular Run' && mode !== 'adjustments' && <label>Attendance Policy<Select disabled={busy} className="app-search-select payroll-policy-select" popupClassName="app-search-select-dropdown" showSearch optionFilterProp="label" value={attendancePolicyBatchId} onChange={value => changeAttendancePolicyBatch(String(value))} options={attendancePolicyOptions} /></label>}
      {tab === 'Regular Run' && mode !== 'adjustments' && <label>Location<SearchSelect value={selectedPayrollLocationId} disabled={busy || !locationContext} options={locationOptions} onChange={value => {
        ++runOpenSequence.current; setPreparingRegularScope('')
        setPayrollLocationId(Number(value)); setIncludedIds(null)
      }} /></label>}
      <label>Pay period<input disabled={busy} type="month" value={period} onChange={event => changePeriod(event.target.value)} /></label>
      <label>Working days<input value={derivedWorkingDays} readOnly /></label>
      {selected && <PayrollLocationPayslips key={selected.id} run={selected} />}
      {tab === 'Regular Run' && mode !== 'adjustments' && <Button type="primary" aria-label="Download payroll Excel with formulas" title={formulaSelection.error||'Download the selected policy employees with editable attendance and Excel cell formulas.'} loading={formulaBusy} disabled={busy || !formulaSelection.request} onClick={() => void downloadFormulaWorkbook()}>Excel with formulas</Button>}
      {tab === 'Regular Run' && mode !== 'adjustments' && <Button className="payroll-queue-action" type="primary" icon={<RocketOutlined />} loading={busy} onClick={() => void createRegular()} disabled={!clientId || !selectedPolicyBatch || includedCount === 0}>Queue regular draft</Button>}
      {tab === 'Regular Run' && mode !== 'adjustments' && canUseAdvancedDraft && <Button aria-label="Create selected draft for review" loading={busy} disabled={busy || selectedDraftUncertain || !attendanceReady || !selectedDraft.request} onClick={() => void createSelectedDraft()}>Create selected draft for review</Button>}
      {tab === 'Regular Run' && mode !== 'adjustments' && canUseAdvancedDraft && selectedDraft.error && includedCount > 0 && <p role="status">{selectedDraft.error}</p>}
      {tab === 'Off-cycle Run' && <Button className="payroll-queue-action" type="primary" icon={<RocketOutlined />} loading={busy} onClick={() => void createOffcycle()} disabled={!clientId || (offcycleEmployeeIds.length === 0 && offcycleAdjustmentIds.length === 0)}>Queue off-cycle draft</Button>}
    </div>
    {tab === 'Off-cycle Run' && <div className="offcycle-fields"><label>Run name<input value={offcycleName} onChange={event => setOffcycleName(event.target.value)} /></label><label>Reason<input value={offcycleReason} onChange={event => setOffcycleReason(event.target.value)} /></label></div>}
    {!selectedPolicyBatch && tab === 'Regular Run' && mode !== 'adjustments' && <div className="payroll-context-warning" role="status"><WarningOutlined /><span>Select an attendance policy before regular payroll can run.</span></div>}
    {selectedPolicyBatch && !attendanceReady && tab === 'Regular Run' && mode !== 'adjustments' && <div className="payroll-context-warning" role="status"><WarningOutlined /><span>Attendance review must be clean for the selected policy before regular payroll can run.</span></div>}
    {!!selectedPayrollLocationId && locationContext?.rows.some(row => row.nativePart) && <p className="payroll-location-hint">Payroll includes all recorded location parts of each selected employee once. Choose All locations for the complete monthly draft.</p>}
    <div className="payroll-kpis"><div><span>{tab === 'Off-cycle Run' ? 'Selected employees' : 'Policy employees'}</span><strong>{tab === 'Off-cycle Run' ? `${offcycleEmployeeIds.length}/${clientEmployees.length}` : `${includedCount}/${regularEmployees.length}`}</strong></div><div><span>{tab === 'Off-cycle Run' ? 'Selected adjustments' : 'Approved adjustments'}</span><strong>{tab === 'Off-cycle Run' ? `${offcycleAdjustmentIds.length}/${offcycleAdjustments.length}` : regularAdjustments.length}</strong></div><div><span>{estimateLabel}</span><strong>{money(selectedEstimate)}</strong></div><div><span>Current draft net</span><strong>{money(selected?.netPay)}</strong></div></div>
  </div>

  if (tab === 'Regular Run' && mode !== 'adjustments') {
    const clientIndicators = payrollClientIndicators(employees, runs)
    const clientControl = !clientScoped && !assistant && <label className="regular-header-client"><span>Client</span>
        <PayrollScopeSelect ariaLabel="Client" disabled={busy} value={clientId} onChange={value => changeClient(Number(value))}
          options={clients.filter(client => client.isActive).map(client => ({ ...clientChoice(client), count: clientIndicators.get(client.id)?.count ?? 0, hasPayroll: clientIndicators.get(client.id)?.hasPayroll ?? false }))} />
      </label>

    const savedRun = selectedReviewRun?.payPeriod === period ? selectedReviewRun : null
    const showingNextBatch = savedRun && regularView === 'Run payroll' && readyEmployeeIds.length > 0 && !!payrollProgress?.completed.length
      && ['Draft', 'Pending Approval', 'Approved', 'Partially Paid', 'Paid'].includes(savedRun.status)
      && !attendanceReturnKey && explicitlyOpenedRunId.current !== savedRun.id && !explicitlyStartedRuns.current.has(savedRun.id)
    const run = showingNextBatch ? null : savedRun && (savedRun.status === 'Failed' || processingStatuses.has(savedRun.status)) && !savedRun.employeeCount
      ? { ...savedRun, employeeCount: payRunEmployeeIds(savedRun).length } : savedRun
    const calculatedRun = run && ['Draft', 'Pending Approval', 'Approved', 'Partially Paid', 'Paid'].includes(run.status) ? run : undefined
    const monthlyProgress = payrollProgress && run && processingStatuses.has(run.status)
      ? processingPayrollProgress(payrollProgress, payRunEmployeeIds(run)) : payrollProgress
    const allCalculated = !!payrollProgress?.total && payrollProgress.completed.length === payrollProgress.total
    const approvedSummary = !!run && ['Approved', 'Paid', 'Partially Paid'].includes(run.status)
    const showEmployeePicker = inputsStatus === 'loaded' && readyEmployeeIds.length > 0 && !allCalculated
    const inputsUpdating = locationLoading || attendanceRefreshing
    const showUnknownMetrics = !run && inputsStatus !== 'loaded'
    // Before attendance is entered no employees are selectable. Show the scoped
    // roster's effective divisors, without adding anyone to the payroll request.
    const cycleDivisors = !run && !showUnknownMetrics && !includedIds.length && currentLocationContext
      ? pendingSalaryDivisors(activeRegularEmployees, attendanceRows, currentLocationContext)
      : differentDivisors
    const cycleDays = run ? run.totalWorkingDays : cycleDivisors[0] ?? derivedWorkingDays
    const runNotice = message && message !== 'Select client, verify employees, then run payroll.' ? <p className="regular-last-message" role="status">{message}</p> : undefined
    const openingAttendanceDraft = attendanceDraftRead?.sequence === runOpenSequence.current ? attendanceDraftRead : null
    const previouslySaved = !!run && !explicitlyStartedRuns.current.has(run.id)
    const noReadyEmployees = !run && selectedPolicyBatch && !readyEmployeeIds.length
    const pendingCount = noReadyEmployees ? payrollProgress?.attendancePending.length ?? 0 : 0
    const reviewCount = noReadyEmployees ? payrollProgress?.otherPending.length ?? 0 : 0
    const blockerPreview = pendingCount ? 'attendancePending' : reviewCount ? 'otherPending' : undefined
    const blockerSummary = [pendingCount && `${pendingCount} attendance pending`, reviewCount && `${reviewCount} for review`].filter(Boolean).join(' · ')
    const unavailableSelectionReason = pendingCount ? 'Save attendance before selecting employees for payroll.'
      : reviewCount ? 'Resolve employee issues before selecting employees for payroll.' : undefined
    const journey = buildRegularRunJourney({ run, unavailableSelectionReason, diagnostics: run ? diagnostics : null, clientId,
      policySelected: !!selectedPolicyBatch, includedCount, attendanceReady: savedAttendanceReady, attendanceIssues, attendanceBlockers, inputsStatus, allCalculated,
      adjustmentCount: includedRegularAdjustments.length, workingDays: derivedWorkingDays, policyName: selectedPolicyLabel })
    const blockedStep = (run?.status === 'Draft' || run?.status === 'Failed') && journey.steps.find(step => step.blockers?.length)
    const periodLabel = /^\d{4}-\d{2}$/.test(period) ? new Date(`${period}-01T12:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }) : period
    const processingPermitted = !!session?.user.isActive && session.user.clientId == null && !!session.user.roles.includes('super_admin') && !!session.user.permissions.includes('payroll.run')
    const canRun = !!session?.user.isActive && !!session.user.permissions.includes('payroll.run')
    const canEditAttendance = session?.user.isActive && session.user.permissions.some(permission =>
      ['attendance.manage', 'mss.attendance.manage', 'settings.manage'].includes(permission))
    const canEditEmployee = session?.user.isActive && session.user.permissions.includes('employees.manage')
    const reviewSelection = () => {
      setRegularView('Run payroll')
      setRegularDialog('employees')
    }
    const nextReview = () => {
      closeRegularDialog()
      setRegularView('Review & correct')
      if (regularContent.current) regularContent.current.scrollTop = 0
    }
    const savePlannedDateInWorkspace = (runId: number, plannedPaymentDate: string | null) => {
      setSelected(current => current?.id === runId ? { ...current, plannedPaymentDate } : current)
      setRuns(current => current.map(row => row.id === runId ? { ...row, plannedPaymentDate } : row))
    }
    const refreshRegularReview = async () => {
      if (run) notifyRegularPayrollChanged(run)
      if (!run || mutationContext.current.selectedId !== run.id || mutationContext.current.clientId !== run.clientId
        || mutationContext.current.period !== run.payPeriod || mutationContext.current.userId !== session?.user.id) return
      await open(run.id)
      await load()
    }
    const restartCandidates = scopedReviewRuns.filter(saved => saved.payPeriod === period && restartableStatuses.has(saved.status))
    const restartTarget = savedRun ?? (restartCandidates.length === 1 ? restartCandidates[0] : null)
    const restartDisabledReason = !restartTarget ? restartCandidates.length > 1 ? 'Open the payroll run you want to restart in Run history.' : 'There is no unapproved run to restart for this period.'
      : !restartableStatuses.has(restartTarget.status) ? 'Restart is available for unapproved payroll runs.'
      : restartTarget.status === 'Pending Approval' && !session?.user.permissions.includes('payroll.approve') ? 'Payroll approval permission is required to restart a run awaiting approval.'
      : (restartTarget.employees ?? []).some(employee => !!employee.paymentDate || !!employee.paymentStatus && employee.paymentStatus !== 'Pending') ? 'Payment is recorded or in progress for this payroll.' : ''
    const locationOverview = regularPayrollLocations(clientId, period, workLocations, employees, locationContext, reviewRuns)
    const scopeLocationOptions = [{ value: 0, label: 'All locations', available: locationOverview.some(row => row.runIds.length > 0), count: new Set((currentLocationContext?.rows ?? []).map(row => row.employeeId)).size, hint: `${periodLabel} · all locations` }, ...locationOverview.filter(row => row.id > 0).map(row => ({ value: row.id, label: row.name, count: row.count, available: row.runIds.length > 0, hint: row.runIds.length ? `${row.runIds.length} saved payroll run${row.runIds.length === 1 ? '' : 's'} · ${periodLabel}` : `No saved payroll · ${periodLabel}` }))]
    const openLocation = (id: number) => {
      ++runOpenSequence.current
      setPreparingRegularScope(''); setPayrollLocationId(id); setIncludedIds(null)
      setSelected(null); setDiagnostics(null); setMessage('')
      closeRegularDialog(); setRegularView('Run payroll')
    }
    const locationsTable = <DataTable scrollY="42dvh" rows={locationOverview} getRowId={row => row.id} emptyText={locationLoading ? 'Loading locations for this month…' : 'No locations configured for this client.'} exportFileName={`payroll-locations-${clientId}-${period}`} pageSizeOptions={[10, 25, 50]} columns={[{ key: 'name', label: 'Location', render: row => <span className={row.count ? 'regular-location-available' : ''}>{row.name}</span> }, { key: 'count', label: 'Employees', value: row => row.count }, { key: 'payroll', label: 'This month', value: row => row.runIds.length, render: row => row.runIds.length ? `${row.runIds.length} saved run${row.runIds.length === 1 ? '' : 's'}` : 'Not run' }]} actions={row => <Button size="small" onClick={() => openLocation(row.id)}>Open location</Button>} />
    const tools = [
      { key: 'employees', label: 'Employee roster & adjustments', disabled: busy || !selectedPolicyBatch || inputsUpdating || !regularEmployees.length, onClick: () => { setRegularView('Run payroll'); setRegularDialog('roster') } },
      { key: 'locations', label: 'View location table', disabled: busy || !clientId || locationLoading, onClick: () => setRegularDialog('locations') },
      { key: 'formulas', label: formulaBusy ? 'Preparing Excel…' : 'Excel with formulas', disabled: busy || formulaBusy || !formulaSelection.request, onClick: () => void downloadFormulaWorkbook() },
      { key: 'refresh', label: 'Refresh payroll and attendance', disabled: busy || !clientId, onClick: () => { setAttendanceReload(value => value + 1); setLocationReload(value => value + 1); if (savedRun) void open(savedRun.id) } },
      { key: 'export', label: downloadingRegister ? 'Downloading payroll register…' : 'Export payroll register',
        disabled: !savedRun || !canExportRegister || busy || downloadingRegister, onClick: () => { if (savedRun) void downloadRegister() } },
    ]
    const blocked = journey.status === 'blocked'
    const reviewBlockers = blockerPreview ? () => setRegularDialog({ preview: blockerPreview }) : reviewSelection
    const reviewButton = <Button className="regular-launch-button" data-tone={blocked ? 'review' : 'completed'}
      onClick={run ? nextReview : () => setRegularView('Run history')}>
      {blocked ? payrollButtonContent(<ExclamationCircleOutlined />, 'Review blockers', journey.subtitle)
        : payrollButtonContent(<CheckCircleOutlined />, run ? 'Review payroll' : 'View saved runs',
          `${(run?.employeeCount ?? payrollProgress?.total ?? 0).toLocaleString('en-IN')} ${run && selectedPayrollLocationId ? 'in full run' : 'calculated'}`)}
    </Button>
    const savedActions = run && approvedSummary
      ? <>{reviewButton}<Link className="regular-primary-link" to={`/reports/payroll-reports?report=payslip-register&clientId=${run.clientId}`}>Open payslip register</Link></>
      : allCalculated && !run ? reviewButton : undefined
    let primaryAction: ReactNode
    const startingPayroll = busy && !run && journey.status === 'ready' && preparingRegularScope === regularSelectionScope
    const runPhase = startingPayroll ? 'submit' : run && processingStatuses.has(run.status)
      ? loadingReviewId === run.id ? 'review' : run.status === 'Queued' ? 'queue' : 'calculate' : undefined
    if (!savedActions) {
      if (!run && inputsStatus !== 'loaded') primaryAction = <Button type="primary" loading={inputsStatus === 'loading'} disabled>Run payroll</Button>
      else if (run?.status === 'AwaitingProcessing') primaryAction = <SelectedPayRunProcessing run={run} permitted={processingPermitted} label="Review & calculate payroll" onChanged={async () => { notifyRegularPayrollChanged(run); await load(); await open(run.id) }} />
      else if (run && processingStatuses.has(run.status)) primaryAction = <Button className="regular-launch-button" data-tone="ready" aria-busy disabled>
        {payrollButtonContent(null, runPhase === 'review' ? 'Loading review' : run.status === 'Queued' ? 'Payroll queued' : 'Calculating payroll', `Run #${run.id}`)}
      </Button>
      else if (run && ['Draft', 'Pending Approval'].includes(run.status)) {
        const lockState = blocked ? undefined : run.status === 'Pending Approval' ? 'locked' : lockingRunId === run.id ? 'locking' : 'open'
        primaryAction = renderPayRunActions({ run, diagnostics, user: session?.user, busy, action, lockState,
          leading: blocked ? reviewButton : <Button className="regular-review-payroll" icon={<AuditOutlined />} onClick={nextReview}>Review payroll</Button> })
      } else if (blocked) {
        if (run) primaryAction = reviewButton
        else if (selectedPolicyBatch && includedCount > 0) {
          primaryAction = <Link className="regular-launch-button" data-tone="pending" to={attendanceReviewLink}
            onClick={event => { if (assistant) { event.preventDefault(); void assistant.open({ kind: 'attendance', clientId, period, employeeIds: includedIds }) } }}>
            {payrollButtonContent(<WarningOutlined />, 'Review attendance', journey.subtitle)}
          </Link>
        } else {
          primaryAction = <Button className="regular-launch-button" data-tone={pendingCount ? 'pending' : 'review'}
            disabled={busy || inputsUpdating} onClick={reviewBlockers}>
            {payrollButtonContent(pendingCount ? <WarningOutlined /> : <ExclamationCircleOutlined />, 'Review blockers',
              pendingCount ? `${pendingCount.toLocaleString('en-IN')} attendance pending`
                : reviewCount ? `${reviewCount.toLocaleString('en-IN')} for review` : 'Check employee selection')}
          </Button>
        }
      } else primaryAction = <Button data-testid="regular-run-payroll" className="regular-launch-button" data-tone="ready" type="primary" aria-busy={busy}
        disabled={busy || !canRun || !attendanceReady || !clientId} onClick={event => void createRegular(event?.currentTarget)}>
        {payrollButtonContent(<FlightIcon />, busy ? 'Starting payroll…' : 'Run payroll',
          `${includedCount.toLocaleString('en-IN')} ${includedCount === 1 ? 'employee' : 'employees'}`)}
      </Button>
    }
    const bonusControl = !run && !allCalculated && inputsStatus === 'loaded' && workspaceReady && !!clientId && canRun && bonusComponents.length > 0 && (
      <div className="regular-run-bonus-control">
        <Checkbox disabled={busy} checked={!!selectedBonus} onChange={event => setBonusChoice(event.target.checked ? bonusComponents[0].id : 0)}>
          Apply Statutory Bonus this month
        </Checkbox>
      </div>
    )
    const roster = <RosterCard key={regularSelectionScope} selectionScope={{ clientId, period, policyBatchId: attendancePolicyBatchId }} disabled={busy || !canRun || inputsUpdating} employees={regularEmployees} readyIds={readyEmployeeSet} includedIds={includedIds} setIncludedIds={changeRegularEmployeeSelection} adjustments={regularAdjustments} monthlyGross={currentGrossPreview?.amounts}
      selectedDraftAdjustmentReview={canUseAdvancedDraft ? <SelectedDraftAdjustmentSelection rows={applicableSelectedAdjustments} selectedIds={selectedDraftAdjustmentIds} disabled={busy || selectedDraftUncertain} onSelect={ids => { if (!selectedDraftPending.current) setSelectedAdjustmentReview({ key: adjustmentReviewKey, ids }) }} sourceRequest={selectedDraftBase.request} sourceRequestKey={sourceReviewKey} onSourceReviewChange={choice => { if (!selectedDraftPending.current) setSelectedAdjustmentReview(current => current.key === adjustmentReviewKey ? { ...current, sourceReview: choice } : current) }} /> : undefined} />
    const employeeDetails = <>
      {!regularEmployees.length && <Alert type="info" showIcon message={inputsUpdating ? 'Loading the employee roster…' : 'No employees available for a new calculation. Check Monthly progress for details.'} />}
      {currentGrossPreview?.error && <Alert type="warning" showIcon message={currentGrossPreview.error} action={<Button size="small" onClick={() => setGrossRetry(value => value + 1)}>Retry</Button>} />}
      {roster}
      {canUseAdvancedDraft && <details className="regular-advanced">
        <summary>Advanced · create a draft for an explicit employee selection</summary>
        <p>Review the selected employees and source adjustments before saving.</p>
        <Button loading={busy} disabled={busy || selectedDraftUncertain || !attendanceReady || !selectedDraft.request} onClick={() => { void createSelectedDraft().then(() => { closeRegularDialog(); setRegularView('Run payroll') }) }}>Create selected draft for review</Button>
        {selectedDraft.error && <p role="status">{selectedDraft.error}</p>}
      </details>}
    </>
    const checklistSteps = journey.steps.map(step => {
      const next = (step.id === 'lock' && run?.status === 'Draft') || (step.id === 'approval' && run?.status === 'Pending Approval')
      const stepAction = !run && inputsStatus !== 'loaded' ? undefined : step.id === 'attendance'
        ? <Link to={attendanceReviewLink} onClick={event => { if (assistant) { event.preventDefault(); void assistant.open({ kind: 'attendance', clientId, period, employeeIds: includedIds }) } }}>Open attendance review →</Link>
        : step.id === 'scope' ? run
          ? <Button type="link" onClick={nextReview}>{calculatedRun ? `View calculated employees (${run.employeeCount}) →` : 'Review saved run →'}</Button>
          : allCalculated ? <Button type="link" onClick={() => setRegularView('Run history')}>View saved runs →</Button>
            : <Button type="link" disabled={!selectedPolicyBatch || inputsUpdating} onClick={reviewBlockers}>{blockerPreview ? 'Review blockers →' : 'Review employee selection →'}</Button>
          : step.id === 'validation' && run ? <Button type="link" onClick={nextReview}>View employee calculations & diagnostics →</Button>
            : next ? <Button type="primary" onClick={nextReview}>Next · Review &amp; correct</Button>
              : step.blockers?.length && run ? <Button type="link" onClick={nextReview}>Open payroll review →</Button> : undefined
      return {
        ...step,
        detail: step.id === 'adjustments' && !run && selectedBonus ? `${step.detail} · ${selectedBonus.name} selected for this run` : step.detail,
        content: step.blockers?.length || stepAction ? <>
          {!!step.blockers?.length && <PayrollChecklistBlockers blockers={step.blockers} run={run} busy={busy}
            onChanged={canRun && run?.status === 'Draft' ? refreshRegularReview : undefined}
            editAdjustments={step.id === 'adjustments'} onReview={nextReview} />}
          {stepAction}
        </> : undefined,
      }
    })
    const locationPicker = <div className="regular-progress-location">
      <EnvironmentOutlined aria-hidden />
      <PayrollScopeSelect ariaLabel="Working locations" availabilityKind="monthly-payroll" value={selectedPayrollLocationId} disabled={busy || locationLoading} options={scopeLocationOptions}
        indicatorsPending={!currentLocationContext && (policyLoading || locationLoading)} onChange={value => openLocation(Number(value))} />
    </div>
    const showHeaderLocation = regularView !== 'Run payroll' || !!openingAttendanceDraft
    return <section className="regular-run-workspace">
      {flight && <PayrollFlight origin={flight} onFinish={() => setFlight(null)} />}
      {clientControl && <PageHeaderPortal slot="regular-payroll-client-controls">{clientControl}</PageHeaderPortal>}
      {showHeaderLocation && (assistant ? locationPicker : <PageHeaderPortal slot="regular-payroll-context-controls">{locationPicker}</PageHeaderPortal>)}
      <PageHeaderPortal slot="regular-payroll-page-controls"><div className="regular-page-actions"><nav className="regular-view-tabs" aria-label="Regular payroll workspace">
        {(['Run payroll', 'Review & correct', 'Run history'] as const).map(view => (
          <button type="button" key={view} aria-current={regularView === view ? 'page' : undefined} onClick={() => { closeRegularDialog(); setRegularView(view) }}>{view}</button>
        ))}
      </nav>
        <label className="regular-header-field regular-header-period" onClick={event => {
          const month = event.currentTarget.control
          if (!(month instanceof HTMLInputElement) || month.disabled || !month.showPicker) return
          try {
            month.focus()
            month.showPicker()
            event.preventDefault()
          } catch { /* Keep native input behavior in browsers that restrict showPicker. */ }
        }}>
          <span className="regular-context-label"><CalendarOutlined aria-hidden /> Pay period</span>
          <input disabled={busy} type="month" value={period} onChange={event => changePeriod(event.target.value)} />
        </label>
        <label className="regular-header-field regular-header-policy">
          <span className="regular-context-label"><AuditOutlined aria-hidden /> Attendance policy</span>
          <Select aria-label="Attendance policy" disabled={busy} className="app-search-select" showSearch optionFilterProp="label"
            optionLabelProp="name" popupMatchSelectWidth={370} popupClassName="regular-policy-dropdown" value={attendancePolicyBatchId} onChange={value => changeAttendancePolicyBatch(String(value))} options={attendancePolicyOptions} />
        </label>
        <PayrollTemplateBadge context={currentLocationContext} locationId={selectedPayrollLocationId} employees={includedIds} run={calculatedRun}
          structures={setup.salaryStructures} loading={inputsStatus === 'loading'} />
        <Dropdown menu={{ items: tools }} trigger={['click']}>
          <Button className="regular-context-tools" aria-label="Payroll tools" title="Payroll tools" icon={<MoreOutlined aria-hidden />}>Tools <DownOutlined aria-hidden /></Button>
        </Dropdown>
        <Button className="regular-header-restart" aria-label="Restart payroll" data-testid="restart-regular-payroll" icon={<ReloadOutlined />} danger loading={restartingPayroll}
          disabled={busy || !!openingAttendanceDraft || !canRun || !!restartDisabledReason}
          title={restartDisabledReason || 'Delete this run and return to Run payroll.'}
          onClick={() => { if (restartTarget && !restartDisabledReason) restartPayroll(restartTarget) }}>Restart payroll</Button>
      </div></PageHeaderPortal>
      {restartError && <Alert type="error" showIcon closable onClose={() => setRestartError('')} message={restartError} />}
      {workspaceError && <Alert type="warning" showIcon message="Payroll data could not be refreshed" description={workspaceError}
        action={<Button onClick={() => void load(true)}>Retry refresh</Button>} />}
      {defaultPolicyError && !selectedPolicyBatch && <Alert type="error" showIcon message={defaultPolicyError} action={<Button onClick={() => void load(true)}>Retry policies</Button>} />}
      {locationReadError && <Alert type="error" showIcon message={locationReadError} action={<Button onClick={() => setLocationReload(value => value + 1)}>Retry employees</Button>} />}
      {currentAttendanceRead?.error && <Alert type="error" showIcon message={currentAttendanceRead.error} action={<Button onClick={() => setAttendanceReload(value => value + 1)}>Retry attendance</Button>} />}
      <div className="regular-workspace-content" ref={regularContent}>
        {regularView === 'Run payroll' && (openingAttendanceDraft ? <p role="status">{openingAttendanceDraft.unavailable
          ? <>Could not open payroll #{openingAttendanceDraft.id}. <Button onClick={() => setAttendanceDraftRead(null)}>Try again</Button></>
          : `Opening saved ${openingAttendanceDraft.failedRun ? 'payroll' : 'draft'} #${openingAttendanceDraft.id}…`}</p> :
        <RegularRunJourney title={`${periodLabel} payroll`} preparation={!run} subtitle={previouslySaved ? `Previously saved · ${run!.employeeCount} employee${run!.employeeCount === 1 ? '' : 's'} · Run #${run!.id}` : blockerSummary || journey.subtitle}
          status={startingPayroll ? 'running' : journey.status} runPhase={runPhase}
          statusLabel={startingPayroll ? 'Starting payroll' : runPhase === 'review' ? 'Loading review' : previouslySaved && journey.status !== 'running' ? `Saved payroll · ${run!.status}` : journey.title} steps={checklistSteps}
          resumeAt={run && blockedStep ? { runId: run.id, stepId: blockedStep.id } : undefined}
          savedActions={savedActions} action={primaryAction && <>{primaryAction}{bonusControl}</>}
          savedNotice={savedActions ? runNotice : undefined}
          employeeSelection={(showEmployeePicker || employeeDialogOpen) && <RegularPayrollEmployeePicker key={regularSelectionScope}
            open={employeeDialogOpen} startWithRoster={regularDialog === 'roster'} onOpenChange={open => setRegularDialog(open ? 'employees' : null)} clientId={clientId} employees={payrollProgress?.ready ?? []} includedIds={includedIds} onChange={changeRegularEmployeeSelection}
            onExport={(excluded, signal) => exportExcludedPayroll({
              clientId, clientName: clients.find(client => client.id === clientId)?.name || `Client ${clientId}`, period,
              employees: excluded, attendanceByEmployee, policyName: selectedPolicyLabel, locationRows: currentLocationContext?.rows ?? [], workLocations,
            }, signal)}
            disabled={busy || !canRun || !!run && (processingStatuses.has(run.status) || run.status === 'AwaitingProcessing')}
            loading={inputsUpdating}>{employeeDialogOpen ? employeeDetails : null}</RegularPayrollEmployeePicker>}
          monthlyProgress={<RegularPayrollProgress key={regularSelectionScope}
            progress={monthlyProgress} savedRun={calculatedRun} loading={inputsStatus === 'loading'} locationFiltered={!!selectedPayrollLocationId}
            scopeLabel={selectedPayrollLocationId ? locationOverview.find(row => row.id === selectedPayrollLocationId)?.name || 'Selected location' : 'All locations'}
            onOpenRegister={() => setRegularDialog('register')}
            onOpenEmployees={canEditEmployee || session?.user.permissions.includes('employees.view') ? (ids, upload) => {
              if (!ids.length || (upload && !canEditEmployee)) return
              closeRegularDialog()
              navigate('/employees/master?' + new URLSearchParams({ source: 'payroll-review', clientId: String(clientId),
                payPeriod: period, employeeIds: ids.join(','), ...(upload && { upload: 'update' }) }))
            } : undefined}
            previewKey={regularDialog && typeof regularDialog === 'object' ? regularDialog.preview : undefined}
            onPreview={preview => setRegularDialog(preview ? { preview } : null)}
            onOpenAttendance={employeeIds => {
              setRegularDialog(null)
              if (assistant) void assistant.open({ kind: 'attendance', clientId, period, employeeIds })
              else navigate(attendanceReviewLinkFor(employeeIds))
            }}
            renderAttendanceEditor={canEditAttendance && currentLocationContext ? (employeeIds, action, onState) => {
              const ids = new Set(employeeIds)
              return <MonthlyAttendanceInputs clientId={clientId} reviewMonth={period} navigationLocationId={selectedPayrollLocationId}
                metadata={currentLocationContext.rows.filter(row => ids.has(row.employeeId))} embeddedAction={action} onViewStateChange={onState}
                onMessage={notify} />
            } : undefined}
            onAttendanceEditorClose={() => {
              setAttendanceReload(value => value + 1)
              setLocationReload(value => value + 1)
            }}
            employeeCtcLink={canEditEmployee ? employee => `/employees/master?${new URLSearchParams({
              clientId: String(clientId), employeeId: String(employee.id), edit: '0008', payPeriod: period,
            })}` : undefined}
            periodLabel={periodLabel} includedIds={includedIds} refreshing={inputsUpdating || inputsStatus !== 'loaded'}
            getWorkbook={request => {
              if (request.key === 'attendancePending') {
                if (!currentLocationContext || inputsUpdating || inputsStatus !== 'loaded') throw Error('Attendance is refreshing. Try again.')
                return {
                  fileName: `pending-attendance-${clientId}-${period}.xlsx`,
                  sheets: pendingAttendanceWorkbook(request.rows, attendanceRows, currentLocationContext, workLocations),
                }
              }
              const { key, label, rows, runId } = request
              if (runId ? runId !== calculatedRun?.id : inputsUpdating || inputsStatus !== 'loaded')
                throw Error('Payroll is refreshing. Try again.')
              return {
                fileName: `payroll-${key}-${clientId}-${period}${runId ? '-run-' + runId : ''}.xlsx`,
                sheets: [progressWorkbook(key, label, rows, period, runId, currentLocationContext, attendanceByEmployee, includedIds, selectedPayrollLocationId)],
              }
            }}
            unavailable={inputsStatus === 'unavailable'}>{locationPicker}</RegularPayrollProgress>}
          notice={journey.blockers.length > 0 || (!savedActions && runNotice) ? <>{journey.blockers.length > 0 && <div className="regular-blockers" role="alert">{!blockerPreview && <strong>{journey.blockers.length} {journey.blockers.length === 1 ? 'item needs' : 'items need'} attention</strong>}{journey.blockers.slice(0, 3).map((item, index) => <p key={index}>{item.employeeCode && <b>{item.employeeCode} · </b>}{item.message}</p>)}{run && journey.blockers.length > 3 && <Button type="link" onClick={nextReview}>View all blockers</Button>}</div>}{!savedActions && runNotice}</> : undefined}
          metrics={[
            { label: 'Employees', kind: 'employees', value: showUnknownMetrics ? '—' : String(run ? run.employeeCount : allCalculated ? payrollProgress.total : includedCount), unavailable: showUnknownMetrics,
              hint: run ? `Saved run #${run.id}` : showUnknownMetrics ? undefined : allCalculated ? 'Payroll calculated' : 'Selected for this cycle' },
            { label: 'Gross pay', kind: 'gross', value: run?.employees.length ? money(run.employees.filter(row => !row.isSkipped).reduce((sum, row) => sum + row.grossPay + row.oneTimeEarnings, 0)) : showUnknownMetrics ? '—' : 'Not calculated', unavailable: !run?.employees.length },
            { label: 'Net payable', kind: 'net', value: run?.employees.length ? money(run.netPay) : showUnknownMetrics ? '—' : 'Not calculated', unavailable: !run?.employees.length },
          ]}>
          <div className="regular-cycle-facts"><h3>Cycle details</h3><dl><div><dt>Salary divisor</dt><dd>{showUnknownMetrics ? '—' : !run && cycleDivisors.length > 1 ? `${cycleDivisors.join(', ')} days by employee` : `${cycleDays} days`} {!showUnknownMetrics && <small>Automatic</small>}</dd></div><div><dt>{run ? 'Saved run' : 'Attendance policy'}</dt><dd>{run ? run.runName || run.runCode : selectedPolicyLabel || (policyLoading ? 'Checking policy…' : 'Not selected')}</dd></div><div><dt>{run ? 'Employee scope' : 'Location'}</dt><dd>{run ? `${run.employeeCount} saved employees` : locationOptions.find(option => option.value === selectedPayrollLocationId)?.label || 'All locations'}</dd></div>{run && <div><dt>Run status</dt><dd>{run.status}</dd></div>}</dl><Button type="link" onClick={() => setRegularView('Run history')}>View saved runs →</Button></div>
          {!selectedPayrollLocationId && !!currentLocationContext && <div className="regular-location-summary"><h3>Locations this month</h3>{locationOverview.slice(0, 5).map(row => <button type="button" key={row.id} onClick={() => openLocation(row.id)}><span>{row.name}<small>{row.count} employees · {row.runIds.length ? `${row.runIds.length} saved runs` : 'Not run'}</small></span><span aria-hidden="true">→</span></button>)}<Button type="link" onClick={() => setRegularDialog('locations')}>View location table →</Button></div>}
        </RegularRunJourney>)}
        {regularView === 'Run history' && <ReviewRunPicker runs={scopedReviewRuns.filter(value => value.payPeriod === period)} selectedId={run?.id} openRun={openReviewRun} deleteRun={hardDeleteRun} />}
        {regularDialog === 'locations' && <Modal open centered width={960} title={`Working locations · ${periodLabel}`}
          className="regular-workspace-modal" footer={null} onCancel={closeRegularDialog}>{locationsTable}</Modal>}
        {regularDialog === 'register' && calculatedRun && <Modal open centered width="min(1440px, 96vw)" className="regular-workspace-modal"
          title={`Full payroll register and month-to-month comparison · ${periodLabel} · Run #${calculatedRun.id}`}
          footer={null} onCancel={closeRegularDialog}>
          <PayrollRegister key={calculatedRun.id} run={calculatedRun} diagnostics={diagnostics} />
        </Modal>}
        {regularView === 'Review & correct' && (run ? <PayRunReview key={run.id} selected={run} showBilling registerDownload={registerDownload}
          diagnostics={diagnostics?.payRunId === run.id ? diagnostics : null} busy={busy} action={action}
          onChanged={canRun ? async () => { await open(run.id); await load() } : undefined} materialVarianceCount={materialVarianceCount}
          paymentPlan={approvedSummary && <RegularPayrollPaymentPlan key={run.id} run={run} busy={busy}
            editable={run.status !== 'Paid' && !!session?.user.isActive && session.user.permissions.includes('payroll.payments')}
            onSaved={savePlannedDateInWorkspace} />}
          leading={run.status === 'Failed' && <Button type="primary" data-testid="retry-failed-payroll" disabled={busy || !canRun} loading={busy} onClick={() => void retryFailedRun(run)}>Retry calculation</Button>}
          tools={close => <>
            <Button icon={<ReloadOutlined />} disabled={busy} onClick={() => { close(); void open(run.id) }}>Refresh payroll</Button>
            <PayrollLocationPayslips key={run.id} run={run} onOpen={close} />
          </>}
          notice={retryError?.runId === run.id ? <Alert type="error" showIcon message={retryError.message} /> : message && message !== 'Select client, verify employees, then run payroll.' ? <p className="regular-last-message" role="status">{message}</p> : null}
        /> : <div className="regular-empty"><h3>No calculation to review yet</h3><p>Select the period and policy, then run payroll or open a saved run.</p><Button onClick={() => setRegularView('Run history')}>View saved runs</Button></div>)}
      </div>
    </section>
  }

  if (!workspaceReady) return <section className="pay-runs payroll-cockpit">{clientInput}<p role="status">Loading payroll data…</p></section>
  return <section className={`pay-runs payroll-cockpit${tab === 'Regular Run' && mode !== 'adjustments' ? ' payroll-location-flow' : ''}`}>
    {!adjustmentContext && <div className="payroll-status-strip"><span>{message}</span>{attendanceReady ? <span className="status-chip paid">Attendance ready</span> : <Link className="status-chip pending-approval attendance-review-link" to={attendanceReviewLink} onClick={event => { if (assistant) { event.preventDefault(); void assistant.open({ kind: 'attendance', clientId, period, employeeIds: includedIds }) } }} state={{ clientId, period, policyBatchId: selectedPolicyBatch?.id, groupIds: selectedAttendanceGroupIds, employeeIds: includedIds }} title="Open Attendance Review">{`${attendanceIssues || includedCount} attendance issue${(attendanceIssues || includedCount) === 1 ? '' : 's'}`}</Link>}</div>}
    {adjustmentContext ? <div className="card payroll-adjustment-toolbar">
      {clientInput}
      <label>Payroll month<input aria-label="Payroll month" disabled={busy} type="month" value={period} onChange={event => changePeriod(event.target.value)} /></label>
      <div><span>Working days</span><strong>{!clientId || (attendanceRefreshing && !currentAttendanceRead) || (!attendanceWorkingDays.length && defaultPolicyRead?.clientId !== clientId)
        ? '—' : differentDivisors.length > 1 ? differentDivisors.join(', ') + ' by employee' : derivedWorkingDays}</strong></div>
      {currentAttendanceRead && <span className="payroll-adjustment-attendance" role="status">{currentAttendanceRead.error
        ? 'Attendance unavailable' : attendanceRows.length ? attendanceRows.length + ' attendance records saved' : 'Attendance not entered'}</span>}
      {message && message !== 'Select client, verify employees, then run payroll.' && <span role="status" className="payroll-adjustment-message">{message}</span>}
    </div> : contextPanel}
    {!adjustmentContext && <PageTabs items={stageItems} value={stage} onChange={setStage} label="Payroll flow" className="payrun-flow-tabs" />}
    {adjustmentContext && <PageTabs items={adjustmentStages} value={adjustmentStage} onChange={setAdjustmentStage} label="Adjustment flow" className="payrun-flow-tabs" />}
    <section className={adjustmentContext ? "payroll-adjustment-workspace" : "payroll-command-grid"}>
      {tab === 'Regular Run' && stage === 'Employees' && <RosterCard key={regularSelectionScope} selectionScope={{ clientId, period, policyBatchId: attendancePolicyBatchId }} disabled={busy || !session?.user.isActive || !session.user.permissions.includes('payroll.run')} employees={regularEmployees} readyIds={readyEmployeeSet} includedIds={includedIds} setIncludedIds={changeRegularEmployeeSelection} adjustments={regularAdjustments}
        selectedDraftAdjustmentReview={canUseAdvancedDraft ? <SelectedDraftAdjustmentSelection rows={applicableSelectedAdjustments} selectedIds={selectedDraftAdjustmentIds} disabled={busy || selectedDraftUncertain} onSelect={ids => { if (!selectedDraftPending.current) setSelectedAdjustmentReview({ key: adjustmentReviewKey, ids }) }} sourceRequest={selectedDraftBase.request} sourceRequestKey={sourceReviewKey} onSourceReviewChange={choice => { if (!selectedDraftPending.current) setSelectedAdjustmentReview(current => current.key === adjustmentReviewKey ? { ...current, sourceReview: choice } : current) }} /> : undefined} />}
      {tab === 'Adjustments' && linkedAdjustment && <Alert type="info" showIcon message={`${searchParams.get('source') === 'travel-advances' ? 'Travel advance recovery' : 'Employee Master reference'}: ${employees.find(row => row.id === linkedEmployeeId)?.employeeCode || `Employee #${linkedEmployeeId}`}`} description="Showing this employee's saved adjustments for the selected pay period." action={<Button size="small" onClick={() => { const next = new URLSearchParams(searchParams); ['source', 'employeeLink', 'employeeId', 'month'].forEach(key => next.delete(key)); setSearchParams(next, { replace: true }) }}>Clear reference</Button>} />}
      {tab === 'Adjustments' && adjustmentStage === 'Entry' && <AdjustmentCard
        adjustment={adjustment} setAdjustment={setAdjustment} employeeIds={adjustmentEmployeeIds} setEmployeeIds={setAdjustmentEmployeeIds}
        employees={linkedAdjustment ? employees.filter(row => row.clientId === clientId && (row.isActive || row.id === linkedEmployeeId)) : clientEmployees}
        components={variableComponents} reasonLabels={adjustmentReasonLabels}
        adjustments={adjustments.filter(item => item.clientId === clientId && item.payPeriod === period && (!linkedAdjustment || item.employeeId === linkedEmployeeId))}
        open={adjustmentDrawerOpen} close={() => setAdjustmentDrawerOpen(false)} error={adjustmentError}
        canCreate={!!clientId && !!session?.user.permissions.includes('payroll.run')}
        canManageReasons={!!session?.user.permissions.includes('settings.manage')}
        add={() => {
          setAdjustment({ ...emptyAdjustment, clientId, payPeriod: period })
          setAdjustmentEmployeeIds(linkedAdjustment ? [linkedEmployeeId] : [])
          setAdjustmentError('')
          setAdjustmentDrawerOpen(true)
        }} chooseComponent={chooseComponent} saveAdjustment={saveAdjustment} saving={busy} edit={row => {
          const recovery = /^(Deduction|Recovery)$/i.test(row.adjustmentType)
          const amount = Math.abs(Number(row.amount))
          setAdjustment({ ...row, componentId: resolveAdjustmentComponentId(row, variableComponents), adjustmentType: recovery ? 'Deduction' : row.adjustmentType, amount: String(recovery ? -amount : amount) })
          setAdjustmentEmployeeIds([row.employeeId])
          setAdjustmentError('')
          setAdjustmentDrawerOpen(true)
        }} cancel={async id => { const response = await cancelPayrollAdjustment(id); if (response.ok) await load() }} />}
      {tab === 'Adjustments' && adjustmentStage === 'Import' && <AdjustmentImportPanel importScheduled={file => void importAdjustments(file, 'scheduled')} importArrears={file => void importAdjustments(file, 'arrears')} />}
      {tab === 'Off-cycle Run' && stage === 'Employees' && <OffcycleCard employees={payrollEmployees} selectedIds={offcycleEmployeeIds} setSelectedIds={setOffcycleEmployeeIds} adjustments={offcycleAdjustments} selectedAdjustmentIds={offcycleAdjustmentIds} setSelectedAdjustmentIds={setOffcycleAdjustmentIds} name={offcycleName} setName={setOffcycleName} reason={offcycleReason} setReason={setOffcycleReason} />}
      {mode !== 'adjustments' && stage === 'Review' && reviewPanel}
    </section>
  </section>
}

function RosterCard(p: { selectionScope: EmployeeCodeScope; disabled: boolean; employees: Employee[]; readyIds: ReadonlySet<number>; includedIds: number[]; setIncludedIds: (fn: number[] | ((ids: number[]) => number[])) => void; adjustments: PayrollAdjustment[]; monthlyGross?: Record<number, number>; selectedDraftAdjustmentReview?: ReactNode }) {
  const [codesOpen, setCodesOpen] = useState(false)
  const selected = new Set(p.includedIds)
  const columns = employeeSelectionColumns(p.includedIds, p.setIncludedIds, 'Include', row => p.disabled || !p.readyIds.has(row.id))
  columns.push({ key: 'monthlyGross', label: 'Monthly Gross', value: employee => p.monthlyGross?.[employee.id], render: employee => {
    const amount = p.monthlyGross?.[employee.id]
    return amount == null ? '—' : money(amount)
  } })
  return <div className="card payroll-roster employee-selection-table">
    <header><i className="blue">E</i><div><h3>Employee roster</h3><p>{p.selectedDraftAdjustmentReview ? 'Choose payroll-ready employees and review their approved period adjustments.' : 'Only employees with ready attendance can be selected for payroll.'}</p></div></header>
    <div className="roster-actions">
      <button type="button" disabled={p.disabled || !selected.size} onClick={() => p.setIncludedIds([])}>Clear</button>
      <button type="button" disabled={p.disabled || !p.readyIds.size} aria-expanded={codesOpen} onClick={() => setCodesOpen(value => !value)}>Select employee codes</button>
      <span>{selected.size} selected</span>
    </div>
    {codesOpen && <RegularEmployeeCodeSelection scope={p.selectionScope} employees={p.employees.filter(employee => p.readyIds.has(employee.id))}
      disabled={p.disabled} onSelect={ids => p.setIncludedIds(ids)} onClose={() => setCodesOpen(false)} />}
    <DataTable rows={p.employees} scrollY="36dvh" title="Employees" getRowId={row => row.id} emptyText="No employees found for this scope." exportFileName="regular-payroll-employees" columns={columns} pageSizeOptions={[25, 50, 100, 250]} hideInactiveClear />
    {p.selectedDraftAdjustmentReview || <AdjustmentMini rows={p.adjustments} title="Approved regular adjustments" />}
  </div>
}

function readAdjustmentAmount(text: string) {
  const value = text.trim()
  return /^[+-]?(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(value) && Number.isFinite(Number(value)) ? Number(value) : null
}

function AdjustmentCard(p: {
  adjustment: AdjustmentDraft; setAdjustment: (row: AdjustmentDraft) => void;
  employeeIds: number[]; setEmployeeIds: (ids: number[]) => void; employees: Employee[];
  components: Component[]; reasonLabels: ReadonlyMap<string, string>; adjustments: PayrollAdjustment[];
  open: boolean; close: () => void; error: string; canCreate: boolean; canManageReasons: boolean; add: () => void;
  chooseComponent: (id: number) => void; saveAdjustment: () => void; saving: boolean;
  edit: (row: PayrollAdjustment) => void; cancel: (id: number) => Promise<void>;
}) {
  const { adjustment, setAdjustment } = p
  const recovery = adjustment.adjustmentType === 'Deduction'
  const types = recovery ? ['Deduction'] : [...new Set(['Earning', 'Reimbursement', adjustment.adjustmentType])]
  const reasons = adjustmentReasonOptions(p.reasonLabels, adjustment.reasonCode)
  const selectedReason = reasons.find(option => adjustmentReasonKey(option.value) === adjustmentReasonKey(adjustment.reasonCode))?.value
  const componentOptions = p.components.map(component => ({ value: component.id, label: `${component.name} / ${component.category}` }))
  if (adjustment.componentName && !componentOptions.some(option => option.value === adjustment.componentId)) {
    componentOptions.unshift({ value: adjustment.componentId, label: adjustment.componentName })
  }
  if (!componentOptions.some(option => option.value === 0)) {
    componentOptions.unshift({ value: 0, label: 'Select salary component' })
  }
  const changeAmount = (amount: string) => {
    const value = readAdjustmentAmount(amount)
    if (value !== null && value < 0 && !recovery) {
      setAdjustment({ ...adjustment, amount, adjustmentType: 'Deduction', reasonCode: adjustment.reasonCode === 'Arrears' ? 'Recovery/Correction' : adjustment.reasonCode })
    } else if (value !== null && value > 0 && recovery) {
      setAdjustment({ ...adjustment, amount, adjustmentType: 'Earning', reasonCode: adjustment.reasonCode === 'Recovery/Correction' ? 'Arrears' : adjustment.reasonCode })
    } else {
      setAdjustment({ ...adjustment, amount })
    }
  }

  const amount = readAdjustmentAmount(adjustment.amount)
  return <div className="card payroll-adjustments payroll-adjustment-register">
    <div className="payroll-adjustment-footer"><Button type="primary" icon={<PlusOutlined />} disabled={!p.canCreate || p.saving} onClick={p.add}>Add adjustment</Button></div>
    <AdjustmentMini rows={p.adjustments} title="Adjustment register" reasonLabels={p.reasonLabels} edit={p.canCreate ? p.edit : undefined} cancel={p.canCreate ? p.cancel : undefined} />
    <Drawer className="settings-master-drawer payroll-adjustment-drawer" title={adjustment.id ? "Edit payroll adjustment" : "Add payroll adjustment"}
      open={p.open} width="min(620px, 100vw)" onClose={p.close} closable={!p.saving} maskClosable={!p.saving} keyboard={!p.saving}
      footer={<div className="payroll-adjustment-footer"><Button disabled={p.saving} onClick={p.close}>Cancel</Button>
        <Button type="primary" loading={p.saving} disabled={!p.employeeIds.length || !adjustment.componentName || !adjustment.reasonCode || !amount}
          onClick={p.saveAdjustment}>{adjustment.id ? "Update adjustment" : "Save approved adjustments"}</Button></div>}>
    <div className="adjustment-form payroll-adjustment-editor">
      <label className="wide">Employees<Select aria-label="Employees" mode="multiple" showSearch optionFilterProp="label"
        disabled={!!adjustment.id || p.saving} value={p.employeeIds} maxTagCount={4} onChange={p.setEmployeeIds}
        options={p.employees.map(employee => ({ value: employee.id, label: employee.firstName + " " + employee.lastName + " / " + employee.employeeCode,
          disabled: p.employeeIds.length >= 500 && !p.employeeIds.includes(employee.id) }))}
        placeholder="Search employee name or code" /></label>
      <label>Salary Component<SearchSelect value={adjustment.componentId} onChange={value => p.chooseComponent(Number(value))} options={componentOptions} /></label>
      <label>Pay Run Type<SearchSelect value={adjustment.payRunType} onChange={value => setAdjustment({ ...adjustment, payRunType: value })} options={['Regular', 'Off Cycle'].map(value => ({ value, label: value }))} /></label>
      <label>Amount per employee<input type="text" value={adjustment.amount} placeholder="+2500 or -2500" onChange={event => changeAmount(event.target.value)} /></label>
      <label>Adjustment Type<SearchSelect value={adjustment.adjustmentType} disabled={recovery} onChange={value => setAdjustment({ ...adjustment, adjustmentType: value })} options={types.map(value => ({ value, label: value }))} /></label>
      <div className="wide payroll-adjustment-reason"><label>Adjustment Reason<SearchSelect value={selectedReason} onChange={value => setAdjustment({ ...adjustment, reasonCode: value })} options={reasons} /></label>
        {p.canManageReasons && <Link to={"/settings/dropdown-masters?master=adjustment-reason&clientId=" + adjustment.clientId}>Manage reasons</Link>}</div>
      <label className="wide">Notes<input value={adjustment.notes} maxLength={500} onChange={event => setAdjustment({ ...adjustment, notes: event.target.value })} /></label>
    </div>
    <div className="payroll-adjustment-summary"><span>{adjustment.payPeriod}</span><span>{p.employeeIds.length} selected</span>
      {amount != null && <strong>{money(amount * p.employeeIds.length)} total</strong>}</div>
    {p.error && <Alert type="error" showIcon message={p.error} />}
    </Drawer>
  </div>
}

function AdjustmentImportPanel(p: { importScheduled: (file: File) => void; importArrears: (file: File) => void }) {
  return <div className="card adjustment-import-panel"><header><i className="blue">I</i><div><h3>Bulk adjustment imports</h3><p>Import rows become approved adjustment entries and are picked by regular or off-cycle payroll based on Pay Run Type.</p></div></header><div className="adjustment-import-grid"><article><h3>Scheduled earnings import</h3><p>Use for planned bonuses, incentives, overtime or one-time reimbursements.</p><small>CSV columns: employeeCode, componentCode, amount, payPeriod, payRunType, reason, notes</small><FileDropZone accept=".csv,text/csv" title="Drop scheduled CSV here" hint="Browse or drag CSV for scheduled earnings." onFile={p.importScheduled} /></article><article><h3>Automatic arrears from revision</h3><p>Use salary-revision differences to generate arrears without manual amount calculation.</p><small>CSV columns: employeeCode, componentCode, oldMonthly, newMonthly, months, payPeriod, payRunType, notes</small><FileDropZone accept=".csv,text/csv" title="Drop arrears CSV here" hint="Browse or drag CSV for arrears import." onFile={p.importArrears} /></article></div></div>
}

function OffcycleCard(p: { employees: Employee[]; selectedIds: number[]; setSelectedIds: (fn: number[] | ((ids: number[]) => number[])) => void; adjustments: PayrollAdjustment[]; selectedAdjustmentIds: number[]; setSelectedAdjustmentIds: (fn: number[] | ((ids: number[]) => number[])) => void; name: string; setName: (value: string) => void; reason: string; setReason: (value: string) => void }) {
  const selected = new Set(p.selectedIds)
  const columns = employeeSelectionColumns(p.selectedIds, p.setSelectedIds, 'Pay')
  return <div className="card payroll-roster employee-selection-table"><header><i className="blue">E</i><div><h3>Off-cycle employees</h3><p>Select employees and approved off-cycle adjustments to include.</p></div></header><div className="roster-actions"><button type="button" onClick={() => p.setSelectedIds(p.employees.map(employee => employee.id))}>Select all</button><button type="button" onClick={() => p.setSelectedIds([])}>Clear</button><span>{selected.size} selected</span></div><DataTable rows={p.employees} title="Employees to pay" getRowId={row => row.id} emptyText="No employees found for this client." exportFileName="off-cycle-employees" columns={columns} pageSizeOptions={[25, 50, 100, 250]} /><h3>Approved off-cycle adjustments</h3><div className="adjustment-select-list">{p.adjustments.map(row => <label key={row.id}><Checkbox checked={p.selectedAdjustmentIds.includes(row.id)} onChange={event => p.setSelectedAdjustmentIds(ids => event.target.checked ? [...ids, row.id] : ids.filter(id => id !== row.id))} /><span><strong>{row.employeeName} / {row.componentName}</strong><small>{row.adjustmentType} / {row.reasonCode} / {money(row.amount)}</small></span></label>)}{!p.adjustments.length && <p className="empty">No approved off-cycle adjustments for this period.</p>}</div></div>
}

function employeeSelectionColumns(selectedIds: number[], setSelectedIds: (fn: number[] | ((ids: number[]) => number[])) => void, selectLabel: string, disabled?: (employee: Employee) => boolean): Column<Employee>[] {
  const selected = new Set(selectedIds)
  const toggle = (employeeId: number, checked: boolean) => setSelectedIds(ids => checked ? ids.includes(employeeId) ? ids : [...ids, employeeId] : ids.filter(id => id !== employeeId))
  return [
    { key: 'selected', label: selectLabel, sortable: false, filterable: false, width: '76px', render: employee => <Checkbox checked={selected.has(employee.id)} disabled={disabled?.(employee)} onChange={event => toggle(employee.id, event.target.checked)} />, exportValue: employee => selected.has(employee.id) ? 'Yes' : 'No' },
    { key: 'employeeName', label: 'Employee', value: employee => `${employee.firstName} ${employee.lastName}`.trim(), render: employee => <>{employee.firstName} {employee.lastName}<small>{employee.employeeCode}</small></> },
    { key: 'employeeCode', label: 'Code' },
    { key: 'department', label: 'Department', value: employee => employee.department || 'No department' },
    { key: 'monthlyCost', label: 'Current Monthly CTC', value: employee => Math.round(Number(employee.annualCtc || 0) / 12), render: employee => money(Number(employee.annualCtc || 0) / 12) }
  ]
}

function AdjustmentMini(p: { rows: PayrollAdjustment[]; title: string; reasonLabels?: ReadonlyMap<string, string>; edit?: (row: PayrollAdjustment) => void; cancel?: (id: number) => Promise<void> }) {
  const reasonLabel = (row: PayrollAdjustment) => p.reasonLabels?.get(adjustmentReasonKey(row.reasonCode)) ?? row.reasonCode
  const columns: Column<PayrollAdjustment>[] = [
    { key: 'employeeName', label: 'Employee', render: row => <>{row.employeeName}<small>{row.employeeCode}</small></>, exportValue: row => `${row.employeeName} ${row.employeeCode}`.trim() },
    { key: 'adjustmentType', label: 'Type', render: row => <>{row.adjustmentType}<small>{row.payRunType}</small></>, exportValue: row => `${row.adjustmentType} / ${row.payRunType}` },
    { key: 'componentName', label: 'Salary Component' },
    { key: 'reasonCode', label: 'Adjustment Reason', value: reasonLabel, exportValue: row => row.reasonCode,
      render: row => <><span title={row.reasonCode}>{reasonLabel(row)}</span>{row.travelAdvanceId && <small>Travel advance #{row.travelAdvanceId}</small>}</> },
    { key: 'amount', label: 'Amount', value: row => Number(row.amount || 0), render: row => money(row.amount) },
    { key: 'status', label: 'Status' }
  ]
  return <div className="adjustment-mini"><DataTable rows={p.rows} title={p.title} getRowId={row => row.id} emptyText="No adjustments found." exportFileName={p.title.toLowerCase().replace(/\s+/g, '-')} columns={columns} pageSizeOptions={[5, 10, 25]} hideInactiveClear actions={row => <span className="adjustment-actions">{p.edit && !row.travelAdvanceId && !row.payRunId && !['Applied', 'Cancelled'].includes(row.status) && <button type="button" onClick={() => p.edit?.(row)}>Edit</button>}{p.cancel && !row.payRunId && !['Applied', 'Cancelled'].includes(row.status) && <button type="button" className="danger" onClick={() => void p.cancel?.(row.id)}>Cancel</button>}</span>} /></div>
}

function ReviewRunPicker(p: { runs: PayRun[]; selectedId?: number; openRun: (run: PayRun) => Promise<void>; deleteRun: (run: PayRun) => Promise<void> }) {
  const columns: Column<PayRun>[] = [
    { key: 'payPeriod', label: 'Month', width: '120px' },
    { key: 'runName', label: 'Run', render: run => <>{run.runName || 'Regular payroll'}<small>{run.runType || 'Regular'}</small></>, exportValue: run => `${run.runName || 'Regular payroll'} / ${run.runType || 'Regular'}` },
    { key: 'status', label: 'Status', width: '140px', render: run => <span className={`status-chip ${run.status.toLowerCase().replace(/\s+/g, '-')}`}>{run.status}</span>, exportValue: run => run.status },
    { key: 'processingError', label: 'Failure reason', width: '260px', render: run => run.status === 'Failed' ? <span className="payroll-failure-reason">{run.processingError || 'Open diagnostics to view failure reason.'}</span> : '-', exportValue: run => run.status === 'Failed' ? run.processingError || '' : '' },
    { key: 'employeeCount', label: 'Employees', width: '110px', value: run => run.employeeCount },
    { key: 'netPay', label: 'Net payable', width: '150px', value: run => run.netPay, render: run => money(run.netPay) }
  ]
  return <section className="card payroll-review-runs"><header><i className="blue">D</i><div><h3>Payroll runs</h3><p>Select a run to load its saved review and approval data.</p></div></header><DataTable rows={p.runs} title="Payroll runs" getRowId={row => row.id} emptyText="No payroll run found for this client." exportFileName="payroll-runs" columns={columns} pageSizeOptions={[5, 10, 25]} actions={run => <span className="adjustment-actions"><button type="button" className={p.selectedId === run.id ? 'secondary' : ''} onClick={() => void p.openRun(run)}>{p.selectedId === run.id ? 'Opened' : 'Open'}</button><button type="button" className="danger" onClick={() => void p.deleteRun(run)}>Hard delete</button></span>} /></section>
}

function PayrollChecklistBlockers({ blockers, run, busy, onChanged, editAdjustments, onReview }: {
  blockers: PayRunBlocker[]
  run: PayRun | null
  busy: boolean
  onChanged?: () => Promise<void>
  editAdjustments: boolean
  onReview: () => void
}) {
  const employees = new Map(run?.employees.map(employee => [employee.employeeId, employee]))
  const correction = (employeeId?: number | null) => {
    const employee = employeeId == null ? undefined : employees.get(employeeId)
    if (!run || !onChanged || !employee || employee.isSkipped) return null
    return editAdjustments
      ? <DraftPayrollAdjustments key={employee.detailsJson} run={run} employee={employee} disabled={busy} onChanged={onChanged} />
      : <EmployeePayrollRecalculation key={employee.detailsJson} run={run} employee={employee} disabled={busy} onChanged={onChanged} />
  }
  return <div className="regular-checklist-blockers">
    {blockers.slice(0, 4).map((blocker, index) => {
      const recon = blocker.reconciliation
      const affected = recon?.affectedEmployees ?? []
      const employee = blocker.employeeId == null ? undefined : employees.get(blocker.employeeId)
      return <div className="regular-checklist-blocker" key={index}>
        <div className="regular-checklist-blocker-heading">
          <strong>{[blocker.employeeCode || employee?.employeeCode, blocker.employeeName, blocker.message].filter(Boolean).join(' · ')}</strong>
          {correction(blocker.employeeId)}
        </div>
        {affected.length > 0 && <>
          <div>{affected.length} affected {affected.length === 1 ? 'employee' : 'employees'}</div>
          <ul>
            {affected.slice(0, 8).map(row => <li key={row.employeeId}>
              <div><strong>{row.employeeCode} · {row.employeeName}</strong><div>{row.reason}</div></div>
              <strong>{row.unit === 'Days' ? `${row.differenceAmount} days` : formatReconciliationAmount(row.differenceAmount)}</strong>
              {correction(row.employeeId)}
            </li>)}
          </ul>
          {affected.length > 8 && <Button type="link" onClick={onReview}>View all {affected.length} affected employees →</Button>}
        </>}
        {recon?.attributionNote && <div>{recon.attributionNote}</div>}
      </div>
    })}
    {run && blockers.length > 4 && <Button type="link" onClick={onReview}>Review all {blockers.length} issues →</Button>}
  </div>
}

type RunActionHandler = (runId: number, path: PayRunAction, success: string) => Promise<void>

const runActionDetails = {
  submit: { label: 'Lock payroll', labelForWorkflow: 'Lock payroll for approval', className: 'lock-action', event: 'PAYRUN.SUBMIT', success: 'Payroll locked and sent for approval.' },
  approve: { label: 'Approve payroll', labelForWorkflow: 'Approve payroll', className: 'approve-action', event: 'PAYRUN.APPROVED', success: 'Payroll approved.' },
  recall: { label: 'Recall', labelForWorkflow: 'Recall payroll', className: 'secondary recall-action', event: 'PAYRUN.RECALL', success: 'Payroll recalled to draft.' },
}

function renderPayRunActions({ run, diagnostics, user, busy, action, leading, review, lockState }: {
  run: PayRun; diagnostics: PayRunDiagnostics | null; user?: AuthUser; busy: boolean; action: RunActionHandler;
  leading?: ReactNode; review?: boolean; lockState?: 'open' | 'locking' | 'locked'
}) {
  const paths: PayRunAction[] = !review ? ['submit', 'approve'] : run.status === 'Draft' ? ['submit']
    : run.status === 'Pending Approval' ? ['approve', 'recall'] : run.status === 'Approved' ? ['recall'] : []
  const actions = paths.map(path => ({ path, ...runActionDetails[path], reason: payRunActionDisabledReason(path, run, user, diagnostics, busy) }))
    .filter(item => !review || item.path !== 'recall' || !item.reason || busy)
  if (!actions.length && !leading) return null
  const primary = lockState ? actions.find(item => item.path === 'submit') : undefined
  const disabledActions = actions.filter(item => item.reason && !(item === primary && lockState === 'locked'))
  const renderAction = (item: typeof actions[number]) => {
    const large = item === primary
    const locked = large && lockState === 'locked'
    const locking = large && lockState === 'locking'
    const reason = locked ? undefined : item.reason
    return <button key={item.path} type="button" className={large ? 'regular-launch-button' : item.className}
      data-tone={large ? 'completed' : undefined} data-lock-state={large ? lockState : undefined}
      disabled={!!item.reason} aria-busy={locking || undefined} title={reason || undefined}
      aria-describedby={reason ? `pay-run-${run.id}-${item.path}-reason` : undefined}
      onClick={() => { if (!item.reason) void action(run.id, item.path, item.success) }}
      data-mail-event={item.event} data-mail-resource-type="PayRun" data-mail-resource-id={run.id} data-mail-client-id={run.clientId}
      data-mail-action-label={item.labelForWorkflow}>
      {large ? payrollButtonContent(<PayrollLockIcon />, locked ? 'Payroll locked' : locking ? 'Locking payroll…' : item.label,
        locked ? 'Awaiting approval' : locking ? `Run #${run.id}` : `${run.employeeCount.toLocaleString('en-IN')} ${run.employeeCount === 1 ? 'employee' : 'employees'} · Send for approval`) : item.label}
    </button>
  }
  return <div className="pay-run-lifecycle">
    {primary && renderAction(primary)}
    <div className="pay-run-actions">
      {leading}
      {actions.filter(item => item !== primary).map(renderAction)}
    </div>
    {disabledActions.length > 0 && <ul className="pay-run-action-reasons">
      {disabledActions.map(item => <li key={item.path} id={`pay-run-${run.id}-${item.path}-reason`}><strong>{item.label}</strong> · {item.reason}</li>)}
    </ul>}
  </div>
}

const payrollReviewViews = ['Employees', 'Salary breakdown', 'Checks', 'Client billing'] as const

function PayVarianceReason({ employee }: { employee: RunEmployee }) {
  const [first, ...other] = employee.varianceReason?.split('\n').filter(Boolean) ?? []
  if (!first) return <>—</>
  if (!employee.netPayVariance) return <small>{first}</small>
  return <div className="pay-variance-reason">
    <span>{first}</span>
    {other.length === 1 ? <span>{other[0]}</span> : other.length > 1 && (
      <details>
        <summary>{other.length} more changes</summary>
        {other.map((reason, index) => <span key={index}>{reason}</span>)}
      </details>
    )}
  </div>
}

function payrollRegisterColumns(selected: PayRun, review: ReturnType<typeof buildPayrollReviewIssues>, salaryRegisterColumns: Column<RunEmployee>[]) {
  const varianceBadge = (amount: number | undefined, percent: number | undefined, amountAlert = false) => amount == null ? '—'
    : <span className={`variance-badge ${Math.abs(percent ?? 0) >= 10 || amountAlert && Math.abs(amount) >= 5000 ? 'risk' : ''}`}>
      {money(amount)}{percent != null && <small>{percent}%</small>}</span>
  const columns: Column<RunEmployee>[] = [
    { key: 'employeeCode', label: 'Code', width: '110px' },
    { key: 'employeeName', label: 'Employee', width: '190px', render: employee => <>{employee.employeeName}<small>{employee.department || employee.employeeCode}</small></>, exportValue: row => `${row.employeeName} ${row.employeeCode}`.trim() },
    { key: 'workLocationName', label: 'Work Location', width: '180px', wrap: true },
    { key: 'workState', label: 'State', width: '145px', wrap: true },
    ...(review.employeeIssues.size ? [{
      key: 'blockingIssue', label: 'Blocking issue', width: '300px', wrap: true, sortable: false, filterable: false,
      value: (row: RunEmployee) => review.employeeIssues.get(row.employeeId)?.map(issue => `${issue.label}. ${issue.detail}`).join(' ') ?? '',
      render: (row: RunEmployee) => review.employeeIssues.get(row.employeeId)?.map((issue, index) => (
        <span className="payroll-review-employee-issue" key={index}><strong>{issue.label}</strong><span>{issue.detail}</span></span>
      )) ?? '—',
    }] : []),
    { key: 'presentDays', label: 'Present', width: '110px', value: row => row.presentDays, render: row => presentDayText(row.presentDays), exportValue: row => row.presentDays ?? 'Not supplied' },
    { key: 'payableDays', label: 'Payable', width: '95px', value: row => row.payableDays ?? 0 },
    { key: 'leaveBreakdown', label: 'Leave', sortable: false, filterable: false, render: employee => <LeaveChips employee={employee} totalWorkingDays={savedPayrollDays(employee, selected.totalWorkingDays, selected.clientId, selected.payPeriod)} offcycle={selected.runType === 'Off Cycle'} />, exportValue: row => leaveText(row, savedPayrollDays(row, selected.totalWorkingDays, selected.clientId, selected.payPeriod), selected.runType === 'Off Cycle') },
    ...salaryRegisterColumns,
    { key: 'grossPay', label: 'Gross', value: row => row.grossPay, render: row => money(row.grossPay) },
    { key: 'deductions', label: 'Total deductions', value: row => row.statutoryDeductions + row.oneTimeDeductions, render: row => money(row.statutoryDeductions + row.oneTimeDeductions) },
    { key: 'netPay', label: 'Net', value: row => row.netPay, render: row => <strong>{money(row.netPay)}</strong> },
    ...(selected.runType === 'Off Cycle' ? [] : [
      { key: 'previousNetPay', label: 'Previous month net', value: (row: RunEmployee) => row.previousNetPay, render: (row: RunEmployee) => row.previousNetPay == null ? '—' : money(row.previousNetPay) },
      { key: 'netPayVariance', label: 'Variance vs previous month', value: (row: RunEmployee) => row.netPayVariance, render: (row: RunEmployee) => varianceBadge(row.netPayVariance, row.variancePercent, true) },
      { key: 'varianceReason', label: 'Why net pay changed', width: '320px', wrap: true, sortable: false, filterable: false,
        value: (row: RunEmployee) => row.varianceReason, exportValue: (row: RunEmployee) => row.varianceReason?.replaceAll('\n', ' | ') ?? '',
        render: (row: RunEmployee) => <PayVarianceReason employee={row} /> },
      { key: 'previousTwoMonthAverageNetPay', label: 'Prior 2-month net avg', value: (row: RunEmployee) => row.previousTwoMonthAverageNetPay,
        render: (row: RunEmployee) => row.previousTwoMonthAverageNetPay == null ? '—' : <>{money(row.previousTwoMonthAverageNetPay)}{(row.previousNetPay == null || row.previousSecondNetPay == null) && <small>1 saved month</small>}</> },
      { key: 'twoMonthAverageVariance', label: 'Variance vs 2-month avg', value: (row: RunEmployee) => row.twoMonthAverageVariance, render: (row: RunEmployee) => varianceBadge(row.twoMonthAverageVariance, row.twoMonthAverageVariancePercent) }
    ])
  ]
  return columns
}

function PayrollRegister({ run, diagnostics }: { run: PayRun; diagnostics: PayRunDiagnostics | null }) {
  const review = useMemo(() => buildPayrollReviewIssues(run, diagnostics?.payRunId === run.id ? diagnostics : null), [run, diagnostics])
  const salaryColumns = useMemo(() => buildSalaryRegisterColumns(run.employees), [run.employees])
  return <DataTable rows={review.employees} scrollY="42dvh" getRowId={row => row.employeeId} rowLabel="Employees"
    exportFileName={`pay-run-${run.payPeriod}-${run.id}`} columns={payrollRegisterColumns(run, review, salaryColumns)} pageSizeOptions={[10, 25, 50, 100]} />
}

export function PayRunReview(p: {
  selected: PayRun; diagnostics: PayRunDiagnostics | null; busy: boolean; materialVarianceCount: number
  action?: RunActionHandler; onChanged?: () => Promise<void>; actions?: ReactNode
  leading?: ReactNode; notice?: ReactNode; paymentPlan?: ReactNode; showBilling?: boolean
  tools?: (close: () => void) => ReactNode; registerDownload?: (close: () => void) => ReactNode
}) {
  const selected = p.selected
  const session = useAuthSession()
  const diagnostics = p.diagnostics?.payRunId === selected.id ? p.diagnostics : null
  const review = useMemo(() => buildPayrollReviewIssues(selected, diagnostics), [selected, diagnostics])
  const canViewBilling = !!p.showBilling && !!session?.user.isActive && canOpenReport(session.user.permissions, 'Client Billing Report', 'client-billing-report')
  const [toolsOpen, setToolsOpen] = useState(false)
  const closeTools = () => setToolsOpen(false)
  const command = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const header = command.current
    if (!header || typeof ResizeObserver === 'undefined') return
    const updateOffset = () => header.parentElement?.style.setProperty('--review-command-height', `${header.offsetHeight}px`)
    updateOffset()
    const observer = new ResizeObserver(updateOffset)
    observer.observe(header)
    return () => observer.disconnect()
  }, [])
  const [requestedView, setReviewView] = useState<(typeof payrollReviewViews)[number]>('Employees')
  const reviewView = requestedView === 'Client billing' && !canViewBilling ? 'Employees' : requestedView
  const includedEmployees = selected.employees.filter(employee => !employee.isSkipped)
  const presentDays = presentDayTotal(includedEmployees.map(employee => employee.presentDays))
  const payableDays = includedEmployees.reduce((sum, employee) => sum + Number(employee.payableDays || 0), 0)
  const workingDays = selected.runType === 'Off Cycle' ? 0 : includedEmployees.reduce((sum, employee) => sum + savedPayrollDays(employee, selected.totalWorkingDays, selected.clientId, selected.payPeriod), 0)
  const lopDays = Math.max(0, workingDays - payableDays)
  const isHeld = selected.status === 'AwaitingProcessing'
  const isProcessing = processingStatuses.has(selected.status)
  const failureReason = selected.processingError || diagnostics?.exceptions[0]?.message || diagnostics?.validationIssues.find(issue => issue.isBlocking)?.message || diagnostics?.validationIssues[0]?.message || ''
  const changesAllowed = selected.status === 'Draft' && p.onChanged
  const defaultActions = p.action ? renderPayRunActions({ run: selected, diagnostics, user: session?.user, busy: p.busy, action: p.action, review: true }) : null
  const periodDate = new Date(`${selected.payPeriod}-01T00:00:00`)
  const periodLabel = Number.isNaN(periodDate.getTime()) ? selected.payPeriod : periodDate.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })
  const gross = includedEmployees.reduce((sum, row) => sum + row.grossPay + row.oneTimeEarnings, 0)
  const deductions = includedEmployees.reduce((sum, row) => sum + row.statutoryDeductions + row.oneTimeDeductions, 0)
  const issues = useMemo(() => [...new Map([...(diagnostics?.validationIssues ?? []), ...(diagnostics?.exceptions ?? [])]
    .map(issue => [JSON.stringify([issue.employeeId ?? issue.employeeCode, issue.stepName, issue.message, issue.isBlocking]), issue])).values()], [diagnostics])
  const warnings = issues.filter(issue => !issue.isBlocking)
  const profileWarnings = new Map(warnings.filter(issue => issue.issueType === 'MissingPersonalData').map(issue => [issue.employeeId, issue.message]))
  // A step log also summarizes the first few employee warnings. Count each warning once.
  const warningCount = warnings.length + (diagnostics?.stepLogs ?? []).filter(step => step.warning && !step.warning.split(' | ').every(message =>
    warnings.some(issue => issue.stepName === step.stepName && issue.message === message && (step.employeeId == null || issue.employeeId === step.employeeId)))).length
  const passedChecks = diagnostics?.reconciliationResults.filter(row => row.status === 'Passed').length ?? 0
  const checksPassed = !!diagnostics?.reconciliationResults.length && passedChecks === diagnostics.reconciliationResults.length
  const calculated = !isHeld && !isProcessing && selected.status !== 'Failed'
  const componentDetailRows = useMemo(() => reviewView === 'Salary breakdown' ? buildPayrollComponentDetailRows(selected.employees) : [], [selected.employees, reviewView])
  const columns = payrollRegisterColumns(selected, review, [])
  const employeeColumns = columns.filter(column => ['employeeName', 'workLocationName', 'workState', 'blockingIssue', 'presentDays', 'payableDays', 'grossPay', 'deductions', 'netPay', 'previousNetPay', 'netPayVariance', 'varianceReason'].includes(String(column.key)))
    .map(column => {
      if (column.key === 'employeeName') return { ...column, width: '205px', wrap: profileWarnings.size > 0, value: (row: RunEmployee) => `${row.employeeName} ${row.employeeCode}`,
        render: (row: RunEmployee) => <span className="payroll-review-person"><strong>{row.employeeName}</strong><small>{row.employeeCode}{row.isSkipped && ' · Skipped'}</small>
          {profileWarnings.has(row.employeeId) && <small className="payroll-review-variance"><WarningOutlined /> {profileWarnings.get(row.employeeId)}</small>}</span> }
      if (column.key === 'grossPay') return { ...column, label: 'Gross pay', value: (row: RunEmployee) => row.grossPay + row.oneTimeEarnings,
        render: (row: RunEmployee) => money(row.grossPay + row.oneTimeEarnings) }
      if (column.key === 'netPay') return { ...column, label: 'Take-home pay', render: (row: RunEmployee) => <strong className="payroll-review-net">{money(row.netPay)}</strong> }
      return column
    })
  const employeeActions = changesAllowed ? (row: RunEmployee) => (
    <EmployeePayrollRecalculation key={`${selected.id}:${row.employeeId}:${row.detailsJson}`} run={selected} employee={row} disabled={p.busy} onChanged={changesAllowed}
      renderTrigger={(recalculate, recalculateDisabled, addAdjustment) => <DraftPayrollAdjustments run={selected} employee={row} disabled={p.busy} onChanged={changesAllowed}
        renderTrigger={(editAmounts, amountsDisabled) => <Dropdown trigger={['click']} menu={{ items: [
          ...(selected.runType === 'Regular' ? [{ key: 'adjustment', label: 'Add extra pay or recovery', disabled: recalculateDisabled, onClick: addAdjustment }] : []),
          { key: 'recalculate', label: 'Recalculate from saved inputs', disabled: recalculateDisabled, onClick: recalculate },
          { key: 'amounts', label: 'Edit one-time amounts', disabled: amountsDisabled, onClick: editAmounts },
        ] }}><Button size="small" disabled={recalculateDisabled && amountsDisabled}>Correct pay <DownOutlined /></Button></Dropdown>} />}
    />
  ) : undefined
  const checksLabel = review.blockers.length ? `${review.blockers.length} blocking ${review.blockers.length === 1 ? 'issue' : 'issues'}`
    : warningCount ? `${warningCount} ${warningCount === 1 ? 'warning' : 'warnings'} to review`
    : checksPassed ? `${passedChecks} checks passed` : diagnostics ? 'View payroll checks' : 'Checks unavailable'
  return <section className="pay-run-details enterprise-review payroll-review-workspace">
    <div ref={command} className="payroll-review-command">
      <div className="payroll-review-heading">
        <div className="payroll-review-title"><h3>{periodLabel} payroll</h3><span className={`status-chip ${selected.status.toLowerCase().replace(/\s+/g, '-')}`}>{selected.status === 'Pending Approval' ? 'Awaiting approval' : selected.status === 'AwaitingProcessing' ? 'Ready to calculate' : selected.status}</span></div>
        <p>{selected.clientName} <span aria-hidden="true">·</span> Run #{selected.id}{selected.runType === 'Off Cycle' && ' · Off-cycle'}</p>
      </div>
      <div className="payroll-review-commands">
        {p.leading}
        {p.actions === undefined ? defaultActions : p.actions}
        {p.actions === undefined && (p.tools || p.registerDownload || changesAllowed) && <Popover placement="bottomRight" trigger="click"
          open={toolsOpen} onOpenChange={setToolsOpen}
          content={<div className="payroll-review-tools">
            {p.tools?.(closeTools)}
            {p.registerDownload?.(closeTools)}
            {changesAllowed && <DraftEmployerCosts key={selected.id} run={selected} onReview={closeTools} onChanged={changesAllowed} />}
          </div>}><Button icon={<MoreOutlined />}>More actions</Button></Popover>}
      </div>
    </div>
    {p.notice}
    {review.blockers.length > 0 && <Alert className="payroll-review-blockers" type="error" showIcon
      message={`Payroll needs attention${review.employeeIssues.size ? ` · ${review.employeeIssues.size} affected ${review.employeeIssues.size === 1 ? 'employee' : 'employees'}` : ''}`}
      action={<Button size="small" onClick={() => setReviewView(review.employeeIssues.size ? 'Employees' : 'Checks')}>Review issues</Button>}
      description={<>
        {review.runIssues.slice(0, 3).map((issue, index) => <div className="payroll-review-blocker" key={index}>
          <strong>{issue.message}</strong>
          {issue.reconciliation?.attributionNote && <div>{issue.reconciliation.attributionNote}</div>}
        </div>)}
        <p>{review.employeeIssues.size > 0 ? 'Affected employees are marked at the top of the table. ' : ''}
          {selected.status === 'Draft' ? 'Resolve these issues before locking payroll.' : selected.status === 'Pending Approval' ? 'Resolve these issues before approving payroll.' : ''}
        </p>
      </>}
    />}
    {isProcessing && <Alert type="info" showIcon message="Payroll is calculating" description="This review will refresh when the calculation finishes." />}
    {selected.status === 'Failed' && <Alert type="error" showIcon message="Payroll calculation failed" description={failureReason || 'Open Checks for the saved calculation details.'} />}
    <div className="payroll-review-metrics">
      <div className="payroll-review-metric payroll-review-metric-main"><span><WalletOutlined /> Take-home pay</span><strong>{calculated ? money(selected.netPay) : '—'}</strong><small>Total payable to employees</small></div>
      <div className="payroll-review-metric"><span><AuditOutlined /> Gross pay</span><strong>{calculated ? money(gross) : '—'}</strong><small>Before employee deductions</small></div>
      <div className="payroll-review-metric"><span><span className="payroll-review-minus" aria-hidden="true">−</span> Deductions</span><strong>{calculated ? money(deductions) : '—'}</strong><small>Total deducted from pay</small></div>
      <div className="payroll-review-metric"><span><TeamOutlined /> Employees</span><strong>{selected.employeeCount.toLocaleString('en-IN')}</strong><small>Included in this run</small></div>
    </div>
    <div className="payroll-review-facts">
      {selected.runType === 'Off Cycle' ? <span>Off-cycle payroll</span> : <span><CalendarOutlined /> {calculated ? <><b>{payableDays.toLocaleString('en-IN')}</b> payable · {presentDayText(presentDays)} present · {lopDays.toLocaleString('en-IN')} unpaid days</> : 'Attendance totals appear after calculation'}</span>}
      <span>Payroll cost <b>{calculated ? money(selected.payrollCost) : '—'}</b></span>
      {p.materialVarianceCount > 0 && <span className="payroll-review-variance">{p.materialVarianceCount} {p.materialVarianceCount === 1 ? 'pay change' : 'pay changes'} to review</span>}
      <button type="button" className={`payroll-review-check-link${checksPassed && !warningCount && !review.blockers.length ? ' is-clear' : ''}`} onClick={() => setReviewView('Checks')}>{review.blockers.length || warningCount || !checksPassed ? <AuditOutlined /> : <CheckCircleOutlined />} {checksLabel}</button>
    </div>
    {p.paymentPlan}
    <div className="payroll-review-panel">
      <PageTabs items={canViewBilling ? payrollReviewViews : payrollReviewViews.filter(view => view !== 'Client billing')} value={reviewView} onChange={setReviewView} label="Payroll review sections" className="payroll-review-tabs" />
      {reviewView === 'Employees' && <div className="pay-run-table">
      <DataTable key={`${selected.id}:${review.employeeIssues.size > 0}`} rows={review.employees} getRowId={row => row.employeeId} rowLabel="Employees"
        rowClassName={row => review.employeeIssues.has(row.employeeId) ? 'payroll-review-blocking-row' : row.isSkipped ? 'skipped' : ''}
        emptyText={isHeld ? 'Selected draft awaits explicit processing review.' : isProcessing ? 'Payroll is queued or processing.' : 'No employees in this run.'}
        exportFileName={`pay-run-summary-${selected.payPeriod}`} columns={employeeColumns} actionsWidth={136} actions={employeeActions} pageSizeOptions={[10, 25, 50, 100]} />
      </div>}
      {reviewView === 'Salary breakdown' && <div className="pay-run-table component-detail-table">
      <DataTable rows={componentDetailRows} rowLabel="Salary components" getRowId={row => row.id}
        emptyText={isProcessing ? 'Payroll is queued or processing.' : 'No payroll component lines found.'}
        exportFileName={`pay-run-components-${selected.payPeriod}`} columns={componentDetailColumns} pageSizeOptions={[25, 50, 100, 200]} />
      <details className="payroll-review-detail">
        <summary>Full payroll register and month-to-month comparison</summary>
        <PayrollRegister run={selected} diagnostics={diagnostics} />
      </details>
      </div>}
      {reviewView === 'Client billing' && canViewBilling && <PayRunBillingTable key={`${selected.clientId}:${selected.payPeriod}:${selected.id}:${selected.status}`} run={selected} />}
      {reviewView === 'Checks' && <DiagnosticsPanel diagnostics={diagnostics} issues={issues} payPeriod={selected.payPeriod} />}
    </div>
  </section>
}

function DiagnosticsPanel({ diagnostics, issues, payPeriod }: { diagnostics: PayRunDiagnostics | null; issues: PayRunDiagnostics['validationIssues']; payPeriod: string }) {
  if (!diagnostics) return <p className="payroll-review-empty">Payroll checks are unavailable. Refresh this run if calculation has finished.</p>
  const stepIssues = diagnostics.stepLogs.filter(row => row.errorMessage || row.warning || ['failed', 'error'].includes(row.status.toLowerCase()))
  const failedRecon = diagnostics.reconciliationResults.filter(row => row.status !== 'Passed')
  const validationRows = [...issues].sort((a, b) => Number(b.isBlocking) - Number(a.isBlocking))
  const traceRows = diagnostics.calculationTraces.slice(0, 100)
  return <section className="payroll-review-checks">
    {validationRows.length > 0 && <details className="payroll-review-detail" open>
    <summary>Payroll warnings and exceptions · {validationRows.length}</summary>
    <DataTable rows={validationRows} getRowId={row => `${row.id}:${row.severity}:${row.stepName}:${row.message}`} exportFileName={`validation-${payPeriod}`} pageSizeOptions={[5, 10, 25]} columns={[
      { key: 'severity', label: 'Severity' },
      { key: 'employeeCode', label: 'Employee' },
      { key: 'stepName', label: 'Step' },
      { key: 'message', label: 'What needs review', wrap: true },
      { key: 'isBlocking', label: 'Stops approval', render: row => row.isBlocking ? 'Yes' : 'No', exportValue: row => row.isBlocking ? 'Yes' : 'No' }
    ]} /></details>}
    <details className="payroll-review-detail" open={failedRecon.length > 0}>
    <summary>Totals and attendance checks · {diagnostics.reconciliationResults.length - failedRecon.length} of {diagnostics.reconciliationResults.length} passed</summary>
    <p>A difference of zero means the check matched. For attendance, zero means no rows had payable days outside the allowed range.</p>
    <DataTable rows={diagnostics.reconciliationResults} getRowId={row => row.id} emptyText="No totals checks were recorded." exportFileName={`reconciliation-${payPeriod}`} pageSizeOptions={[5, 10, 25]} columns={[
    { key: 'status', label: 'Status', render: row => <span className={`status-chip ${row.status.toLowerCase()}`}>{row.status}</span>, exportValue: row => row.status },
    { key: 'checkName', label: 'What was checked', wrap: true, render: row => row.checkName === 'Attendance payable days within period' ? 'Rows with payable days outside the allowed range' : row.checkName },
    { key: 'expectedAmount', label: 'Expected', value: row => row.expectedAmount, render: row => formatReconciliationAmount(row.expectedAmount, row.checkName) },
    { key: 'actualAmount', label: 'Found', value: row => row.actualAmount, render: row => formatReconciliationAmount(row.actualAmount, row.checkName) },
    { key: 'differenceAmount', label: 'Difference', value: row => row.differenceAmount, render: row => formatReconciliationAmount(row.differenceAmount, row.checkName) }
    ]} /></details>
    <details className="payroll-review-detail" open={stepIssues.length > 0}>
    <summary>Calculation details{stepIssues.length > 0 && ` · ${stepIssues.length} steps to review`}</summary>
    <p>{diagnostics.stepLogs.length} system steps were recorded for this run. The table shows how sample payroll amounts were calculated. A multiplier of ×1 leaves the starting amount as it is.</p>
    {stepIssues.length > 0 && <ul>{stepIssues.map(step => <li key={step.id}><b>{step.stepName}</b> · {step.errorMessage || step.warning || step.status}</li>)}</ul>}
    <DataTable rows={traceRows} getRowId={row => row.id} emptyText="No calculation sample was recorded." exportFileName={`calculation-trace-${payPeriod}`} pageSizeOptions={[10, 25, 50]} columns={[
    { key: 'employeeCode', label: 'Employee' },
    { key: 'componentCode', label: 'Component', render: row => <>{row.componentName}<small>{row.componentCode}</small></>, exportValue: row => `${row.componentCode} ${row.componentName}` },
    { key: 'formulaUsed', label: 'Calculation rule', wrap: true },
    { key: 'baseAmount', label: 'Starting amount', value: row => row.baseAmount, render: row => money(row.baseAmount) },
    { key: 'factor', label: 'Multiplier', render: row => <span title={row.factor === 1 ? 'Full starting amount' : undefined}>×{row.factor}</span> },
    { key: 'calculatedAmount', label: 'Result', value: row => row.calculatedAmount, render: row => money(row.calculatedAmount) }
    ]} /></details>
  </section>
}

function isAdjustmentComponent(component: Component) {
  return component.active && ['Earning', 'Deduction', 'Reimbursement', 'Benefit', 'Correction'].includes(component.category)
}

function buildSalaryRegisterColumns(rows: RunEmployee[]): Column<RunEmployee>[] {
  const components = new Map<string, { code: string; label: string; category: string; order: number }>()
  rows.forEach(row => salaryLines(row).forEach((line, index) => {
    const code = lineCode(line)
    const category = lineCategory(line)
    if (!code || category === 'Summary') return
    const label = lineName(line) || code
    const key = `${category}:${code}`
    if (!components.has(key)) components.set(key, { code, label: `${componentPrefix(category)} ${label}`, category, order: index })
  }))
  return Array.from(components.values())
    .sort((a, b) => componentGroupOrder(a.category) - componentGroupOrder(b.category) || a.order - b.order || a.label.localeCompare(b.label))
    .map(component => ({
      key: `component_${component.category}_${component.code}`,
      label: component.label,
      value: row => componentAmount(row, component.code, component.category),
      render: row => money(componentAmount(row, component.code, component.category)),
      exportValue: row => componentAmount(row, component.code, component.category),
      width: '140px'
    }))
}

type PayrollComponentDetailRow = { workLocationName: string; workState: string; id: string; employeeCode: string; employeeName: string; department: string; category: string; componentRole: string; statutoryType: string; componentCode: string; componentName: string; monthlyRate: number; amount: number; proRata: string }

const componentDetailColumns: Column<PayrollComponentDetailRow>[] = [
  { key: 'employeeCode', label: 'Code', width: '110px' },
  { key: 'employeeName', label: 'Employee', width: '190px', render: row => <>{row.employeeName}<small>{row.department || row.employeeCode}</small></>, exportValue: row => `${row.employeeName} ${row.employeeCode}`.trim() },
  { key: 'workLocationName', label: 'Work Location', width: '180px', wrap: true },
  { key: 'workState', label: 'State', width: '145px', wrap: true },
  { key: 'category', label: 'Category', width: '130px' },
  { key: 'componentRole', label: 'Role', width: '170px' },
  { key: 'statutoryType', label: 'Statutory', width: '150px', render: row => row.statutoryType && row.statutoryType !== 'None' ? row.statutoryType : '-', exportValue: row => row.statutoryType },
  { key: 'componentCode', label: 'Component code', width: '140px' },
  { key: 'componentName', label: 'Component', width: '220px' },
  { key: 'monthlyRate', label: 'Monthly rate', width: '130px', value: row => row.monthlyRate, render: row => money(row.monthlyRate) },
  { key: 'amount', label: 'Amount', width: '130px', value: row => row.amount, render: row => money(row.amount) },
  { key: 'proRata', label: 'Pro-rata', width: '110px' }
]

function buildPayrollComponentDetailRows(rows: RunEmployee[]): PayrollComponentDetailRow[] {
  return rows.flatMap(employee => salaryLines(employee)
    .map((line, index) => {
      const category = lineCategory(line)
      const code = lineCode(line)
      if (!code || category === 'Summary') return null
      return {
        id: `${employee.employeeId}-${index}-${category}-${code}`,
        employeeCode: employee.employeeCode,
        employeeName: employee.employeeName,
        department: employee.department,
        workLocationName: employee.workLocationName ?? '', workState: employee.workState ?? '',
        category,
        componentRole: lineRole(line),
        statutoryType: lineStatutoryType(line),
        componentCode: code,
        componentName: lineName(line) || code,
        monthlyRate: lineMonthlyAmount(line),
        amount: lineAmount(line),
        proRata: lineProRata(line) ? 'Yes' : 'No'
      }
    })
    .filter((row): row is PayrollComponentDetailRow => row !== null))
}

function salaryLines(employee: RunEmployee): PayRunSalaryLine[] {
  if (!employee.detailsJson) return []
  try {
    const parsed = JSON.parse(employee.detailsJson)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function componentAmount(employee: RunEmployee, code: string, category: string) {
  return salaryLines(employee).filter(line => lineCode(line) === code && lineCategory(line) === category).reduce((sum, line) => sum + lineAmount(line), 0)
}

function lineCode(line: PayRunSalaryLine) {
  return String(line.id ?? line.Id ?? '').trim()
}

function lineName(line: PayRunSalaryLine) {
  return String(line.name ?? line.Name ?? '').trim()
}

function lineCategory(line: PayRunSalaryLine) {
  return String(line.category ?? line.Category ?? '').trim()
}

function lineRole(line: PayRunSalaryLine) {
  return String(line.componentRole ?? line.ComponentRole ?? '').trim()
}

function lineStatutoryType(line: PayRunSalaryLine) {
  return String(line.statutoryType ?? line.StatutoryType ?? 'None').trim() || 'None'
}

function lineMonthlyAmount(line: PayRunSalaryLine) {
  return Number(line.monthlyAmount ?? line.MonthlyAmount ?? 0)
}

function lineAmount(line: PayRunSalaryLine) {
  return Number(line.amount ?? line.Amount ?? 0)
}

function lineProRata(line: PayRunSalaryLine) {
  return Boolean(line.proRata ?? line.ProRata)
}

function componentPrefix(category: string) {
  if (['Deduction', 'Recovery'].includes(category)) return 'D:'
  if (category === 'Reimbursement') return 'R:'
  if (category === 'Benefit') return 'B:'
  if (category === 'Correction') return 'C:'
  return 'E:'
}

function componentGroupOrder(category: string) {
  if (['Earning', 'Benefit', 'Reimbursement'].includes(category)) return 1
  if (['Deduction', 'Recovery'].includes(category)) return 2
  return 3
}

function LeaveChips(p: { employee: RunEmployee; totalWorkingDays: number; offcycle: boolean }) {
  const items = leaveItems(p.employee, p.totalWorkingDays, p.offcycle)
  return <span className="leave-chip-list">{items.length ? items.map(item => <span className={`leave-chip ${item.type.toLowerCase()}`} title={item.name} key={item.code}>{item.code} {item.days}d</span>) : <small>No leave</small>}</span>
}

function leaveItems(employee: RunEmployee, totalWorkingDays: number, offcycle: boolean) {
  const rows = employee.leaveBreakdown ?? []
  if (rows.length || offcycle || employee.isSkipped) return rows
  const lop = Math.max(0, totalWorkingDays - Number(employee.payableDays || 0))
  return lop ? [{ code: 'LOP', name: 'Loss of Pay', type: 'Unpaid', days: lop, payableDays: 0 }] : []
}

function leaveText(employee: RunEmployee, totalWorkingDays: number, offcycle: boolean) {
  return leaveItems(employee, totalWorkingDays, offcycle).map(item => `${item.code} ${item.days}d`).join(', ')
}

function isDeductionAdjustment(adjustment: PayrollAdjustment) {
  return ['Deduction', 'Recovery'].includes(adjustment.adjustmentType)
}
