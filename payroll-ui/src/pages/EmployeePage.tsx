import { clientChoice } from '../components/ClientOption'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import { ArtworkSymbols } from '../components/layout/ModuleArtwork'
import { useWindowsMode } from '../theme/workspaceMode'
import { canUseGlobalMailbox } from '../utils/mailboxAccess'
import { usePayrollAgenticPage, usePayrollNativeTool, usePayrollNativeState } from '../components/agentic/PayrollAgenticBridge'
import { isGlobalSuperAdmin, isSelectedClientUser, isUnrestrictedClientAdmin } from '../utils/clientAccess'
import EmployeeResignationAction from '../components/EmployeeResignationAction'
import EmployeeBulkSelectionAction, { type EmployeeBulkSelectionKind } from '../components/EmployeeBulkSelectionAction'
import EmployeeRosterReconciliation from '../components/EmployeeRosterReconciliation'
import EmployeeLifecycleDialog from '../components/EmployeeLifecycleDialog'
import EmptySalarySetupCleanup from '../components/EmptySalarySetupCleanup'
import EmployeeBasicPayHistoryPreview from '../components/EmployeeBasicPayHistoryPreview'
import { saveSalaryProfile } from '../services/settingsService'
import EmployeePfApplicability, { canChangeEmployeePf, EmployeePfCapping, isPfDeduction, readEmployeeDeductions, readEmployeePfApplicability } from '../components/EmployeePfApplicability'
import { safeJsonObject } from '../shared/json'
import { isEsicComponent } from '../utils/salaryComponentConfig'
import { salaryValidationInputs } from '../utils/salaryTemplateFormulaValidation'
import { salaryRuleExpression, templatePfCapping } from '../utils/salaryTemplateInput'
import EmployeeMailConversation from '../components/EmployeeMailConversation'
import DirectoryPasswordDialog from '../components/DirectoryPasswordDialog'
import EmployeeDetailsDrawer from '../components/EmployeeDetailsDrawer'
import { EmployeeProRata } from '../components/EmployeeProRata'
import { employeeProration, withProRataChange } from '../utils/employeeProRata'
import SalaryProfileDrawer from '../components/SalaryProfileDrawer'
import AttendancePolicyProfile from '../components/AttendancePolicyProfile'
import { EmployeeMasterPhoto, ReportingManagerPhoto } from '../components/EmployeeProfilePhoto'
import TalentAcquisitionEmployeeImport from '../components/TalentAcquisitionEmployeeImport'
import '../components/EmployeeResignation.css'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { buildEmployeeOrgHierarchy, employeeOrgManagerName, orgTeamsAtLocation, orgWorkLocationOptions, type OrgBranch } from '../utils/employeeOrgHierarchy'
import { useEmployeeProfileCompletion } from '../components/EmployeeProfileCompletionControls'
import EmployeeMissingInformation, { createEmployeeDocumentCheck } from '../components/EmployeeMissingInformation'
import { useLocation, useSearchParams } from 'react-router-dom'
import { Alert, Button, Checkbox, Drawer, Dropdown, Grid, Modal, Segmented, Select, Space, Spin, Tabs, Tag } from 'antd'
import type { TableRowSelection } from 'antd/es/table/interface'
import RecruitmentRecordList from '../components/RecruitmentRecordList'
import { PageHeaderPortal } from '../components/layout/AppPageHeader'
import { RecruitmentViewContext, useSessionPreference, type RecruitmentView } from '../hooks/useRecruitmentPreferences'
import { matchesWorkforce, workforceFields, workforceValue } from '../utils/employeeWorkforce'
import './EmployeeWorkspace.css'
import { AimOutlined, ApartmentOutlined, CalendarOutlined, DownOutlined, IdcardOutlined, MailOutlined, NodeIndexOutlined, WalletOutlined, ZoomInOutlined, ZoomOutOutlined } from '@ant-design/icons'
import { Chk, F, Sel } from '../components/FormPrimitives'
import BulkUploadPreviewModal, { emptyBulkUploadPreview, type BulkUploadPreviewColumnMeta, type BulkUploadPreviewSheet, type BulkUploadPreviewState } from '../components/BulkUploadPreviewModal'
import EmployeeImportJobProgress, { type TrackedEmployeeJob } from '../components/EmployeeImportJobProgress'
import type { BulkUploadSummary } from '../components/BulkUploadProgressModal'
import DataTable, { type Column } from '../components/DataTable'
import SearchSelect, { selectOptions } from '../components/SearchSelect'
import PayrollScopeSelect, { type PayrollScopeOption } from '../components/PayrollScopeSelect'
import { employeeClientOptions } from '../utils/employeeClientOptions'
import { useToast } from '../components/ToastProvider'
import { employee0, setup0 } from '../data/payrollDefaults'
import { getEmployeeDirectoryClients, getEmployeeDirectoryResult, type EmployeeDirectoryClient } from '../services/payrollService'
import { notifyEmployeeMasterSaved, onEmployeeMasterSaved } from '../services/employeeMasterChanges'
import { getDropdowns, getEmployeeInfotypes, getEmployeeManagerUsers, getSetup, getWorkLocations, getWorkLocationsResult, preflightEmployeeImport, processEmployeeAction, saveEmployee as persistEmployee, setEmployeeActiveStatus, updateEmployeeCode, startEmployeeImport, type EmployeeImportDecision, type EmployeeImportPreflight } from '../services/settingsService'
import type { Client, Component, Drop, Employee, EmployeeActionRequest, EmployeeInfotypeRecord, EmployeePaymentDetails, EmployeePersonalDetails, Setup, Structure, WorkLocation, WorkflowApprover } from '../types/payroll'
import { calculateSalaryDetails, calculateSalaryJson, calculateSalaryTotals, canOverrideSalaryComponent, hasDailyRateComponents, money } from '../utils/salary'
import { usesEmployeeCategoryFormula } from '../utils/employeeSkillFormula'
import SalaryFieldHelp from '../components/SalaryFieldHelp'
import { parseImportPreviewSheets, validateImportPreview, type ImportPreviewData, type ImportPreviewIssue, type ImportPreviewRules, type ImportPreviewSheet } from '../utils/importPreview'
import { normalizeEmployeeImportDate } from '../utils/employeeImportDate'
import { buildXlsxBlob } from '../utils/xlsx'
import { safeJsonRecord } from '../shared/json'
import EmployeeAttachmentPanel from '../components/EmployeeAttachmentPanel'
import EmployeeDynamicFields from '../components/EmployeeDynamicFields'
import EntityAttachmentPanel from '../components/EntityAttachmentPanel'
import SmartBulkUploadMapper from '../components/SmartBulkUploadMapper'
import { canConfirmNewEmployeeFromHints, employeeCodeColumn, employeeCodeHintsForRow, employeeCodeSuggestionUsed, employeeDraftPrefix, type EmployeeCodeHintSnapshot } from '../utils/employeePreviewCodes'
import EmployeePreviewCodes, { EmployeePreviewCodeCandidates } from '../components/EmployeePreviewCodes'
import EmployeeImportChecks from '../components/EmployeeImportChecks'
import EmployeeImportReviewModal from '../components/EmployeeImportReviewModal'
import BulkMasterResolution from '../components/BulkMasterResolution'
import ImportReportingManagers from '../components/ImportReportingManagers'
import { groupImportManagers } from '../utils/importReportingManagers'
import { applyMasterDecisions, type MasterDecisions, type MasterReview } from '../utils/bulkMasterResolution'
import EmployeeBulkSalaryAssignmentModal, { type SalaryAssignmentRequest, type SalaryAssignmentReview } from '../components/EmployeeBulkSalaryAssignmentModal'
import EmployeeBulkSalaryComponents from '../components/EmployeeBulkSalaryComponents'
import { reviewedEmployeeSalaryInputs, salaryInputPreviewComparisons } from '../utils/employeeSalaryImportReview'
import RecruitmentFormBuilder from '../components/RecruitmentFormBuilder'
import { emptyEmployeeFields, getEmployeeFields, employeeImportDefinition, exportCompleteEmployees, type EmployeeFieldExchange } from '../utils/employeeFields'
import { buildEmployeeTemplateDownload, completeEmployeeWorkbookFields, defaultSkillCategories, prepareEmployeeDeactivations, prepareEmployeeTemplateUpload, stripEmployeeCalculatedColumns } from '../utils/employeeTemplateDownload'
import { employeeWorkbookReferences } from '../utils/employeeWorkbookDocuments'
import EmployeeBulkWorkbookModal, { BulkWorkbookModal } from '../components/EmployeeBulkWorkbookModal'
import { checkPayrollReviewUpload, payrollReviewEmployees } from '../utils/payrollReviewEmployees'
import { clientExportLabel } from '../utils/clientExportName'
import { preferredSalaryTemplate as preferredClientSalaryTemplate } from '../utils/salaryTemplateContext'
import { filterEmployeeSummaryRows, inferEmployeeCodeDigits, nextEmployeeCodePreview, type BulkImportOperation, type PreparedBulkImport } from '../utils/smartBulkImport'
import { getEmployeeActivity360 } from '../services/recruitmentTalentService'
import type { PersonActivityEvent } from '../types/payroll'
import '../components/Employee360.css'
import '../TemplateDesigner.css'
import './EmployeeWorkspace.css'
import { useAuthSession } from '../components/AuthGate'
import { createEmployeePageLoader } from '../utils/employeePageLoading'
import { consumeEmployeeEmailEditLink, employeeEmailEditTarget } from '../utils/employeeEmailEditLink'
import { assignedEmployeeSalaryTemplate, currentSalaryTemplateId, currentSalaryTemplateLabel, employeeSalaryAssignmentKey, employeeSalaryTemplates, usesEmployeeTemplateInputs } from '../utils/employeeSalaryTemplate'
import { normalizeEmployeeImportPreflight } from '../utils/employeeImportReview'
import { clearEmployeeConflictCells, downloadEmployeeIssues, downloadEmployeeIssueRows, includeEmployeePreviewIssues } from '../utils/employeeImportIssues'
import { prepareEmployeeSalaryAssignment } from '../services/employeeSalaryAssignmentService'
import { employeeSalaryImportIssues, employeeSalaryInputFields } from '../utils/employeeSalaryImport'
import { employeeSalaryPeriodAmount, employeeSalaryUnitAmount, normalizeEmployeeSalaryAmount, resolveEmployeeCtc } from '../utils/employeeCtc'
import { buildEmployeePayrollDataWorkbook, prepareEmployeePayrollDataUpload } from '../utils/employeePayrollDataWorkbook'
import { loadEmployeeSalaryInputsContext } from '../services/employeeSalaryInputsService'
import { calendarDaysForSimulation } from '../utils/employeePresentSimulation'
import { isMonthlySplitOutput } from '../utils/locationSimulation'
import { MonthlySplitSummary } from '../components/MonthlySplitSummary'
import { simulateBasicPay, type SimulationResult } from '../services/payrollCalculationService'

const employeeInfotypes = [
  { code: '0000', name: 'Actions' },
  { code: '0001', name: 'Organizational Assignment' },
  { code: '0002', name: 'Personal Data' },
  { code: '0006', name: 'Addresses' },
  { code: '0008', name: 'Basic Pay' },
  { code: '0009', name: 'Bank Details' },
  { code: 'DOCS', name: 'Documents' },
  { code: '360', name: 'Employee 360 Activity' }
] as const
type EmployeeInfotypeCode = typeof employeeInfotypes[number]['code']
type EmployeeEditorReferences = { setup: Setup; dropdowns: Drop[]; managers: WorkflowApprover[]; locations: WorkLocation[] }
type ScopedEmployeeRead = { clientId: number; result: Awaited<ReturnType<typeof getEmployeeDirectoryResult>> }
type EmployeeDirectoryReads = { clients: EmployeeDirectoryClient[]; employees: ScopedEmployeeRead | null; locations: WorkLocation[] }
type LoadedEmployeeDirectory = { scope: string; clientId: number; rows: Employee[]; error: string }
const noClients: EmployeeDirectoryClient[] = []
const noEmployees: Employee[] = []
const personal0 = employee0.personalDetails
const payment0 = employee0.paymentDetails

export type EmployeePageView = 'master' | 'org'

type EmployeeReviewDraft = BulkUploadPreviewState & { masters?: { approvals: string[]; exported: number } }
type EmployeeReviewContext = {
  file: File; clientId: number; operation: BulkImportOperation; mappedSalaryImport: boolean
  review: EmployeeImportPreflight; draft?: EmployeeReviewDraft; sessionKey?: string; showExceptions?: boolean
}

export default function EmployeePage({ view = 'master' }: { view?: EmployeePageView }) {
  const assistant = usePayrollNativeTool()
  const assistantAction = useRef('')
  const notify = useToast()
  const session = useAuthSession()
  const canRemoveTestPayroll = !!session?.user.isActive && !session.user.mustChangePassword && isUnrestrictedClientAdmin(session.user)
    && session.user.roles.some(role => role.toLowerCase() === 'super_admin')
    && ['employees.manage', 'payroll.approve', 'payroll.payments'].every(permission => session.user.permissions.includes(permission))
  const scopedClientId = Number(session?.user.clientId || 0)
  const clientScoped = isSelectedClientUser(session?.user) || (scopedClientId > 0 && !session?.user.permissions.includes('security.manage'))
  const dataScope = `${session?.user.id || 0}:${session?.user.clientAccessMode || ''}:${scopedClientId}:${clientScoped}:${session?.user.assignedClientIds?.join(',') || ''}`
  const currentDataScope = useRef(dataScope); currentDataScope.current = dataScope
  const pageReads = useRef<{ scope: string; loader: ReturnType<typeof createEmployeePageLoader<EmployeeDirectoryReads, EmployeeEditorReferences>> } | null>(null)
  const locationRead = useRef<{ scope: string; promise: Promise<WorkLocation[]> } | null>(null)
  const employeeRead = useRef<AbortController | null>(null)
  const editorGeneration = useRef(0)
  const [clientDirectory, setClientDirectory] = useState<{ scope: string; rows: EmployeeDirectoryClient[] } | null>(null)
  const clients = clientDirectory?.scope === dataScope ? clientDirectory.rows : noClients
  const [locations, setLocations] = useState<WorkLocation[]>([]), [drops, setDrops] = useState<Drop[]>([]), [setup, setSetup] = useState<Setup>(setup0), [managerUsers, setManagerUsers] = useState<WorkflowApprover[]>([])
  const [directory, setDirectory] = useState<LoadedEmployeeDirectory | null>(null)
  const [employee, setEmployee] = useState(employee0), [employeeInfotype, setEmployeeInfotype] = useState<EmployeeInfotypeCode>('0001')
  const editorRosterTemplate = useRef('')
  const [savedEmployee, setSavedEmployee] = useState<Employee | null>(null)
  const [savingEmployee, setSavingEmployee] = useState(false)
  const [saveError, setSaveError] = useState('')
  const saveInFlight = useRef(false)
  const editedCode = !!savedEmployee && savedEmployee.employeeCode !== employee.employeeCode
  const editKind = useMemo(() => {
    if (!savedEmployee || savedEmployee === employee) return 'none'
    if (JSON.stringify({ ...employee, employeeCode: savedEmployee.employeeCode }) !== JSON.stringify(savedEmployee)) return 'details'
    return editedCode ? 'code' : 'none'
  }, [employee, savedEmployee, editedCode])
  const [salaryOverrides, setSalaryOverrides] = useState<Record<string, string>>({})
  const [infotypes, setInfotypes] = useState<EmployeeInfotypeRecord[]>([])
  const [changeReason, setChangeReason] = useState('')
  const [modalOpen, setModalOpen] = useState(false)
  const openedEditorLink = useRef('')
  const [deleteTarget, setDeleteTarget] = useState<Employee | null>(null)
  const [resignTarget, setResignTarget] = useState<Employee | null>(null)
  const [documentRevision, setDocumentRevision] = useState(0)
  const [fieldClient, setFieldClient] = useState(0)
  const [fieldExchange, setFieldExchange] = useState<EmployeeFieldExchange>(emptyEmployeeFields)
  const [fieldError, setFieldError] = useState('')
  const [searchParams, setSearchParams] = useSearchParams()
  const route = useLocation()
  const fromDashboard = !assistant && searchParams.get('source') === 'workforce'
  const fromPayroll = !assistant && searchParams.get('source') === 'payroll-review'
  const linkedEmployeeId = !assistant && Number(searchParams.get('employeeId')) > 0 ? Number(searchParams.get('employeeId')) : 0
  const fromEmployeeLinks = linkedEmployeeId > 0 && !fromDashboard
  const linkedRelation = searchParams.get('employeeLink') || ''
  const linkedManagerUserIds = new Set((searchParams.get('managerUserIds') || '').split(',').map(Number).filter(id => id > 0))
  const [savedClient, setClientFilter] = useSessionPreference((assistant ? 'employees.assistant:' : 'employees.ui:') + session?.user.id + ':client', 0)
  const linkedClientId = Number(searchParams.get('clientId') || 0)
  const requestedClientId = searchParams.has('clientId') || fromDashboard || fromEmployeeLinks ? linkedClientId : savedClient
  const clientFilter = clientScoped ? scopedClientId : assistant?.clientId || (clients.some(client => client.id === requestedClientId) ? requestedClientId : 0)
  useEffect(() => {
    if (!assistant && !fromDashboard && linkedClientId > 0 && linkedClientId === clientFilter) setClientFilter(linkedClientId)
  }, [assistant, fromDashboard, linkedClientId, clientFilter, setClientFilter])
  const currentClientFilter = useRef(clientFilter); currentClientFilter.current = clientFilter
  const currentDirectory = directory?.scope === dataScope && directory.clientId === clientFilter ? directory : null
  const employees = currentDirectory?.rows ?? noEmployees
  const rosterRef = useRef(employees); rosterRef.current = employees
  const directoryLoaded = currentDirectory !== null
  const directoryError = currentDirectory?.error ?? ''
  useEffect(() => { setDeleteTarget(null); setResignTarget(null) }, [dataScope, clientFilter])
  useEffect(() => {
    let active = true; setFieldExchange(emptyEmployeeFields); setFieldError('')
    if (clientFilter) void getEmployeeFields(clientFilter).then(data => { if (active) setFieldExchange(data) }).catch(error => { if (active) setFieldError(error.message) })
    return () => { active = false }
  }, [clientFilter, documentRevision])
  const bulkDefinition = useMemo(() => employeeImportDefinition(fieldExchange), [fieldExchange])
  const exportEmployees = async (rows: Employee[]) => {
    if (!clientFilter) { notify('Select a client before exporting complete employee data.', 'warning'); return }
    if (!rows.length) { await downloadTemplate('insert'); return }
    try {
      const refs = await editorReferences()
      if (!refs || currentClientFilter.current !== clientFilter) return
      const exchange = await getEmployeeFields(clientFilter)
      if (currentClientFilter.current !== clientFilter || currentDataScope.current !== dataScope) return
      exportCompleteEmployees(rows, exchange, refs.locations, refs.managers, refs.setup.salaryStructures, refs.setup.salaryComponents)
    }
    catch (error) { notify(error instanceof Error ? error.message : 'Employee export failed.', 'error') }
  }
  const [uploadError, setUploadError] = useState<BulkUploadSummary>()
  const submittingImport = useRef(false)
  const [trackedJob, setTrackedJob] = useState<TrackedEmployeeJob>()
  const [jobOpen, setJobOpen] = useState(false)
  const visibleJob = trackedJob?.scope === dataScope && trackedJob.clientId === clientFilter ? trackedJob : undefined
  const linkedImportJob = assistant ? null : searchParams.get('importJobId')
  useEffect(() => {
    const linkedClient = Number(searchParams.get('clientId'))
    if (!linkedImportJob || !linkedClient || linkedClient !== clientFilter || view !== 'master' || !session?.user.permissions.includes('employees.manage')) return
    setUploadError(undefined)
    setTrackedJob(previous => previous?.id === linkedImportJob && previous.clientId === linkedClient && previous.scope === dataScope
      ? previous : { id: linkedImportJob, clientId: linkedClient, scope: dataScope })
    setJobOpen(true)
    const next = new URLSearchParams(searchParams)
    next.delete('importJobId'); next.delete('clientId')
    setSearchParams(next, { replace: true })
  }, [linkedImportJob, searchParams, clientFilter, dataScope, view])
  const [bulkMapperOpen, setBulkMapperOpen] = useState(false)
  const [bulkOperation, setBulkOperation] = useState<BulkImportOperation>('insert')
  const [reconcileUpload, setReconcileUpload] = useState(false)
  const [rosterFile, setRosterFile] = useState<{ file: File; clientId: number; scope: string; recurringSalaryImport: boolean } | null>(null)
  useEffect(() => { setRosterFile(null) }, [dataScope, clientFilter])
  const [assignmentClient, setAssignmentClient] = useState<number>()
  const [workbookClient, setWorkbookClient] = useState<number>()
  const [salaryComponentsClient, setSalaryComponentsClient] = useState<number>()
  useEffect(() => { setSalaryComponentsClient(undefined); setWorkbookClient(undefined) }, [dataScope, clientFilter])
  const [assignmentIds, setAssignmentIds] = useState<Set<number>>(new Set())
  const assignmentEmployees = useMemo(() => employees.filter(row => row.clientId === clientFilter && row.isActive && assignmentIds.has(row.id)), [employees, clientFilter, assignmentIds])
  const filteredAssignment = assignmentEmployees.length < employees.filter(row => row.clientId === clientFilter && row.isActive).length
  const [bulkSalaryLoading, setBulkSalaryLoading] = useState(false)
  const bulkSalaryTemplates = useMemo(() => employeeSalaryTemplates(setup.salaryStructures, clientFilter), [setup.salaryStructures, clientFilter])
  const configuredBulkSalaryTemplates = useMemo(() => bulkSalaryTemplates.filter(template => template.lines.length > 0), [bulkSalaryTemplates])
  const [salarySetupGuide, setSalarySetupGuide] = useState(0)
  const [templateDownloadChoice, setTemplateDownloadChoice] = useState<{ clientId: number; templates: Structure[]; operation: BulkImportOperation; selectedFieldCodes?: string[] } | null>(null)
  const [templateDownloadId, setTemplateDownloadId] = useState<string>()
  const canConfigureSalaryTemplates = session?.user.permissions.some(permission => permission === 'settings.manage' || permission === 'client.settings.manage')
  useEffect(() => { setSalarySetupGuide(0); setTemplateDownloadChoice(null); setTemplateDownloadId(undefined) }, [dataScope, clientFilter])
  const [lastAssignedTemplate, setLastAssignedTemplate] = useState<{ scope: string; client: number; id: string }>()
  const sharedRosterTemplate = useMemo(() => {
    const roster = employees.filter(row => row.clientId === clientFilter && row.isActive)
    const id = String(roster[0]?.salaryStructureId ?? '')
    return id && roster.every(row => String(row.salaryStructureId) === id) ? id : undefined
  }, [employees, clientFilter])
  const suggestedSalaryTemplate = preferredClientSalaryTemplate(configuredBulkSalaryTemplates, clientFilter)
  const preferredSalaryTemplate = lastAssignedTemplate?.scope === dataScope && lastAssignedTemplate.client === clientFilter
    ? lastAssignedTemplate.id : sharedRosterTemplate ?? (suggestedSalaryTemplate ? String(suggestedSalaryTemplate.id) : undefined)
  const [preview, setPreview] = useState<BulkUploadPreviewState>(emptyBulkUploadPreview)
  const [mappedPreviewColumns, setMappedPreviewColumns] = useState<Record<string, BulkUploadPreviewColumnMeta>>({})
  const [previewImporting, setPreviewImporting] = useState(false)
  const [previewImportError, setPreviewImportError] = useState('')
  const previewImportPending = useRef(false)
  const [employeePreviewSource, setEmployeePreviewSource] = useState<{ sheets: ImportPreviewSheet[]; clientId: number; fileName: string; operation: BulkImportOperation; reconcile?: boolean; salaryInputsOnly?: boolean; deferredEmployeeCodeGeneration?: PreparedBulkImport['deferredEmployeeCodeGeneration']; excludedEmployeeRows?: PreparedBulkImport['excludedEmployeeRows'] } | null>(null)
  const [employeeCodeHints, setEmployeeCodeHints] = useState<EmployeeCodeHintSnapshot | null>(null)
  useEffect(() => { setEmployeeCodeHints(null) }, [dataScope, clientFilter, preview.open, employeePreviewSource?.fileName])
  const [importReview, setImportReview] = useState<EmployeeReviewContext | null>(null)
  const [masterStep, setMasterStep] = useState<{ draft: EmployeeReviewDraft; clientId: number; operation: BulkImportOperation; review: EmployeeImportPreflight; plan: MasterReview } | null>(null)
  const [finalStep, setFinalStep] = useState<{ context: EmployeeReviewContext; decisions: EmployeeImportDecision[] } | null>(null)
  useEffect(() => { setMasterStep(null); setFinalStep(null); setImportReview(null) }, [dataScope, clientFilter])
  const [importReviewBusy, setImportReviewBusy] = useState(false)
  const [importReviewError, setImportReviewError] = useState('')
  usePayrollNativeState({ busy: savingEmployee || previewImporting || importReviewBusy || bulkSalaryLoading, locked: modalOpen || bulkMapperOpen || preview.open || !!importReview || !!rosterFile || assignmentClient !== undefined || workbookClient !== undefined || salaryComponentsClient !== undefined || !!deleteTarget || !!resignTarget || !!templateDownloadChoice || !!fieldClient })
  const chosenStructure = assignedEmployeeSalaryTemplate(setup.salaryStructures, employee.clientId, employee.salaryStructureId)
  const rawEmployeeSalary = salaryRecord(employee)
  const structureLineIds = chosenStructure?.lines.map(line => String(line.componentId)) ?? []
  const dailyRateSalary = hasDailyRateComponents(setup.salaryComponents, chosenStructure)
  const structureComponents = setup.salaryComponents.filter(component => component.active && (chosenStructure ? structureLineIds.includes(String(component.id)) : Object.hasOwn(rawEmployeeSalary, String(component.id)))).sort((a, b) => structureLineIds.indexOf(String(a.id)) - structureLineIds.indexOf(String(b.id)) || Number(a.priority) - Number(b.priority))
  const masterValues = (type: string) => [...new Set(drops.filter(item => item.type === type && item.isActive && (!item.clientId || item.clientId === employee.clientId)).map(item => item.value))]
  const deps = masterValues('Department'), desigs = masterValues('Designation')
  const employmentTypes = [...new Set([...masterValues('Employment Type'), ...(employee.personalDetails.employmentType ? [employee.personalDetails.employmentType] : [])])]
  const grades = drops.filter(item => item.type === 'Employee Grade' && item.isActive && (!item.clientId || item.clientId === employee.clientId)).map(item => item.value)
  const skillCategories = Array.from(new Set([...defaultSkillCategories, ...drops.filter(item => item.type === 'Employee Category' && item.isActive && (!item.clientId || item.clientId === employee.clientId)).map(item => item.value)]))

  const readers = () => {
    if (currentDataScope.current !== dataScope) return null
    if (pageReads.current?.scope === dataScope) return pageReads.current.loader
    pageReads.current?.loader.dispose()
    const loader = createEmployeePageLoader<EmployeeDirectoryReads, EmployeeEditorReferences>({
      clients: getEmployeeDirectoryClients,
      employees: async () => {
        const clientId = currentClientFilter.current
        if (!clientId) return null
        employeeRead.current?.abort()
        const controller = new AbortController()
        employeeRead.current = controller
        const result = await getEmployeeDirectoryResult(clientId, controller.signal)
        return controller.signal.aborted ? null : { clientId, result }
      },
      locations: () => {
        const promise = getWorkLocations(); locationRead.current = { scope: dataScope, promise }; return promise
      },
    }, {
      clients: rows => setClientDirectory({ scope: dataScope, rows }),
      employees: read => {
        if (!read || read.clientId !== currentClientFilter.current || dataScope !== currentDataScope.current) return
        const { clientId, result } = read
        const valid = result.ok && Array.isArray(result.data)
        setDirectory({ scope: dataScope, clientId,
          rows: valid ? result.data.filter(row => row.clientId === clientId).map(normalizeEmployeeDetails) : noEmployees,
          error: valid ? '' : result.error || 'Unable to load the employee directory.' })
      }, locations: setLocations,
    }, async () => {
      const [dropdowns, rawSetup, managers, editorLocations] = await Promise.all([
        getDropdowns(), getSetup(setup0, true), getEmployeeManagerUsers(),
        locationRead.current?.scope === dataScope ? locationRead.current.promise : getWorkLocations(),
      ])
      return { dropdowns, managers, locations: editorLocations, setup: { ...setup0, ...rawSetup, salaryComponents: rawSetup.salaryComponents ?? [], salaryStructures: rawSetup.salaryStructures ?? [] } }
    }, refs => { setDrops(refs.dropdowns); setSetup(refs.setup); setManagerUsers(refs.managers); setLocations(refs.locations) })
    pageReads.current = { scope: dataScope, loader }
    return loader
  }
  // Employee mutations do not change client identities or work locations.
  // Refresh only the roster and retain the already available selector options.
  const load = () => clientFilter > 0 && clientFilter === currentClientFilter.current
    ? readers()?.load(['employees']) ?? Promise.resolve() : Promise.resolve()
  useEffect(() => clientFilter > 0 ? onEmployeeMasterSaved(clientFilter, change => {
    if (change?.reportingManagersChanged) {
      readers()?.invalidateEditor()
      if (modalOpen) void editorReferences()
    }
    void load()
  }) : undefined, [dataScope, clientFilter, modalOpen])
  const editorReferences = async () => {
    try { const refs = await readers()?.editor(); return currentDataScope.current === dataScope ? refs : undefined }
    catch (error) { if (currentDataScope.current === dataScope) notify(error instanceof Error ? error.message : 'Unable to load employee settings.', 'error'); return undefined }
  }
  useEffect(() => {
    setLocations([]); setDrops([]); setManagerUsers([]); setSetup(setup0)
    const current = readers(); void current?.load(['clients', 'locations'])
    return () => { current?.dispose(); if (pageReads.current?.loader === current) pageReads.current = null }
  }, [dataScope])
  useEffect(() => {
    setDirectory(current => current?.scope === dataScope && current.clientId === clientFilter ? current : null)
    void load()
    return () => { employeeRead.current?.abort(); employeeRead.current = null }
  }, [dataScope, clientFilter])
  const changeClientFilter = (id: number) => {
    if (assistant) return
    setClientFilter(id)
    if (fromEmployeeLinks || fromPayroll) setSearchParams(id ? { clientId: String(id) } : {})
    else if (fromDashboard || searchParams.has('clientId')) {
      const next = new URLSearchParams(searchParams)
      next.set('clientId', String(id))
      setSearchParams(next)
    }
  }
  const calcSalary = (ctc: number, salaryStructure = chosenStructure, overrides: Record<string, string | number> = {}, sourceSetup = setup, category = employee.personalDetails.skillCategory, designation = employee.designation, employmentType = employee.personalDetails.employmentType) => calculateSalaryJson(ctc, sourceSetup.salaryComponents, salaryStructure, overrides, { skillCategory: category, designation, employmentType })
  const withSalary = (row: Employee, salaryJson: string): Employee => ({ ...row, salaryJson, salaryComponents: numberRecord(salaryJson) })
  const inferSalaryOverrides = (row: Employee, salaryStructure?: Structure, sourceSetup = setup) => {
    if (!salaryStructure) return {}
    const stored = salaryRecord(row)
    if (usesEmployeeTemplateInputs(row) || (!row.annualCtc && !hasDailyRateComponents(sourceSetup.salaryComponents, salaryStructure))) {
      const inputs = new Set(employeeSalaryInputFields(salaryStructure, sourceSetup.salaryComponents).map(field => field.code))
      const values = new Map(Object.entries(stored).map(([key, value]) => [key.toUpperCase(), value]))
      const overrides: Record<string, string> = {}
      for (const component of sourceSetup.salaryComponents) {
        const amount = values.get(String(component.id)) ?? values.get(component.code.toUpperCase())
        if (amount !== undefined && inputs.has(`SALARY_INPUT:${component.id}`)) overrides[String(component.id)] = amount
      }
      return overrides
    }
    const dailyRates = Object.fromEntries(Object.entries(stored).filter(([id]) => sourceSetup.salaryComponents.some(component => String(component.id) === id && component.calculationType === 'Daily Rate')))
    const baselineRows = calculateSalaryDetails(row.annualCtc, sourceSetup.salaryComponents, salaryStructure, dailyRates, { skillCategory: row.personalDetails.skillCategory, designation: row.designation, employmentType: row.personalDetails.employmentType })
    const baseline = new Map(baselineRows.map(result => [String(result.component.id), result]))
    const componentById = new Map(sourceSetup.salaryComponents.map(component => [String(component.id), component]))
    return Object.fromEntries(Object.entries(stored).filter(([componentId, value]) => {
      const component = componentById.get(componentId)
      if (!component || !canOverrideSalaryComponent(component)) return false
      const calculated = baseline.get(componentId)
      return !calculated?.pfBased && !calculated?.categoryBased && !calculated?.birthdayBased && (component.calculationType === 'Daily Rate' || Math.abs(Number(value || 0) - Number(calculated?.monthly || 0)) > 0.009)
    }))
  }
  const normalizeEmployeeSalary = (row: Employee, overrides?: Record<string, string | number>, sourceSetup = setup) => {
    const salaryStructure = assignedEmployeeSalaryTemplate(sourceSetup.salaryStructures, row.clientId, row.salaryStructureId)
    if (!salaryStructure || usesEmployeeTemplateInputs(row) || (!row.annualCtc && !hasDailyRateComponents(sourceSetup.salaryComponents, salaryStructure))) return row
    return withSalary(row, calcSalary(row.annualCtc, salaryStructure, overrides ?? inferSalaryOverrides(row, salaryStructure, sourceSetup), sourceSetup, row.personalDetails.skillCategory, row.designation, row.personalDetails.employmentType))
  }
  const empLine = (componentId: string, value: string) => {
    if (!chosenStructure) {
      const values = { ...salaryRecord(employee), [componentId]: value }
      setEmployee(withSalary(employee, JSON.stringify(values)))
      return
    }
    const nextOverrides = { ...salaryOverrides, [componentId]: value }
    if (usesEmployeeTemplateInputs(employee)) {
      const stored = salaryRecord(employee)
      const code = setup.salaryComponents.find(item => String(item.id) === componentId)?.code.toUpperCase()
      for (const key of Object.keys(stored)) if (key === componentId || key.toUpperCase() === code) delete stored[key]
      if (value === '') delete nextOverrides[componentId]
      else stored[componentId] = value
      setSalaryOverrides(nextOverrides); setEmployee(withSalary(employee, JSON.stringify(stored)))
      return
    }
    setSalaryOverrides(nextOverrides)
    setEmployee(withSalary(employee, calcSalary(employee.annualCtc, chosenStructure, nextOverrides)))
  }
  const applyStructure = (id: string) => {
    const selectedId = id.split(':')[0]
    if (!selectedId || selectedId === '0') { setSalaryOverrides({}); setEmployee({ ...employee, salaryStructureId: '' }); return }
    const selectedStructure = assignedEmployeeSalaryTemplate(setup.salaryStructures, employee.clientId, selectedId)
    if (!selectedStructure) { notify('Choose an active salary template available for this client.', 'warning'); return }
    const templateCtc = Number(selectedStructure.annualCtc)
    const ctc = !employee.salaryTemplatePolicyId && Number.isFinite(templateCtc) && templateCtc > 0 ? templateCtc : Number(employee.annualCtc || 0)
    if (usesEmployeeTemplateInputs(employee)) {
      setSalaryOverrides(inferSalaryOverrides(employee, selectedStructure))
      setEmployee({ ...employee, salaryStructureId: String(selectedStructure.id), annualCtc: ctc })
    } else {
      setSalaryOverrides({}); setEmployee(withSalary({ ...employee, salaryStructureId: String(selectedStructure.id), annualCtc: ctc }, calcSalary(ctc, selectedStructure)))
    }
  }
  const applyCtc = (ctc: number) => setEmployee(chosenStructure && !usesEmployeeTemplateInputs(employee)
    ? withSalary({ ...employee, annualCtc: ctc }, calcSalary(ctc, chosenStructure, salaryOverrides))
    : { ...employee, annualCtc: ctc })
  const applyClient = (value: string) => {
    const clientId = Number(value.split(':')[0] || 0)
    if (clientId === Number(employee.clientId)) return
    setSalaryOverrides({}); setEmployee({ ...employee, clientId, salaryStructureId: '' })
  }
  const newEmployee = async () => {
    const token = ++editorGeneration.current
    const refs = await editorReferences()
    if (!refs || token !== editorGeneration.current || currentClientFilter.current !== clientFilter) return
    setSalaryOverrides({})
    setSavedEmployee(null); setSaveError('')
    setEmployee({ ...employee0, clientId: clientFilter || 0, salaryStructureId: '' })
    setEmployeeInfotype('0001'); setChangeReason(''); setModalOpen(true)
  }
  const loadEmployeeHistory = async (id: number) => {
    const token = editorGeneration.current
    const rows = await getEmployeeInfotypes(id)
    if (token === editorGeneration.current && currentDataScope.current === dataScope) setInfotypes(rows)
  }
  const editEmployee = async (row: Employee, infotype: EmployeeInfotypeCode = '0001') => {
    const token = ++editorGeneration.current
    const refs = await editorReferences()
    if (!refs || token !== editorGeneration.current || currentClientFilter.current !== clientFilter) return
    const normalized = normalizeEmployeeDetails(rosterRef.current.find(current => current.id === row.id && current.clientId === row.clientId) ?? row)
    editorRosterTemplate.current = employeeSalaryAssignmentKey(normalized)
    const salaryStructure = assignedEmployeeSalaryTemplate(refs.setup.salaryStructures, normalized.clientId, normalized.salaryStructureId)
    const overrides = inferSalaryOverrides(normalized, salaryStructure, refs.setup)
    const draft = normalizeEmployeeSalary(normalized, overrides, refs.setup)
    setSalaryOverrides(overrides); setEmployee(draft); setSavedEmployee(draft); setSaveError(''); setEmployeeInfotype(infotype); setChangeReason(''); setModalOpen(true); void loadEmployeeHistory(row.id)
  }
  useEffect(() => {
    if (view !== 'master' || !directoryLoaded || modalOpen) return
    const infotype = searchParams.get('edit') === '0008' ? '0008' : '0001'
    const target = employeeEmailEditTarget(searchParams, !!session?.user.permissions.includes('employees.manage'), clientFilter, employees, infotype)
    if (!target) return
    const requestKey = `${dataScope}:${route.key}:${target.clientId}:${target.id}`
    if (openedEditorLink.current === requestKey) return
    openedEditorLink.current = requestKey
    setSearchParams(consumeEmployeeEmailEditLink(searchParams), { replace: true })
    void editEmployee(target, infotype)
  }, [view, directoryLoaded, modalOpen, searchParams, clientFilter, employees, session?.user.permissions.join('|'), dataScope, route.key])
  const rosterEmployee = modalOpen && savedEmployee ? employees.find(row => row.id === savedEmployee.id && row.clientId === savedEmployee.clientId) : undefined
  const savedPayChanged = rosterEmployee && savedEmployee && (
    (rosterEmployee.recurringSalaryRevision ?? null) !== (savedEmployee.recurringSalaryRevision ?? null)
    || (rosterEmployee.usesDatedSalaryInputs && (!savedEmployee.usesDatedSalaryInputs
      || rosterEmployee.annualCtc !== savedEmployee.annualCtc || rosterEmployee.salaryJson !== savedEmployee.salaryJson))
    || (employeeSalaryAssignmentKey(rosterEmployee) !== editorRosterTemplate.current
      && employeeSalaryAssignmentKey(rosterEmployee) !== employeeSalaryAssignmentKey(savedEmployee)))
  const updatedSalary = savedPayChanged ? rosterEmployee : undefined
  const salaryEdited = !!savedEmployee && (employee.clientId !== savedEmployee.clientId || employee.salaryStructureId !== savedEmployee.salaryStructureId
    || employee.annualCtc !== savedEmployee.annualCtc || employee.salaryJson !== savedEmployee.salaryJson)
  const refreshEditorSalary = (source: Employee) => {
    const structure = assignedEmployeeSalaryTemplate(setup.salaryStructures, source.clientId, source.salaryStructureId)
    const overrides = inferSalaryOverrides(source, structure)
    const current = normalizeEmployeeSalary(source, overrides)
    const salary = { salaryStructureId: current.salaryStructureId, salaryTemplateName: current.salaryTemplateName,
      salaryTemplatePolicyId: current.salaryTemplatePolicyId, usesDatedSalaryInputs: current.usesDatedSalaryInputs,
      recurringSalaryRevision: current.recurringSalaryRevision, annualCtc: current.annualCtc,
      salaryJson: current.salaryJson, salaryComponents: current.salaryComponents }
    editorRosterTemplate.current = employeeSalaryAssignmentKey(source)
    setSalaryOverrides(overrides)
    setEmployee(draft => ({ ...draft, ...salary }))
    setSavedEmployee(saved => saved ? { ...saved, ...salary } : saved)
    setSaveError('')
    editorGeneration.current++
    void loadEmployeeHistory(source.id)
  }
  useEffect(() => {
    if (updatedSalary && !salaryEdited && !savingEmployee) refreshEditorSalary(updatedSalary)
  }, [updatedSalary, salaryEdited, savingEmployee])
  const closeModal = () => { editorGeneration.current++; setDocumentRevision(value => value + 1); setModalOpen(false); setEmployee(employee0); setSalaryOverrides({}); setEmployeeInfotype('0001'); setChangeReason(''); setInfotypes([]) }
  const saveEmployee = async () => {
    if (saveInFlight.current) return
    setSaveError('')
    const statusChanged = !!employee.id && !!savedEmployee && employee.isActive !== savedEmployee.isActive
    const statusOnly = statusChanged && JSON.stringify({ ...employee, isActive: savedEmployee.isActive }) === JSON.stringify(savedEmployee)
    if (statusChanged && employeeInfotype !== '0001') {
      setSaveError('Open 0001 - Organizational Assignment to save the active status change.')
      return
    }
    if (!statusOnly && updatedSalary) { setSaveError('Review the updated Basic Pay before saving this employee.'); return }
    if (editedCode && employeeInfotype !== '0001') {
      setSaveError('Open 0001 - Organizational Assignment to save the employee code change.')
      return
    }
    const pfChange = employee.pfApplicabilityChange
    const hasStatutoryChanges = !!employee.proRataChanges?.length || !!pfChange || !!employee.pfCappingChange || !!Object.keys(employee.statutoryDeductionChanges ?? {}).length
    if (hasStatutoryChanges && employee.id && employeeInfotype !== '0008') {
      setSaveError('Open Basic Pay to save statutory deduction selections.')
      return
    }
    if (!statusOnly && editKind !== 'code' && (!hasStatutoryChanges || salaryEdited) && (!employee.id || employeeInfotype !== '0002') && chosenStructure && (employee.annualCtc || dailyRateSalary)) {
      const validation = salaryValidationInputs(chosenStructure, setup.salaryComponents, setup.statutoryPolicies?.esic?.enabled)
      // As in template validation, this only checks the expression. The native preview resolves the dated wage.
      const invalid = calculateSalaryDetails(employee.annualCtc, validation.components, validation.template, salaryOverrides,
        { wageRate: 1, pfMonthlyCeiling: 1, skillCategory: employee.personalDetails.skillCategory, designation: employee.designation, employmentType: employee.personalDetails.employmentType }).find(row => row.error || !Number.isFinite(row.monthly))
      if (invalid) { setSaveError(`Salary calculation needs correction: ${invalid.component.code}: ${invalid.error || 'Invalid amount'}`); return }
    }
    const isNew = !employee.id
    const token = editorGeneration.current
    const code = employee.employeeCode.trim()
    saveInFlight.current = true
    setSavingEmployee(true)
    try {
      if (statusOnly) {
        const result = await setEmployeeActiveStatus(employee.id, employee.clientId, employee.isActive, changeReason)
        if (currentDataScope.current !== dataScope || token !== editorGeneration.current) return
        if (!result.ok || result.data?.isActive !== employee.isActive) {
          setSaveError(result.error || 'The employee status could not be confirmed.')
          return
        }
        notifyEmployeeMasterSaved(employee.clientId, { payrollEligibilityChanged: true })
        closeModal()
        notify(`${code} is now ${employee.isActive ? 'active' : 'inactive'}.`, 'success')
        void load()
        return
      }
      const response = editKind === 'code' && savedEmployee
        ? await updateEmployeeCode(employee.id, { clientId: employee.clientId, expectedEmployeeCode: savedEmployee.employeeCode, employeeCode: code, changeReason })
        : await persistEmployee(toEmployeePayload(normalizeEmployeeSalary(editedCode ? { ...employee, employeeCode: code } : employee, salaryOverrides)), employeeInfotype, changeReason,
            statusChanged ? savedEmployee.isActive : undefined)
      if (currentDataScope.current !== dataScope || token !== editorGeneration.current) return
      if (!response.ok) { setSaveError(response.error || 'Unable to save employee.'); return }
      if (!response.data.id || (!isNew && response.data.id !== employee.id) || (editedCode && response.data.employeeCode !== code)) {
        setSaveError('The API did not confirm the change. Reopen this employee to check the saved code before retrying.')
        void load()
        return
      }
      notifyEmployeeMasterSaved(employee.clientId, { pfApplicabilityChanged: hasStatutoryChanges, payrollEligibilityChanged: statusChanged || employeeInfotype === '0008' })
      if (isNew) {
        const saved = { ...employee, id: response.data.id, employeeCode: response.data.employeeCode ?? code }
        if (saved.pfCappingChange) {
          saved.personalJson = JSON.stringify({ ...safeJsonObject(saved.personalJson, {}), pfCappingEnabled: saved.pfCappingChange.enabled })
          delete saved.pfCappingChange
        }
        setEmployee(saved); setSavedEmployee(saved); setChangeReason(''); setEmployeeInfotype('DOCS')
        notify('Employee created. Add the configured documents now.', 'success')
        void loadEmployeeHistory(saved.id)
      } else {
        if (editedCode) setDirectory(current => current?.scope === dataScope && current.clientId === employee.clientId
          ? { ...current, rows: current.rows.map(row => row.id === employee.id ? { ...row, employeeCode: code } : row) } : current)
        closeModal()
        notify(editedCode ? `Employee code updated to ${code}.` : 'Employee updated successfully.', 'success')
      }
      void load()
    } catch (error) {
      if (currentDataScope.current === dataScope && token === editorGeneration.current) setSaveError(error instanceof Error ? error.message : 'Unable to confirm the employee update.')
    } finally {
      saveInFlight.current = false
      setSavingEmployee(false)
    }
  }
  const runEmployeeAction = async (request: EmployeeActionRequest) => {
    const response = await processEmployeeAction(request)
    if (!response.ok || !response.data) { notify(response.error || 'Employee action could not be processed.', 'error'); return }
    const normalizedDetails = normalizeEmployeeDetails(response.data)
    const salaryStructure = assignedEmployeeSalaryTemplate(setup.salaryStructures, normalizedDetails.clientId, normalizedDetails.salaryStructureId)
    const overrides = inferSalaryOverrides(normalizedDetails, salaryStructure)
    const normalized = normalizeEmployeeSalary(normalizedDetails, overrides)
    setSalaryOverrides(overrides); setEmployee(normalized); setSavedEmployee(normalized); setSaveError(''); await loadEmployeeHistory(normalized.id); await load(); notify(`${request.actionType} saved with history.`, 'success')
  }
  const deleteEmployee = (row: Employee) => setDeleteTarget(row)
  const downloadTemplate = async (operation?: BulkImportOperation, selectedFieldCodes?: string[], selectedSalaryTemplateId?: string, completeWorkbook = false) => {
    if (!clientFilter) { setUploadError({ totalRows: 0, errors: ['Select a client before downloading employee template.'] }); return }
    operation = operation === 'update' || operation === 'upsert' ? operation : 'insert'
    try {
      const refs = await editorReferences()
      if (!refs || currentClientFilter.current !== clientFilter || currentDataScope.current !== dataScope) return
      const available = employeeSalaryTemplates(refs.setup.salaryStructures, clientFilter).filter(template => template.lines.length > 0)
      const needsTemplate = selectedFieldCodes?.some(code => code.startsWith('SALARY_INPUT:'))
      if (needsTemplate && !available.length) { setSalarySetupGuide(clientFilter); return }
      const requested = needsTemplate ? selectedSalaryTemplateId || preferredSalaryTemplate : undefined
      let template = requested ? available.find(row => String(row.id) === requested) : undefined
      if (needsTemplate && selectedSalaryTemplateId && !template) { notify('The selected salary template is no longer available for this client. Review the selection again.', 'error'); return }
      if (!template && needsTemplate) template = preferredClientSalaryTemplate(available, clientFilter)
      if (!template && needsTemplate && available.length) {
        setTemplateDownloadChoice({ clientId: clientFilter, templates: available, operation, selectedFieldCodes })
        setTemplateDownloadId(undefined)
        return
      }
      const exchange = await getEmployeeFields(clientFilter, operation === 'update', operation === 'update')
      if (currentClientFilter.current !== clientFilter || currentDataScope.current !== dataScope) return
      const fields = completeWorkbook ? completeEmployeeWorkbookFields(exchange, operation === 'update') : selectedFieldCodes
      const templateEmployees = payrollUpload ? visibleEmployees : employees
      const workbook = buildEmployeeTemplateDownload({ exchange, clientId: clientFilter, operation, selectedFieldCodes: fields, template,
        employees: templateEmployees, locations: refs.locations, managers: refs.managers, templates: refs.setup.salaryStructures, components: refs.setup.salaryComponents, dropdowns: refs.dropdowns })
      if (completeWorkbook) {
        const [employeeSheet] = workbook.sheets
        const annual = employeeSheet.rows[0].indexOf('Annual CTC')
        if (operation === 'update' && annual >= 0)
          employeeSheet.rows.slice(1).forEach(row => { row[annual] = '' })
        const documents = operation === 'update' ? templateEmployees.filter(row => row.clientId === clientFilter && row.isActive) : []
        workbook.sheets.push(await employeeWorkbookReferences(clientFilter, documents, available), { name: 'Instructions', rows: [
          ['Edit the Employees sheet, then upload it for review. For new employees, leave Employee ID blank and use a new Employee Code.'],
          ['For updates, keep Employee ID and Employee Code. Blank cells retain saved values. Change either Annual CTC or Monthly CTC and clear the other.'],
          ['Choose FALSE in Active to deactivate an existing employee. For status changes alone, select Only deactivate employees marked Active = FALSE before uploading.'],
          ['The References sheet lists salary templates and documents. Use Bulk assign salary template for existing assignments and the Documents tab for files.'],
        ] })
      }
      if (currentClientFilter.current !== clientFilter || currentDataScope.current !== dataScope) return
      const blob = buildXlsxBlob(workbook.sheets)
      const selectedClient = clients.find(client => client.id === clientFilter) ?? { name: `Client-${clientFilter}` }
      const prefix = [...new Set([clientExportLabel(selectedClient), clientExportLabel({ name: selectedClient.name })])].join('-')
      saveBlob(blob, `${prefix}-employee-${operation}.xlsx`)
      notify(`${operation === 'update' ? 'Update' : 'Insert'} template downloaded with ${workbook.fieldCount} selected field(s).`, 'info')
    } catch (error) {
      if (completeWorkbook) throw error
      notify(error instanceof Error ? error.message : 'Employee template could not be downloaded.', 'error')
    }
  }
  const payrollDataContext = async (operation: BulkImportOperation, templateId: string) => {
    if (!clientFilter) throw Error('Select a client before preparing payroll data.')
    const [salary, locationResult] = await Promise.all([loadEmployeeSalaryInputsContext(clientFilter), getWorkLocationsResult()])
    if (currentClientFilter.current !== clientFilter || currentDataScope.current !== dataScope) return
    if (!locationResult.ok) throw Error(locationResult.error || 'Work locations could not be loaded.')
    return { ...salary, operation, templateId, locations: locationResult.data.filter(location => location.clientId === clientFilter) }
  }
  const downloadPayrollTemplate = async (operation: BulkImportOperation, templateId: string, selectedColumnIds: string[]) => {
    const context = await payrollDataContext(operation, templateId)
    if (!context) return
    saveBlob(buildXlsxBlob(buildEmployeePayrollDataWorkbook(context, selectedColumnIds)), `employee-payroll-${operation}.xlsx`)
  }
  const runEmployeeImport = async (file: File, importClientId: number, operation: BulkImportOperation, reviewToken: string, decisions: EmployeeImportDecision[], onQueued: () => void,
    assignment?: Pick<SalaryAssignmentReview, 'alreadyAssigned' | 'blocked'> & { rosterTemplateId?: string; removeTestPayroll?: boolean }) => {
    if (submittingImport.current) return
    submittingImport.current = true
    try {
      const start = await startEmployeeImport(importClientId, file, operation, reviewToken, decisions, false, assignment?.removeTestPayroll)
      if (start.ok && start.data?.jobId) window.dispatchEvent(new Event('hrms:actions-changed'))
      if (currentDataScope.current !== dataScope || currentClientFilter.current !== importClientId) return
      if (!start.ok || !start.data?.jobId)
        throw Error(start.data?.errors?.join(' ') || start.error || 'The API did not confirm an import job. Check Notifications before retrying.')
      onQueued()
      setUploadError(undefined)
      setTrackedJob({ id: start.data.jobId, clientId: importClientId, scope: dataScope, initial: start.data, assignment, operation,
        downloadExceptions: assignment ? undefined : issues => downloadEmployeeIssues(file, issues) })
      setJobOpen(true)
    } finally { submittingImport.current = false }
  }
  const reviewEmployeeImportIdentity = async (file: File, importClientId: number, operation: BulkImportOperation, draft: EmployeeReviewDraft, salaryInputsOnly?: boolean, sessionKey?: string) => {
    const { headers } = draft
    const salaryPreview = salaryInputsOnly ? draft : undefined
    const flat = !salaryInputsOnly && draft.sheets?.length === 1 && !/^000[12689]\b/.test(draft.sheets[0].name)
    const result = await preflightEmployeeImport(importClientId, file, operation, false, false, false, false, flat ? draft.masters?.approvals ?? [] : undefined)
    if (currentDataScope.current !== dataScope || currentClientFilter.current !== importClientId) return
    if (!result.ok) throw Error(result.error || 'Employee identity preflight failed. Import was not started.')
    if (!result.data || typeof result.data !== 'object' || !Array.isArray(result.data.rows))
      throw Error('The API did not return an employee review. Retry before importing.')
    const recurringSalaryImport = headers.includes('Salary Apply Mode')
    const datedSalaryImport = headers.includes('Salary Template Id') && headers.includes('Salary Effective From')
    const mappedSalaryImport = recurringSalaryImport || datedSalaryImport
    if (recurringSalaryImport && result.data.supportsRecurringSalaryInputs !== true)
      throw Error('The API needs the recurring Basic Pay update. Deploy the updated API and review the selection again.')
    if (datedSalaryImport && result.data.supportsDatedSalaryInputs !== true)
      throw Error('The API needs the dated salary import update. Deploy the updated API and review the selection again.')
    const review = normalizeEmployeeImportPreflight(result.data)
    if (!review.reviewToken) throw Error('Employee identity preflight did not return a review token. Import was not started.')
    if (!salaryInputsOnly && draft.sheets?.length === 1)
      includeEmployeePreviewIssues(review, draft.sheets[0].issues ?? [])
    if (flat && result.data.masterReview?.groups.length) {
      setPreview(emptyBulkUploadPreview)
      setImportReview(null)
      setImportReviewError('')
      setMasterStep({ draft, operation, clientId: importClientId, review, plan: result.data.masterReview })
      return
    }
    // An individual edit refreshes the review, even when it fixed the last conflict.
    // Only the final Import reviewed rows action can submit this new token.
    if (sessionKey) {
      if (!review.rows.length || review.rows.some(row => row.rowNumber < 2))
        throw Error('Could not recheck these rows. The previous review is still open.')
      if (draft.masters) setMasterStep(null)
      setImportReview({ file, clientId: importClientId, operation, mappedSalaryImport, review, draft, sessionKey })
      return
    }
    if (salaryPreview?.salaryComparisons) {
      const comparisons = salaryInputPreviewComparisons(review, salaryPreview.sheets || [{ name: 'Employees', headers: salaryPreview.headers, rows: salaryPreview.rows }])
      const previousRows = new Map(salaryPreview.salaryComparisons.map(row => [row.employeeId, row]))
      for (const row of comparisons) {
        const previous = previousRows.get(row.employeeId)
        const changed = previous && Object.keys(row.oldValues).find(field => previous.oldValues[field] !== row.oldValues[field])
        if (!previous || changed) throw Error(row.employeeCode + ' · ' + (changed || 'Basic Pay') +
          ' changed while you were reviewing. Download the latest salary sheet before updating this employee.')
      }
      if (comparisons.some(row => row.effectiveFrom && salaryPreview.salaryComparisons?.some(previous => previous.sheet === row.sheet
        && previous.employeeId === row.employeeId && previous.employeeCode === row.employeeCode
        && (previous.effectiveFrom !== row.effectiveFrom || previous.effectiveTo !== row.effectiveTo || previous.changesCurrentPay !== row.changesCurrentPay)))) {
        setPreview({ ...salaryPreview, salaryComparisons: comparisons })
        setPreviewImportError('The salary period changed. Review the updated effective dates and click Import again.')
        return
      }
    }
    const salaryDecisions = operation === 'update' && salaryPreview ? reviewedEmployeeSalaryInputs(review, salaryPreview) : undefined
    const closePreview = () => { setPreview(emptyBulkUploadPreview); setEmployeePreviewSource(null); setImportReview(null); setMasterStep(null) }
    if (salaryDecisions) {
      await runEmployeeImport(file, importClientId, operation, review.reviewToken, salaryDecisions, closePreview)
      return
    }
    if (employeePreflightNeedsReview(review)) {
      closePreview()
      setImportReviewError('')
      setImportReview({ file, clientId: importClientId, operation, mappedSalaryImport, review, draft: flat ? draft : undefined })
      return
    }
    if (!review.canImport || review.errors?.length) throw Error(review.errors?.join(' ') || 'Employee identity preflight blocked this import.')
    if (draft.masters) {
      closePreview()
      setImportReviewError('')
      setFinalStep({ context: { file, clientId: importClientId, operation, mappedSalaryImport, review, draft }, decisions: [] })
      return
    }
    await runEmployeeImport(file, importClientId, operation, review.reviewToken, [], closePreview)
  }
  const resolveMasters = async (decisions: MasterDecisions) => {
    if (!masterStep || importReviewBusy || currentClientFilter.current !== masterStep.clientId) return
    const { draft, plan, review, clientId, operation } = masterStep
    const sheet = draft.sheets?.[0]
    if (!sheet) return
    setImportReviewBusy(true)
    setImportReviewError('')
    try {
      const { rows, headers, approvals, skippedReasons } = applyMasterDecisions(sheet, plan, decisions)
      if (skippedReasons.size) {
        const skipped = review.rows.filter(r => skippedReasons.has(r.rowNumber)).map(r => ({
          ...r, blockingReasons: [...skippedReasons.get(r.rowNumber)!, ...r.blockingReasons.filter(reason =>
            !plan.groups.some(g => g.rows.includes(r.rowNumber) && reason.startsWith(g.field + ' — ')))]
        }))
        if (skipped.length !== skippedReasons.size) throw Error('The rows have changed. Check the upload again.')
        downloadEmployeeIssueRows(sheet.headers, new Map(sheet.rows.map((row, i) => [i + 2, row])), skipped)
      }
      if (!rows.length) {
        setMasterStep(null)
        setEmployeePreviewSource(null)
        notify('All rows were skipped. Check the Findings sheet in the downloaded Excel file.', 'info')
        return
      }
      const nextSheet = { ...sheet, headers, rows, issues: validateEmployeePreviewSheet({ ...sheet, headers, rows }, operation) }
      const nextDraft = { ...draft, headers, rows, sheets: [nextSheet], issues: nextSheet.issues,
        masters: { approvals: [...new Set([...(draft.masters?.approvals ?? []), ...approvals])], exported: (draft.masters?.exported ?? 0) + skippedReasons.size } }
      const file = employeePreviewFile(nextDraft, employeePreviewSource?.sheets ?? [], draft.fileName)
      await reviewEmployeeImportIdentity(file, clientId, operation, nextDraft)
    } catch (error) {
      if (currentDataScope.current === dataScope && currentClientFilter.current === clientId)
        setImportReviewError(error instanceof Error ? error.message : 'Unable to check these choices. Try again.')
    } finally { setImportReviewBusy(false) }
  }
  const clearImportConflicts = async (issues: EmployeeImportPreflight['rows'], individual = false) => {
    const draft = importReview?.draft
    const sheet = draft?.sheets?.[0]
    if (!importReview || !draft || !sheet || importReviewBusy || currentClientFilter.current !== importReview.clientId) return
    const { clientId, operation } = importReview
    setImportReviewBusy(true)
    setImportReviewError('')
    try {
      const cleaned = clearEmployeeConflictCells(sheet.rows, issues)
      if (!cleaned.count) throw Error('The preview has changed. Open the file again and check the highlighted rows.')
      const nextSheet = { ...sheet, rows: cleaned.rows, issues: validateEmployeePreviewSheet({ ...sheet, rows: cleaned.rows }, operation) }
      const nextDraft = { ...draft, rows: cleaned.rows, sheets: [nextSheet], issues: nextSheet.issues }
      const file = employeePreviewFile(nextDraft, [], draft.fileName)
      const sessionKey = individual ? importReview.sessionKey ?? importReview.review.reviewToken : undefined
      await reviewEmployeeImportIdentity(file, clientId, operation, nextDraft, false, sessionKey)
      if (individual && currentDataScope.current === dataScope && currentClientFilter.current === clientId)
        notify('Cleared ' + cleaned.count + (cleaned.count === 1 ? ' value' : ' values') + ' in row ' + issues[0].rowNumber + '. Upload rechecked.', 'success')
    } catch (error) {
      if (currentDataScope.current === dataScope && currentClientFilter.current === clientId)
        setImportReviewError(error instanceof Error ? error.message : 'Unable to recheck the edited rows.')
    } finally { setImportReviewBusy(false) }
  }
  const confirmEmployeeImportReview = async (decisions: EmployeeImportDecision[], confirmed?: EmployeeReviewContext) => {
    const context = confirmed ?? importReview
    if (!context || submittingImport.current || currentClientFilter.current !== context.clientId) return
    if (!confirmed && context.draft?.masters) {
      setImportReview(null)
      setImportReviewError('')
      setFinalStep({ context, decisions })
      return
    }
    setImportReviewBusy(true)
    setImportReviewError('')
    try {
      await runEmployeeImport(context.file, context.clientId, context.operation, context.review.reviewToken, decisions, () => {
        setFinalStep(null)
        setImportReview(null)
        setRosterFile(null)
      })
    } catch (error) {
      if (currentDataScope.current === dataScope && currentClientFilter.current === context.clientId)
        setImportReviewError(error instanceof Error ? error.message : 'Unable to start employee import.')
    }
    finally { setImportReviewBusy(false) }
  }
  const previewEmployeeUpload = async (file: File, columnMeta: Record<string, BulkUploadPreviewColumnMeta> = {}, operation: BulkImportOperation = 'upsert', reconcile = false, prepared?: Pick<PreparedBulkImport, 'deferredEmployeeCodeGeneration' | 'excludedEmployeeRows'>, unchangedSalaryRows?: number) => {
    try {
      const salaryInputsOnly = unchangedSalaryRows !== undefined
      const data = await parseEmployeePreviewData(file, operation, reconcile, fieldExchange.fields, salaryInputsOnly)
      if (currentDataScope.current !== dataScope || currentClientFilter.current !== clientFilter) return
      const importClientId = clientFilter || data.clientId || 0
      if (clientFilter && data.clientId && data.clientId !== clientFilter)
        throw Error('This workbook belongs to another client. Select its client or download a fresh template.')
      let salaryComparisons: BulkUploadPreviewState['salaryComparisons']
      if (salaryInputsOnly) {
        if (data.issues.length) throw Error(data.issues.map(issue => 'Row ' + issue.rowNumber + ' · ' + issue.message).join('\n'))
        const result = await preflightEmployeeImport(importClientId, file, operation)
        if (currentDataScope.current !== dataScope || currentClientFilter.current !== clientFilter) return
        if (!result.ok || !result.data || !Array.isArray(result.data.rows)) throw Error(result.error || 'Salary changes could not be compared. Retry before importing.')
        if (result.data.supportsRecurringSalaryInputs !== true) throw Error('The API needs the recurring Basic Pay update. Deploy the updated API and review the selection again.')
        const review = normalizeEmployeeImportPreflight(result.data)
        if (!review.reviewToken || review.errors?.length || review.totalRows !== data.rows.length)
          throw Error(review.errors?.join(' ') || 'The API could not compare every salary row. Retry before importing.')
        salaryComparisons = salaryInputPreviewComparisons(review, data.sourceSheets)
        if (salaryComparisons.length !== data.rows.length) throw Error('The salary comparison did not include every uploaded row. Retry before importing.')
      }
      if (!clientFilter && data.clientId) setClientFilter(data.clientId)
      const clientIssues: ImportPreviewIssue[] = importClientId ? [] : [{ rowNumber: 1, column: 'Client', message: 'Select a client before import or upload a template with Client in References sheet.' }]
      setPreviewImportError('')
      setMappedPreviewColumns(columnMeta)
      setPreview({ open: true, title: reconcile ? 'Employee Sanitization · Working preview' : salaryInputsOnly ? 'Review salary updates' : 'Employee bulk upload preview', fileName: file.name, headers: data.headers, rows: data.rows, issues: [...clientIssues, ...data.issues], sheets: data.sheets, columnMeta, salaryComparisons, unchangedSalaryRows })
      setEmployeePreviewSource({ sheets: data.sourceSheets, clientId: importClientId, fileName: file.name, operation, reconcile, salaryInputsOnly,
        deferredEmployeeCodeGeneration: prepared?.deferredEmployeeCodeGeneration,
        excludedEmployeeRows: [...(prepared?.excludedEmployeeRows ?? []), ...data.excludedEmployeeRows] })
    } catch (error) {
      if (unchangedSalaryRows !== undefined) throw error
      setUploadError({ totalRows: 0, errors: [error instanceof Error ? error.message : 'Unable to preview employee import file.'] })
    }
  }
  const confirmEmployeePreview = async (draft: BulkUploadPreviewState) => {
    if (previewImportPending.current || !employeePreviewSource || currentClientFilter.current !== employeePreviewSource.clientId) return
    const source = employeePreviewSource
    const { sheets, clientId, fileName, operation, reconcile, salaryInputsOnly } = source
    previewImportPending.current = true
    setPreviewImporting(true)
    setPreviewImportError('')
    try {
      const file = employeePreviewFile(draft, sheets, fileName)
      if (reconcile) {
        setPreview(emptyBulkUploadPreview); setEmployeePreviewSource(null)
        setRosterFile({ file, clientId, scope: dataScope, recurringSalaryImport: draft.headers.includes('Salary Apply Mode') })
      } else await reviewEmployeeImportIdentity(file, clientId, operation, draft, salaryInputsOnly)
    } catch (error) {
      if (currentDataScope.current === dataScope && currentClientFilter.current === clientId) {
        setPreviewImportError(error instanceof Error ? error.message : 'Employee import could not be started.')
        setEmployeePreviewSource(source)
        setPreview({ ...draft, open: true })
      }
    } finally { previewImportPending.current = false; setPreviewImporting(false) }
  }
  const openSalaryTools = (action: 'assign' | 'insert' | 'update' | 'reconcile' | 'salary-components' | 'excel', matching?: Employee[]) => {
    if (!clientFilter) { notify('Select a client first.', 'warning'); return }
    if (action === 'excel') { setWorkbookClient(clientFilter); return }
    if (action === 'salary-components') { setSalaryComponentsClient(clientFilter); return }
    if (action === 'assign') {
      const ids = (matching ?? []).filter(row => row.clientId === clientFilter && row.isActive).map(row => row.id)
      if (!ids.length) { notify('No active employees match the current filters.', 'info'); return }
      setAssignmentIds(new Set(ids))
      setAssignmentClient(clientFilter)
    } else {
      setReconcileUpload(action === 'reconcile')
      setBulkOperation(action === 'reconcile' ? 'upsert' : action)
      setBulkMapperOpen(true)
    }
    setBulkSalaryLoading(true)
    void editorReferences().then(refs => {
      if (!refs && currentClientFilter.current === clientFilter && currentDataScope.current === dataScope) {
        setBulkMapperOpen(false)
        setAssignmentClient(undefined)
      }
    }).finally(() => { if (currentClientFilter.current === clientFilter && currentDataScope.current === dataScope) setBulkSalaryLoading(false) })
  }
  const reviewSalaryAssignment = async (request: SalaryAssignmentRequest): Promise<SalaryAssignmentReview | undefined> => {
    const ids = new Set(request.employeeIds)
    const selected = employees.filter(row => row.clientId === clientFilter && row.isActive && ids.has(row.id))
    const template = bulkSalaryTemplates.find(row => String(row.id) === request.templateId)
    if (!template || !selected.length || selected.length !== ids.size)
      throw new Error('The selected employees or salary template changed. Review the selection again.')
    const { file, reviewToken, decisions, ready, alreadyAssigned, blocked, testPayslips } =
      await prepareEmployeeSalaryAssignment(clientFilter, selected, template, request.removeTestPayroll)
    const inScope = () => currentClientFilter.current === clientFilter && currentDataScope.current === dataScope
    if (!inScope()) return
    const coversRoster = !blocked.length && selected.length === employees.filter(row => row.clientId === clientFilter && row.isActive).length
    if (!ready && !blocked.length) {
      if (coversRoster) setLastAssignedTemplate({ scope: dataScope, client: clientFilter, id: request.templateId })
      setAssignmentClient(undefined)
      const cleanupStatus = request.removeTestPayroll ? ' The review found no saved test payroll to remove.' : ''
      notify(`${template.name} is already assigned to all ${alreadyAssigned} selected employees.${cleanupStatus}`, 'info')
      await load()
      return
    }
    const apply = async () => {
      if (!inScope()) return
      await runEmployeeImport(file, clientFilter, 'update', reviewToken, decisions, () => setAssignmentClient(undefined),
        { alreadyAssigned, blocked, rosterTemplateId: coversRoster ? request.templateId : undefined, removeTestPayroll: request.removeTestPayroll })
    }
    if (blocked.length || testPayslips.length) return { ready, alreadyAssigned, blocked, testPayslips, apply }
    await apply()
  }
  const reviewMappedEmployeeUpload = async (result: PreparedBulkImport) => {
    setBulkMapperOpen(false)
    notify(`${result.mappedFields} fields mapped. ${result.skippedColumns} unused source column(s) will be skipped.`, 'info')
    const columnMeta = Object.fromEntries(result.columns.map(column => [column.targetHeader, { sourceHeader: column.sourceHeader, color: column.color, kind: column.kind } satisfies BulkUploadPreviewColumnMeta] as const))
    await previewEmployeeUpload(result.file, columnMeta, result.operation, reconcileUpload, result)
  }
  const reviewTemplateEmployeeUpload = async (file: File, operation: BulkImportOperation, salaryContext?: { templateId: string }, reconcile = reconcileUpload) => {
    const clientEmployees = employees.filter(row => row.clientId === clientFilter)
    const prepared = await prepareEmployeeTemplateUpload(file, salaryContext, operation, clientEmployees.map(row => row.employeeCode), clientEmployees)
    if (currentClientFilter.current !== clientFilter || currentDataScope.current !== dataScope) return
    setBulkMapperOpen(false)
    setMappedPreviewColumns({})
    await previewEmployeeUpload(prepared, {}, operation, reconcile)
  }
  const reviewPayrollEmployeeUpload = async (file: File, operation: BulkImportOperation, salary: { templateId: string }) => {
    const context = await payrollDataContext(operation, salary.templateId)
    if (!context) return
    const prepared = await prepareEmployeePayrollDataUpload(file, context)
    if (currentClientFilter.current !== clientFilter || currentDataScope.current !== dataScope) return
    setBulkMapperOpen(false); setMappedPreviewColumns({})
    await previewEmployeeUpload(prepared, {}, operation)
  }
  const resolveEmployeeDuplicates = async (mode: 'skip' | 'replace' | 'replaceAll', sheetName: string, draft: BulkUploadPreviewState) => {
    if (!employeePreviewSource) return
    const editedSheets = employeePreviewSource.sheets.map(source => draft.sheets?.find(sheet => sheet.name === source.name) ?? source)
    const resolvedSheets = resolveDuplicateEmployeeSheets(editedSheets, mode, sheetName)
    const fileName = employeePreviewSource.fileName.replace(/\.xlsx$/i, '-resolved.xlsx')
    const resolvedFile = new File([buildXlsxBlob(resolvedSheets.map(sheet => ({ name: sheet.name, rows: [sheet.headers, ...sheet.rows] })))], fileName, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
    const data = await parseEmployeePreviewData(resolvedFile, employeePreviewSource.operation, employeePreviewSource.reconcile, fieldExchange.fields)
    const clientIssues: ImportPreviewIssue[] = employeePreviewSource.clientId ? [] : [{ rowNumber: 1, column: 'Client', message: 'Select a client before import or upload a template with Client in References sheet.' }]
    setPreview({ open: true, title: employeePreviewSource.reconcile ? 'Employee Sanitization · Working preview' : 'Employee bulk upload preview', fileName: resolvedFile.name, headers: data.headers, rows: data.rows, issues: [...clientIssues, ...data.issues], sheets: data.sheets, columnMeta: mappedPreviewColumns })
    setEmployeePreviewSource({ ...employeePreviewSource, sheets: data.sourceSheets, fileName: resolvedFile.name })
  }
  const visibleEmployees = useMemo(() => fromPayroll ? payrollReviewEmployees(employees, searchParams, clientFilter)
    : employees.filter(row => (fromEmployeeLinks ? Number(row.id) === linkedEmployeeId : !fromDashboard || row.isActive) && (!fromDashboard || matchesWorkforce(row, searchParams, locations))),
    [employees, fromPayroll, clientFilter, fromDashboard, fromEmployeeLinks, linkedEmployeeId, searchParams, locations])
  const payrollUpload = fromPayroll && view === 'master' && searchParams.get('upload') === 'update' && directoryLoaded && !directoryError
    && visibleEmployees.length > 0 && session?.user.isActive && session.user.permissions.includes('employees.manage')
  const closePayrollUpload = () => {
    const next = new URLSearchParams(searchParams)
    next.delete('upload')
    setSearchParams(next, { replace: true })
  }
  const linkedEmployee = employees.find(row => Number(row.id) === linkedEmployeeId)
  const linkedEmployeeLabel = linkedEmployee ? `${linkedEmployee.firstName} ${linkedEmployee.lastName} / ${linkedEmployee.employeeCode}` : `Employee #${linkedEmployeeId}`
  const linkedOrgEmployees = fromEmployeeLinks ? employees.filter(row => row.isActive
    && (linkedRelation === 'manager-users' ? linkedManagerUserIds.has(Number(row.reportingManagerUserId)) : Number(row.reportingManagerId) === linkedEmployeeId)) : employees.filter(row => row.isActive)
  const managerSheet = importReview?.clientId === clientFilter && session?.user.permissions.includes('workflow.manage')
    ? importReview.draft?.sheets?.[0] : undefined
  const managerGroups = useMemo(() => managerSheet && importReview ? groupImportManagers(managerSheet, importReview.review.rows) : [],
    [managerSheet, importReview])
  const loadedClientId = directoryLoaded && !directoryError ? clientFilter : undefined
  const clientScopeOptions = useMemo(() => employeeClientOptions(clients, employees, { loadedClientId, includeAll: view === 'org' }), [clients, employees, loadedClientId, view])
  usePayrollAgenticPage({ clientId: clientFilter, task: 'employees', onClientChange: changeClientFilter, refresh: () => { void load() } })
  useEffect(() => {
    if (!assistant || !assistant.action || !directoryLoaded || directoryError || assistantAction.current) return
    assistantAction.current = `${assistant.clientId}:${assistant.action}`
    openSalaryTools(assistant.action, employees.filter(row => row.clientId === assistant.clientId && row.isActive))
  }, [assistant?.clientId, assistant?.action, directoryLoaded, directoryError])

  return <section className={`employee-master${view === 'master' ? ' employee-record-page' : ' employee-org-workspace'}`}>
    {!clientScoped && !assistant && <PageHeaderPortal slot="employees-client-controls">
      <div data-testid="employee-client-filter"><PayrollScopeSelect ariaLabel={view === 'org' ? 'Organization chart client' : 'Employee Master client'} placeholder="Select a client" value={clientFilter} onChange={value => changeClientFilter(Number(value))} options={clientScopeOptions} /></div>
    </PageHeaderPortal>}
    {fieldError && <Alert type="error" showIcon message={fieldError} action={<Button onClick={() => setDocumentRevision(value => value + 1)}>Retry</Button>} />}
    {fromEmployeeLinks && view === 'org' && <div className="employee-dashboard-scope"><Tag color="blue">Linked reporting records: {linkedEmployeeLabel}</Tag><Button size="small" onClick={() => changeClientFilter(clientFilter)}>Show full organization</Button></div>}
    {clientFilter > 0 && !directoryLoaded && <div role="status" className="card"><Spin size="small" /> Loading employee directory…</div>}
    {directoryError && <Alert type="error" showIcon message={directoryError} action={<Button onClick={() => { setDirectory(null); void load() }}>Retry</Button>} />}
    {view === 'master' && !clientFilter && <div className="card employee-client-empty"><WorkspaceIcon icon="employees" />Select a client to view employees.</div>}
    {view === 'master' && directoryLoaded && !directoryError && <EmployeeDirectory key={`employee-directory:${clientFilter}`} onEmployeesChanged={load} loadDetailsReferences={editorReferences} managers={managerUsers} components={setup.salaryComponents} templates={setup.salaryStructures} fieldExchange={fieldExchange} configureFields={setFieldClient} onExcelExport={exportEmployees} documentRevision={documentRevision} clients={clients} clientScopeOptions={clientScopeOptions} locations={locations} employees={visibleEmployees} clientFilter={clientFilter} dashboardKey={fromDashboard || fromEmployeeLinks || fromPayroll ? route.key : ''} referenceContext={fromEmployeeLinks || fromPayroll} dashboardFilters={fromPayroll ? `Payroll · Needs review · ${searchParams.get('payPeriod')} · ${visibleEmployees.length} employees` : fromEmployeeLinks ? linkedEmployeeLabel : fromDashboard ? workforceFields.filter(key => searchParams.has(key)).map(key => searchParams.get(key)!).join(' / ') || 'All active employees' : ''} clearDashboard={() => { setClientFilter(clientFilter); setSearchParams({}) }} onNew={newEmployee} onEdit={editEmployee} onDelete={deleteEmployee} onResign={setResignTarget} onDownloadTemplate={downloadTemplate} onBulkTool={openSalaryTools} />}
    {view === 'org' && (!clientFilter || directoryLoaded && !directoryError) && <EmployeeOrgStructure clients={clients} locations={locations} employees={linkedOrgEmployees} lookupEmployees={employees} reference={fromEmployeeLinks && clientFilter ? linkedEmployeeLabel : undefined} clientFilter={clientFilter} setClientFilter={changeClientFilter} />}
    {deleteTarget && <EmployeeLifecycleDialog key={`employee-delete:${deleteTarget.id}`} employee={deleteTarget}
      clientName={clients.find(client => client.id === deleteTarget.clientId)?.name || `Client #${deleteTarget.clientId}`}
      onClose={() => setDeleteTarget(null)} onChanged={load} onResign={row => { setDeleteTarget(null); setResignTarget(row) }} />}
    {resignTarget && <EmployeeResignationAction key={`employee-resign:${resignTarget.id}`} clientId={resignTarget.clientId} employees={[{ id: resignTarget.id, employeeCode: resignTarget.employeeCode, name: `${resignTarget.firstName} ${resignTarget.lastName}`.trim() }]} open hideTrigger onOpenChange={open => { if (!open) setResignTarget(null) }} onSaved={async () => { await load(); notify('Resignation saved. Employment and linked ESS access follow the last working date.', 'success') }} />}
    {modalOpen && <div className="employee-modal-backdrop" onClick={() => { if (!saveInFlight.current) closeModal() }}>
      <section className="employee-modal" role="dialog" aria-modal="true" aria-label="Employee details" aria-busy={savingEmployee} inert={savingEmployee} onClick={event => event.stopPropagation()}>
        {updatedSalary && salaryEdited && <Alert type="warning" showIcon message="This employee’s Basic Pay changed while you were editing."
          action={employee.clientId === updatedSalary.clientId
            ? <Button size="small" onClick={() => refreshEditorSalary(updatedSalary)}>Reload saved Basic Pay</Button>
            : <Button size="small" onClick={() => void editEmployee(updatedSalary, employeeInfotype)}>Reload employee and discard edits</Button>} />}
        <EmployeePanel dirty={editKind !== 'none'} saving={savingEmployee} saveError={saveError} clientScoped={clientScoped} employee={employee} setEmployeeCode={code => setEmployee(current => ({ ...current, employeeCode: code }))} setEmployee={row => setEmployee(normalizeEmployeeSalary(row, salaryOverrides))} employeeInfotype={employeeInfotype} setEmployeeInfotype={value => { setEmployeeInfotype(value as EmployeeInfotypeCode); setChangeReason('') }} changeReason={changeReason} setChangeReason={setChangeReason} clients={clients} locations={locations} managerUsers={managerUsers} templates={setup.salaryStructures} salaryComponents={setup.salaryComponents} deps={deps} desigs={desigs} grades={grades} skillCategories={skillCategories} employmentTypes={employmentTypes} applyClient={applyClient} applyStructure={applyStructure} applyCtc={applyCtc} structureComponents={structureComponents} savedAmounts={rawEmployeeSalary} salaryOverrides={salaryOverrides} empLine={empLine} saveEmployee={saveEmployee} closeModal={closeModal} infotypes={infotypes} onProfileSaved={() => { void loadEmployeeHistory(employee.id); notifyEmployeeMasterSaved(employee.clientId, { payrollEligibilityChanged: true }); notify('Salary profile saved.', 'success') }} runEmployeeAction={runEmployeeAction} />
      </section>
    </div>}
    {assignmentClient === clientFilter && clientFilter > 0 && <EmployeeBulkSalaryAssignmentModal initialTemplateId={assistant?.templateId ? String(assistant.templateId) : undefined} key={`salary-assignment:${clientFilter}`} clientId={clientFilter} clientName={clients.find(row => row.id === clientFilter)?.name ?? ''} employees={assignmentEmployees} locations={locations} filtered={filteredAssignment} templates={bulkSalaryTemplates} canRemoveTestPayroll={canRemoveTestPayroll} loading={bulkSalaryLoading || !directoryLoaded} onCancel={() => setAssignmentClient(undefined)} onAssign={reviewSalaryAssignment} />}
    {payrollUpload && <BulkWorkbookModal title={`Needs review · ${searchParams.get('payPeriod')} · ${visibleEmployees.length} employees`}
      defaultIncludeExisting updatesOnly accept=".xlsx" onClose={closePayrollUpload}
      hint="Download this employee update template, keep the IDs and codes, then upload it here. Review changes before importing."
      onDownload={() => downloadTemplate('update', undefined, undefined, true)}
      onUpload={async file => {
        checkPayrollReviewUpload(await parseImportPreviewSheets(file), visibleEmployees)
        if (currentClientFilter.current !== clientFilter || currentDataScope.current !== dataScope) return
        await reviewTemplateEmployeeUpload(file, 'update', undefined, false)
        if (currentClientFilter.current === clientFilter && currentDataScope.current === dataScope) closePayrollUpload()
      }} />}
    {workbookClient === clientFilter && <EmployeeBulkWorkbookModal key={`${dataScope}:${clientFilter}`}
      clientName={clients.find(row => row.id === clientFilter)?.name ?? ''}
      onClose={() => setWorkbookClient(undefined)}
      onDownload={includeExisting => downloadTemplate(includeExisting ? 'update' : 'insert', undefined, undefined, true)}
      onUpload={async file => { await reviewTemplateEmployeeUpload(file, 'upsert', undefined, false); setWorkbookClient(undefined) }}
      onDeactivate={async file => {
        const changes = await prepareEmployeeDeactivations(file, clientFilter, employees)
        if (currentClientFilter.current !== clientFilter || currentDataScope.current !== dataScope) return
        await reviewTemplateEmployeeUpload(changes, 'update', undefined, false)
        if (currentClientFilter.current === clientFilter && currentDataScope.current === dataScope) setWorkbookClient(undefined)
      }}
      onMap={() => { setWorkbookClient(undefined); openSalaryTools('insert') }} />}
    {salaryComponentsClient === clientFilter && clientFilter > 0 && session?.user.isActive && session.user.permissions.includes('employees.manage') && <EmployeeBulkSalaryComponents key={`salary-inputs:${dataScope}:${clientFilter}`}
      clientId={clientFilter} clientName={clients.find(row => row.id === clientFilter)?.name || ''} onClose={() => setSalaryComponentsClient(undefined)} onPrepared={async (file, unchangedRows) => {
        if (currentClientFilter.current !== clientFilter || currentDataScope.current !== dataScope) return
        await previewEmployeeUpload(file, {}, 'update', false, undefined, unchangedRows)
        if (currentClientFilter.current === clientFilter && currentDataScope.current === dataScope) setSalaryComponentsClient(undefined)
      }} />}
    {rosterFile?.clientId === clientFilter && rosterFile.scope === dataScope && session?.user.permissions.includes('employees.manage') && <EmployeeRosterReconciliation key={`employee-roster:${dataScope}:${clientFilter}`} open={!importReview && !preview.open && !previewImporting && !importReviewBusy} clientId={clientFilter} clientName={clients.find(row => row.id === clientFilter)?.name || ''} file={rosterFile.file}
      codePrefix={employeeDraftPrefix(employees.filter(row => row.clientId === clientFilter).map(row => row.employeeCode), clients.find(row => row.id === clientFilter)?.code || '')}
      onClose={() => setRosterFile(null)} onChanged={async () => { await load(); notifyEmployeeMasterSaved(clientFilter) }}
      onExportAll={() => exportEmployees(employees.filter(row => row.clientId === clientFilter && row.isActive))}
      onEditUpload={file => { setImportReview(null); setRosterFile(null); void previewEmployeeUpload(file, {}, 'upsert', true) }}
      onReviewImport={(file, review) => {
        if (rosterFile.recurringSalaryImport && review.supportsRecurringSalaryInputs !== true) {
          notify('The API needs the recurring Basic Pay update. Deploy the updated API and review the selection again.', 'error')
          return
        }
        setImportReviewError('')
        setImportReview({ file, clientId: clientFilter, operation: 'upsert', mappedSalaryImport: rosterFile.recurringSalaryImport, review: normalizeEmployeeImportPreflight(review) })
      }}
      onRehire={id => { const row = employees.find(employee => employee.id === id && employee.clientId === clientFilter); if (!row) { notify('Refresh Employee Master to review this returning employee.', 'warning'); return }; setRosterFile(null); void editEmployee(row, '0000') }} />}
    {bulkMapperOpen && <SmartBulkUploadMapper key={`employee-mapper:${dataScope}:${clientFilter}`} open clientId={clientFilter} initialOperation={bulkOperation} definition={bulkDefinition} resolveEmployeeCodesOnReview={reconcileUpload} initialSalaryTemplateId={assistant?.templateId ? String(assistant.templateId) : preferredSalaryTemplate} salaryTemplates={configuredBulkSalaryTemplates} salaryComponents={setup.salaryComponents} salaryLoading={bulkSalaryLoading} clientCode={clients.find(client => client.id === clientFilter)?.code ?? ''} existingEmployeeCodes={employees.filter(row => row.clientId === clientFilter).map(row => row.employeeCode)} onCancel={() => setBulkMapperOpen(false)} onPrepared={reviewMappedEmployeeUpload} onTemplateFile={reviewTemplateEmployeeUpload} onDownloadTemplate={downloadTemplate}
      onDownloadPayrollTemplate={!reconcileUpload ? downloadPayrollTemplate : undefined} onPayrollTemplateFile={!reconcileUpload ? reviewPayrollEmployeeUpload : undefined}
      onCreateSalaryTemplate={!assistant && canConfigureSalaryTemplates ? () => window.location.assign(`/settings/salary-templates?clientId=${clientFilter}`) : undefined} />}
    <Modal title="Salary template required" open={salarySetupGuide > 0 && salarySetupGuide === clientFilter} onCancel={() => setSalarySetupGuide(0)} footer={<Space><Button onClick={() => setSalarySetupGuide(0)}>Close</Button>{canConfigureSalaryTemplates && <Button type="primary" href={`/settings/salary-templates?clientId=${clientFilter}`}>Add salary template</Button>}</Space>}>
      <Alert type="info" showIcon message="Kindly add a salary template first." description={canConfigureSalaryTemplates ? 'Configure this client’s salary components and formulas, then download the employee template with its salary input columns.' : 'Ask an administrator to configure this client’s salary template before uploading new employees.'} />
    </Modal>
    <Modal title="Choose salary template" open={!!templateDownloadChoice && templateDownloadChoice.clientId === clientFilter} onCancel={() => setTemplateDownloadChoice(null)} okText="Download template" okButtonProps={{ disabled: !templateDownloadId }} onOk={() => {
      const choice = templateDownloadChoice
      if (!choice || choice.clientId !== clientFilter || !templateDownloadId) return
      setTemplateDownloadChoice(null)
      void downloadTemplate(choice.operation, choice.selectedFieldCodes, templateDownloadId)
    }}>
      <p>Choose which saved template’s salary inputs to include in the employee workbook.</p>
      <Select aria-label="Salary template for employee download" style={{ width: '100%' }} showSearch optionFilterProp="label" value={templateDownloadId} placeholder="Select salary template" options={(templateDownloadChoice?.templates ?? []).map(template => ({ value: String(template.id), label: template.name }))} onChange={setTemplateDownloadId} />
    </Modal>
    <Drawer rootClassName="employee-field-configuration-drawer" title="Configure employee fields" open={fieldClient > 0} width="min(1200px, 98vw)" onClose={() => { setFieldClient(0); setDocumentRevision(value => value + 1) }} destroyOnClose><RecruitmentFormBuilder employeeMode initialClientId={fieldClient} clientScopeManaged onSaved={() => setDocumentRevision(value => value + 1)} /></Drawer>
    <EmployeeImportJobProgress tracked={visibleJob} previewError={uploadError} open={jobOpen} onClose={() => {
      if (uploadError) setUploadError(undefined)
      else setJobOpen(false)
    }} onFinished={(job, cleanup) => {
        if (!visibleJob || job.jobId !== visibleJob.id) return
        if (job.inserted || job.updated || job.state === 'Failed') {
        if (!visibleJob.assignment) {
          readers()?.invalidateEditor()
          void readers()?.load(['locations'])
        }
          notifyEmployeeMasterSaved(visibleJob.clientId, cleanup && job.updated > 0 && job.state === 'Completed')
          const templateId = job.state === 'Completed' && visibleJob.assignment?.rosterTemplateId
          setLastAssignedTemplate(templateId ? { scope: dataScope, client: visibleJob.clientId, id: templateId } : undefined)
        }
        window.dispatchEvent(new Event('hrms:actions-changed'))
      }} />
    {employeePreviewSource?.salaryInputsOnly && previewImportError && <Modal open centered width={780}
      title="Check salary updates" onCancel={() => setPreviewImportError('')} footer={<Button onClick={() => setPreviewImportError('')}>Close</Button>}>
      <Alert type="error" showIcon style={{ fontSize: 17, padding: 22 }} message={previewImportError} />
    </Modal>}
    <BulkUploadPreviewModal preview={preview} importing={previewImporting} importError={employeePreviewSource?.salaryInputsOnly ? '' : previewImportError} syncEmployeeCtc reviewEmployeeDuplicates
      reviewEmployeeIssues={!!employeePreviewSource && !employeePreviewSource.reconcile && !employeePreviewSource.salaryInputsOnly}
      confirmText={employeePreviewSource?.reconcile ? 'Compare client list' : undefined}
      readyMessage={employeePreviewSource?.reconcile ? 'Continue to compare this file with the complete client roster. Blank employee codes are resolved there; no employees are saved by comparison.' : employeePreviewSource?.salaryInputsOnly ? 'Review the changed amounts and click Update Basic Pay. Blank cells keep their current values. To edit an amount, change it in Excel and upload again.' : undefined}
      validateSheet={data => validateEmployeePreviewSheet(data, employeePreviewSource?.operation ?? 'update', employeePreviewSource?.reconcile)} onCancel={() => { setPreview(emptyBulkUploadPreview); setPreviewImportError(''); setMappedPreviewColumns({}); setEmployeePreviewSource(null) }} onConfirm={draft => void confirmEmployeePreview(draft)} onResolveDuplicates={(mode, sheetName, draft) => void resolveEmployeeDuplicates(mode, sheetName, draft)}
      renderCellExtra={(sheet, rowIndex, colIndex, change, sheets) => {
        if (employeePreviewSource?.clientId !== clientFilter || colIndex !== employeeCodeColumn(sheet.headers)) return null
        const candidates = employeeCodeHintsForRow(employeeCodeHints, clientFilter, sheet, rowIndex)
        if (!candidates.length) return null
        const otherCodes = sheets.filter(other => other !== sheet).flatMap(other => {
          const column = employeeCodeColumn(other.headers)
          return column < 0 ? [] : other.rows.map(row => row[column] ?? '')
        })
        const clientCodes = employees.filter(employee => employee.clientId === clientFilter).map(employee => employee.employeeCode)
        const reserved = [...clientCodes, ...(employeeCodeHints?.reserved ?? []), ...otherCodes, ...sheet.rows.map(row => row[colIndex] ?? '')]
        const prefix = employeeCodeHints?.prefix || employeePreviewSource.deferredEmployeeCodeGeneration?.prefix || employeeDraftPrefix(clientCodes, clients.find(client => client.id === clientFilter)?.code || '')
        const newCode = employeePreviewSource.operation !== 'update' && prefix && canConfirmNewEmployeeFromHints(employeeCodeHints, clientFilter, sheet, rowIndex)
          ? nextEmployeeCodePreview(prefix, employeePreviewSource.deferredEmployeeCodeGeneration?.digits ?? inferEmployeeCodeDigits(prefix, reserved), reserved) : undefined
        return <EmployeePreviewCodeCandidates candidates={candidates} rowNumber={rowIndex + 2} disabled={previewImporting}
          newEmployeeCode={newCode || undefined} onConfirmNew={change}
          isUsed={code => employeeCodeSuggestionUsed(code, sheet.rows, colIndex, rowIndex, otherCodes)} onSelect={change} />
      }}
      renderSheetTools={(sheet, applyRows, sheets) => <>{!!employeePreviewSource?.excludedEmployeeRows?.length && <Alert type="info" showIcon message={`${employeePreviewSource.excludedEmployeeRows.length} summary/footer row(s) excluded from employee import`} description={employeePreviewSource.excludedEmployeeRows.slice(0, 5).map(row => `Row ${row.rowNumber}: ${row.label} · ${row.reason}`).join(' ')} />}{employeePreviewSource && !employeePreviewSource.reconcile && employeePreviewSource.clientId === clientFilter && !/^000[12689]\b/i.test(sheet.name.trim()) && <EmployeePreviewCodes
        key={`${dataScope}:${clientFilter}:${employeePreviewSource.fileName}:${sheet.name}`} sheet={sheet} clientId={clientFilter} operation={employeePreviewSource.operation}
        onHints={setEmployeeCodeHints}
        autoResolve={!!employeePreviewSource.deferredEmployeeCodeGeneration} autoResolveKey={`${dataScope}:${clientFilter}:${employeePreviewSource.fileName}:${sheet.name}`}
        initialPrefix={employeePreviewSource.deferredEmployeeCodeGeneration?.prefix} codeDigits={employeePreviewSource.deferredEmployeeCodeGeneration?.digits}
        clientCode={clients.find(client => client.id === clientFilter)?.code ?? ''} reserved={[...employees.filter(employee => employee.clientId === clientFilter).map(employee => employee.employeeCode),
          ...sheets.filter(other => other !== sheet).flatMap(other => {
            const index = employeeCodeColumn(other.headers)
            return index < 0 ? [] : other.rows.map(row => row[index] ?? '')
          })]}
        onApply={(rows, operation) => {
          applyRows(rows, data => validateEmployeePreviewSheet(data, operation))
          if (operation !== employeePreviewSource.operation) setEmployeePreviewSource({ ...employeePreviewSource, operation })
        }} />}
        {employeePreviewSource && !employeePreviewSource.reconcile && !employeePreviewSource.salaryInputsOnly &&
          employeePreviewSource.clientId === clientFilter && sheets.length === 1 && !/^000[12689]\b/i.test(sheet.name.trim()) &&
          <EmployeeImportChecks sheet={sheet} clientId={clientFilter} operation={employeePreviewSource.operation} />}
      </>} />
    {masterStep && masterStep.clientId === clientFilter && <BulkMasterResolution key={masterStep.review.reviewToken}
      review={masterStep.plan} clientName={clients.find(c => c.id === clientFilter)?.name || 'Selected client'}
      rowLabels={new Map(masterStep.review.rows.map(r => [r.rowNumber, [r.importedEmployeeName, r.proposedEmployeeCode].filter(Boolean).join(' · ')]))}
      busy={importReviewBusy} error={importReviewError} onContinue={choices => void resolveMasters(choices)}
      onCancel={() => {
        if (!employeePreviewSource) setEmployeePreviewSource({ clientId: masterStep.clientId, operation: masterStep.operation,
          sheets: [], fileName: masterStep.draft.fileName, reconcile: false, salaryInputsOnly: false })
        setMasterStep(null)
        setPreview({ ...masterStep.draft, open: true })
      }} />}
    {finalStep && finalStep.context.clientId === clientFilter && <Modal centered open title="Confirm employee import" okText="Import employees"
      maskClosable={false} closable={!importReviewBusy} cancelButtonProps={{ disabled: importReviewBusy }} confirmLoading={importReviewBusy}
      onCancel={() => { if (!importReviewBusy) setFinalStep(null) }}
      onOk={() => void confirmEmployeeImportReview(finalStep.decisions, finalStep.context)}>
      {importReviewError && <Alert type="error" showIcon message={importReviewError} />}
      <p><strong>{clients.find(c => c.id === clientFilter)?.name}</strong> · {finalStep.context.draft?.fileName}</p>
      <p><strong>{finalStep.context.review.totalRows - finalStep.decisions.filter(d => d.action === 'skip').length} rows ready</strong>
        {' · '}{(finalStep.context.draft?.masters?.exported ?? 0) + finalStep.decisions.filter(d => d.action === 'skip').length} skipped</p>
      <p>Import these employees and apply the master choices used by the included rows?</p>
    </Modal>}
    {managerSheet && importReview?.draft && managerGroups.length > 0 && !importReview.showExceptions ?
      <ImportReportingManagers key={importReview.review.reviewToken} groups={managerGroups} sheet={managerSheet}
        clientId={clientFilter} clientName={clients.find(c => c.id === clientFilter)?.name || 'Selected client'}
        canAdd={!!session?.user.permissions.includes('security.manage') || !!session?.user.clientId && session.user.permissions.includes('client.users.manage')}
        onOtherChoices={() => setImportReview({ ...importReview, showExceptions: true })}
        onContinue={async corrected => {
          const { clientId, operation, draft } = importReview
          if (!draft || currentClientFilter.current !== clientId || currentDataScope.current !== dataScope) return
          const sheet = { ...managerSheet, ...corrected, issues: validateEmployeePreviewSheet({ ...managerSheet, ...corrected }, operation) }
          const next = { ...draft, ...corrected, sheets: [sheet], issues: sheet.issues, masters: draft.masters ?? { approvals: [], exported: 0 } }
          await reviewEmployeeImportIdentity(employeePreviewFile(next, [], draft.fileName), clientId, operation, next)
        }} />
    : <EmployeeImportReviewModal key={importReview?.sessionKey ?? importReview?.review.reviewToken ?? 'closed'} open={Boolean(importReview)} fileName={importReview?.file.name ?? ''} mappedSalaryImport={importReview?.mappedSalaryImport} operation={importReview?.operation ?? 'upsert'} review={importReview?.review ?? null} busy={importReviewBusy} startError={importReviewError}
      onResolveManagers={managerGroups.length && importReview ? () => setImportReview({ ...importReview, showExceptions: false }) : undefined}
      onDownloadIssues={importReview && importReview.clientId === clientFilter ? rows => downloadEmployeeIssues(importReview.file, rows) : undefined}
      uploadSheet={importReview?.draft?.sheets?.[0]} onClearConflicts={clearImportConflicts}
      onCancel={() => setImportReview(null)} onConfirm={decisions => void confirmEmployeeImportReview(decisions)} />}
  </section>
}

function employeePreflightNeedsReview(review: EmployeeImportPreflight) {
  if (review.requiresConfirmation) return true
  return review.rows.some(row => {
    const status = String(row.matchStatus || '').toLowerCase().replace(/[^a-z0-9]/g, '')
    const reasons = row.matchReasons.map(reason => String(reason || '').toLowerCase().replace(/[^a-z0-9]/g, ''))
    const identifierMatch = ['matchedbyidentifier', 'identifiermatch', 'secondaryidentifier', 'identitymatch'].some(value => status.includes(value))
      || reasons.some(reason => ['mobile', 'phone', 'aadhaar', 'aadhar', 'pan', 'bankaccount', 'nameaddress'].some(value => reason.includes(value)))
    const conflict = ['conflict', 'blocked', 'ambiguous', 'multiple'].some(value => status.includes(value))
    const probable = ['probable', 'possible', 'similar', 'nameaddress'].some(value => status.includes(value))
    return conflict
      || probable
      || identifierMatch
      || Boolean(row.canResolveConflict)
      || (row.candidateEmployees?.length ?? 0) > 1
      || row.blockingReasons.length > 0
      || row.changes.some(change => change.sensitive || change.payrollImpact || sensitiveEmployeeImportField(change.field || change.label))
  })
}

function sensitiveEmployeeImportField(value: string) {
  const key = String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '')
  return ['mobile', 'phone', 'aadhaar', 'aadhar', 'pan', 'bank', 'ifsc', 'salary', 'ctc', 'payment', 'portalaccess', 'active', 'workemail'].some(field => key.includes(field))
}

function EmployeeOrgStructure(p: { clients: EmployeeDirectoryClient[]; locations: WorkLocation[]; employees: Employee[]; clientFilter: number; setClientFilter: (id: number) => void; reference?: string; lookupEmployees?: Employee[] }) {
  const [orientation, setOrientation] = useState<'vertical' | 'horizontal'>('vertical')
  const [selectedEmployee, setSelectedEmployee] = useState<Employee | null>(null)
  const detailEmployee = selectedEmployee && (!p.clientFilter || selectedEmployee.clientId === p.clientFilter)
    ? p.employees.find(row => row.id === selectedEmployee.id && row.clientId === selectedEmployee.clientId) : undefined
  const clientRows = p.clients.filter(client => !p.clientFilter || client.id === p.clientFilter)
  const clientSummaries = p.clients.map(client => ({ client, count: client.activeEmployeeCount ?? 0 }))
  const teamEmployees = useMemo(() => p.employees.filter(row => row.clientId === p.clientFilter), [p.employees, p.clientFilter])
  return <section className="employee-org-page">
    {!!p.clientFilter && !p.reference && <>
      <PageHeaderPortal slot="employees-view-controls"><Segmented aria-label="Chart layout" value={orientation} onChange={value => setOrientation(value === 'horizontal' ? 'horizontal' : 'vertical')} options={[
        { value: 'vertical', label: 'Vertical', icon: <ApartmentOutlined /> },
        { value: 'horizontal', label: 'Horizontal', icon: <NodeIndexOutlined /> },
      ]} /></PageHeaderPortal>
    </>}
    <div className="employee-org-client-list">
      {p.reference ? <DataTable rows={p.employees} getRowId={row => row.id} title="Reporting links" emptyText="No active reporting employees remain for this reference." exportFileName="employee-reporting-links" actions={row => <Button size="small" onClick={() => setSelectedEmployee(row)}>View details</Button>} columns={[
        { key: 'employeeCode', label: 'Employee code' },
        { key: 'name', label: 'Employee', value: row => `${row.firstName} ${row.lastName}`.trim() },
        { key: 'department', label: 'Department' }, { key: 'designation', label: 'Designation' },
        { key: 'location', label: 'Work location', value: row => workLocationName(p.locations, row.workLocationId) },
        { key: 'manager', label: 'Reporting manager', value: row => employeeOrgManagerName(row, p.lookupEmployees || p.employees) },
        { key: 'reportingManagerUserId', label: 'Manager login reference' }
      ]} /> : !p.clientFilter ? <div className="employee-org-overview" aria-label="Client organization overview">
        <div className="employee-org-overview-copy"><b>Choose a client hierarchy</b><span>{clientRows.length} clients · {clientSummaries.reduce((total, { count }) => total + count, 0)} employees</span></div>
        <div className="employee-org-overview-grid">
          {clientSummaries.map(({ client, count }) => <button type="button" key={client.id} data-employee-count={count} aria-label={`Open ${client.name} hierarchy, ${count} employees`} onClick={() => p.setClientFilter(client.id)}>
            <span>{client.code || 'Client'}</span><strong>{client.name}</strong><b>{count} employee{count === 1 ? '' : 's'}</b><small>Open hierarchy</small>
          </button>)}
        </div>
      </div> : clientRows.map(client => <ClientOrgChart key={client.id} client={client} employees={teamEmployees} locations={p.locations} orientation={orientation} onSelectEmployee={setSelectedEmployee} />)}
      {!clientRows.length && <p className="empty">No client found for org structure.</p>}
    </div>
    {detailEmployee && <EmployeeOrgDetails employee={detailEmployee} clients={p.clients} locations={p.locations} employees={p.lookupEmployees || p.employees} onClose={() => setSelectedEmployee(null)} />}
  </section>
}

function ClientOrgChart(p: { client: Client; employees: Employee[]; locations: WorkLocation[]; orientation: 'vertical' | 'horizontal'; onSelectEmployee: (employee: Employee) => void }) {
  const [zoom, setZoom] = useState(100)
  const [fit, setFit] = useState<{ width: number; height: number; left: number; columns: number } | null>(null)
  const userId = useAuthSession()?.user.id
  const scope = `employees.org:${userId}:${p.client.id}`
  const [savedTeam, setTeam] = useSessionPreference(`${scope}:team`, '')
  const [savedLocation, setLocation] = useSessionPreference(`${scope}:location`, 'all')
  const activeCount = p.employees.filter(employee => employee.clientId === p.client.id && employee.isActive).length
  const roots = useMemo(() => buildEmployeeOrgHierarchy(p.client.id, p.employees), [p.client.id, p.employees])
  const locationOptions = useMemo(() => orgWorkLocationOptions(p.client.id, p.employees, p.locations), [p.client.id, p.employees, p.locations])
  const workLocation = locationOptions.some(option => option.value === savedLocation) ? savedLocation : 'all'
  const locationId = workLocation === 'all' ? null : Number(workLocation)
  const teams = useMemo(() => orgTeamsAtLocation(roots, locationId), [roots, locationId])
  const rootSelection = savedTeam === 'all' || roots.some(node => node.key === savedTeam) ? savedTeam : roots[0]?.key ?? 'all'
  const selectedTeams = useMemo(() => teams.filter(team => team.count && (rootSelection === 'all' || team.root.key === rootSelection)), [teams, rootSelection])
  const selectedRoots = useMemo(() => selectedTeams.map(team => team.root), [selectedTeams])
  const renderedRoots = useMemo(() => selectedRoots.map(node =>
    <OrgNode key={node.key} node={node} locations={p.locations} onSelectEmployee={p.onSelectEmployee} />
  ), [selectedRoots, p.locations, p.onSelectEmployee])
  const matchedCount = selectedTeams.reduce((sum, team) => sum + team.count, 0)
  const canvas = useRef<HTMLDivElement>(null)
  const tree = useRef<HTMLDivElement>(null)
  const hasTree = selectedRoots.length > 0
  const changeZoom = (step: number) => {
    setFit(null)
    setZoom(current => Math.min(160, Math.max(1, current + step)))
  }
  const fitChart = () => {
    const panel = canvas.current, chart = tree.current
    if (!panel || !chart || !panel.clientWidth || !panel.clientHeight) return
    if (fit) { panel.scrollTo(0, 0); return }
    const availableWidth = panel.clientWidth, availableHeight = panel.clientHeight
    // Arrange the overview at the canvas aspect ratio before scaling it. Only
    // this width change needs a layout pass, even with hundreds of employees.
    const width = Math.max(availableWidth, Math.round(Math.sqrt(chart.offsetWidth * chart.offsetHeight * availableWidth / availableHeight)))
    const columns = Math.min(chart.childElementCount, Math.max(1, Math.round(width / availableWidth)))
    chart.style.width = width + 'px'
    chart.style.gridTemplateColumns = `repeat(${columns}, minmax(0, 1fr))`
    chart.style.zoom = '1'
    const logicalWidth = Math.max(width, chart.scrollWidth), logicalHeight = chart.offsetHeight
    const percentage = Math.max(1, Math.floor(100 * Math.min(1, availableWidth / logicalWidth, availableHeight / logicalHeight)))
    const scale = percentage / 100
    setFit({ width, height: Math.ceil(logicalHeight * scale), left: Math.max(0, (availableWidth - logicalWidth * scale) / 2), columns })
    setZoom(percentage)
    panel.scrollTo(0, 0)
  }
  useEffect(() => {
    const panel = canvas.current
    if (!panel) return
    const wheel = (event: WheelEvent) => {
      if ((!event.ctrlKey && !event.metaKey) || !event.deltaY) return
      event.preventDefault()
      changeZoom(event.deltaY > 0 ? -5 : 5)
    }
    panel.addEventListener('wheel', wheel, { passive: false })
    return () => panel.removeEventListener('wheel', wheel)
  }, [hasTree])
  useLayoutEffect(() => {
    const panel = canvas.current
    if (fit) { setFit(null); setZoom(100) }
    if (rootSelection === 'all') { panel?.scrollTo(0, 0); return }
    const rootTile = panel?.querySelector('.employee-org-tree > .employee-org-node > .employee-org-tile')
    if (!panel || !rootTile) return
    const tile = rootTile.getBoundingClientRect(), viewport = panel.getBoundingClientRect()
    panel.scrollLeft += tile.left - viewport.left + (tile.width - panel.clientWidth) / 2
    panel.scrollTop = Math.max(0, panel.scrollTop + tile.top - viewport.top - 18)
  }, [rootSelection, locationId, selectedRoots, p.orientation])
  const fitted = Boolean(fit)
  useEffect(() => {
    const panel = canvas.current
    if (!fitted || !panel) return
    const width = panel.offsetWidth, height = panel.offsetHeight
    const observer = new ResizeObserver(() => {
      if (panel.offsetWidth !== width || panel.offsetHeight !== height) { setFit(null); setZoom(100) }
    })
    observer.observe(panel)
    return () => observer.disconnect()
  }, [fitted])
  return <section className="employee-org-client">
    {hasTree && <PageHeaderPortal slot="employees-page-controls"><Space size="small" className="employee-chart-scale">
      <Button aria-label="Zoom out" title="Zoom out" icon={<ZoomOutOutlined />} disabled={zoom <= 1} onClick={() => changeZoom(-10)} />
      <span>{zoom}%</span>
      <Button aria-label="Zoom in" title="Zoom in" icon={<ZoomInOutlined />} disabled={zoom >= 160} onClick={() => changeZoom(10)} />
      <Button aria-label="Fit" title="Fit the selected hierarchy in the chart" icon={<AimOutlined />} onClick={fitChart}>Fit</Button>
    </Space></PageHeaderPortal>}
    <div className="employee-chart-filterbar">
      <div className="employee-org-client-title">
        <h3>{p.client.name}</h3>
        <span>{matchedCount === activeCount ? activeCount : `${matchedCount} of ${activeCount}`} employee{activeCount === 1 ? '' : 's'}</span>
      </div>
      {roots.length > 0 && <div className="employee-org-root-control">
        <label><span>Reporting team</span><SearchSelect testId="org-reporting-team" value={rootSelection} onChange={setTeam} options={[
          { value: 'all', label: 'All reporting teams' },
          ...teams.map(({ root, count }) => ({ value: root.key, label: `${root.label}${root.employee ? ` · ${root.employee.employeeCode}` : ''} (${count})` })),
        ]} /></label>
        <label><span>Work location</span><SearchSelect testId="org-work-location" value={workLocation} onChange={setLocation} options={locationOptions} /></label>
      </div>}
    </div>
    {hasTree ? <div ref={canvas} className={`employee-org-canvas${matchedCount <= 3 ? ' compact' : ''}`}>
      <div style={fit ? { overflow: 'clip', height: fit.height } : undefined}>
        <div ref={tree} className={`employee-org-tree ${p.orientation}`} style={fit ? {
          width: fit.width, gridTemplateColumns: `repeat(${fit.columns}, minmax(0, 1fr))`,
          zoom: 1, transformOrigin: 'top left', transform: `translateX(${fit.left}px) scale(${zoom / 100})`,
        } : { zoom: zoom / 100 }}>
          {renderedRoots}
        </div>
      </div>
    </div> : <p className="empty">{activeCount ? 'No employees match the selected team and work location.' : 'No active employees available for this client.'}</p>}
  </section>
}

function OrgNode(p: { node: OrgBranch; locations: WorkLocation[]; onSelectEmployee: (employee: Employee) => void }) {
  const { employee, representative, label, children } = p.node
  const smallTeamSize = children.length > 0 && children.length <= 3 && children.every(child => !child.children.length) ? children.length : undefined
  return <div className={`employee-org-node${children.length ? ' has-reports' : ''}`} data-small-team={smallTeamSize}>
    {employee ? <EmployeeOrgTile employee={employee} locationName={workLocationName(p.locations, employee.workLocationId)} childCount={children.length} onClick={() => p.onSelectEmployee(employee)} />
      : <div className="employee-org-tile employee-org-manager-tile">
        <span className="employee-org-avatar">{representative ? <ReportingManagerPhoto employeeId={representative.id} clientId={representative.clientId}
          managerUserId={representative.reportingManagerPhotoUserId} managerEmployeeId={representative.reportingManagerPhotoEmployeeId}
          personName={label} hasPhoto={representative.reportingManagerHasPhoto} canUpload={false} size={32} /> : <ApartmentOutlined />}</span>
        <div className="employee-org-info"><strong>{label}</strong><small>{representative ? 'Reporting manager' : 'Employees'}</small></div>
        <b title={`${children.length} direct reports`} aria-label={`${children.length} direct reports`}>{children.length}</b>
      </div>}
    {children.length > 0 && <div className="employee-org-children" role="group" aria-label={label}>
      {children.map(child => <OrgNode key={child.key} node={child} locations={p.locations} onSelectEmployee={p.onSelectEmployee} />)}
    </div>}
  </div>
}

function EmployeeOrgTile(p: { employee: Employee; locationName: string; childCount: number; onClick: () => void }) {
  const name = `${p.employee.firstName} ${p.employee.lastName}`.trim() || p.employee.employeeCode
  const canEditPhoto = Boolean(useAuthSession()?.user.permissions.includes('employees.manage'))
  const details = [name, p.employee.employeeCode, p.employee.designation, p.employee.department, p.locationName].filter(Boolean).join(' · ')
  return <div className="employee-org-tile" title={details}>
    <span className="employee-org-avatar"><EmployeeMasterPhoto employeeId={p.employee.id} personName={name} hasPhoto={p.employee.hasPhoto}
      canUpload={canEditPhoto} canReplace={canEditPhoto} size={32} onUploaded={() => notifyEmployeeMasterSaved(p.employee.clientId)} /></span>
    <button type="button" className="employee-org-info" aria-label={`View ${name}, ${p.employee.employeeCode}`} onClick={p.onClick}>
      <strong>{name}</strong>
      <span>{p.employee.employeeCode}</span>
    </button>
    {p.childCount > 0 && <b title={`${p.childCount} direct reports`} aria-label={`${p.childCount} direct reports`}>{p.childCount}</b>}
  </div>
}

function EmployeeOrgDetails(p: { employee: Employee; clients: Client[]; locations: WorkLocation[]; employees: Employee[]; onClose: () => void }) {
  const name = `${p.employee.firstName} ${p.employee.lastName}`.trim() || p.employee.employeeCode
  const managerName = employeeOrgManagerName(p.employee, p.employees)
  const rows = [
    ['Employee code', p.employee.employeeCode],
    ['Client', p.clients.find(client => client.id === p.employee.clientId)?.name || '-'],
    ['Work location', workLocationName(p.locations, p.employee.workLocationId) || '-'],
    ['Department', p.employee.department || '-'],
    ['Designation', p.employee.designation || '-'],
    ['Grade', p.employee.grade || '-'],
    ['Reporting manager', managerName],
    ['Joining date', p.employee.dateOfJoining || '-'],
    ['Work email', p.employee.workEmail || '-'],
    ['Portal access', p.employee.portalAccess ? 'Enabled' : 'Disabled']
  ]
  return <div className="employee-org-detail-backdrop" onClick={p.onClose}>
    <section className="employee-org-detail" role="dialog" aria-modal="true" aria-label="Employee org details" onClick={event => event.stopPropagation()}>
      <header><div><span>Employee details</span><h3>{name}</h3><p>{p.employee.employeeCode} / {p.employee.designation || 'Designation not assigned'}</p></div><button type="button" onClick={p.onClose}>Close</button></header>
      <div className="employee-org-detail-grid">{rows.map(([label, value]) => <div key={label}><span>{label}</span><b>{value}</b></div>)}</div>
    </section>
  </div>
}

type EmployeePreviewData = ImportPreviewData & { issues: ImportPreviewIssue[]; sheets: BulkUploadPreviewSheet[]; sourceSheets: ImportPreviewSheet[]; clientId?: number; excludedEmployeeRows: NonNullable<PreparedBulkImport['excludedEmployeeRows']> }

async function parseEmployeePreviewData(file: File, operation: BulkImportOperation, allowBlankCodes = false, customFields: EmployeeFieldExchange['fields'] = [], salaryInputsOnly = false): Promise<EmployeePreviewData> {
  const excludedEmployeeRows: EmployeePreviewData['excludedEmployeeRows'] = []
  const uploaded = await parseImportPreviewSheets(file)
  const hasEmployees = uploaded.some(sheet => sheet.name.trim().toLowerCase() === 'employees')
  const sheets = uploaded.filter(sheet => !hasEmployees || sheet.name.trim().toLowerCase() !== 'findings').map(sheet => {
    if (['references', 'reference', 'masters', 'instructions'].includes(sheet.name.trim().toLowerCase())) return sheet
    const filtered = filterEmployeeSummaryRows(stripEmployeeCalculatedColumns(sheet))
    excludedEmployeeRows.push(...filtered.excluded)
    return filtered.sheet
  })
  const clientId = employeeClientIdFromSheets(sheets)
  const importSheets = sheets.filter(sheet => !['references', 'reference', 'masters', 'instructions'].includes(sheet.name.trim().toLowerCase()) && sheet.rows.length)
  const displayHeaders: Record<string, string> = { annualctc: 'Annual CTC', monthlyctc: 'Monthly CTC', empcode: 'Employee Code', dob: 'Date Of Birth', doj: 'Date Of Joining' }
  const customDates = new Set(customFields.filter(column => column.field.fieldTypeCode === 'DATE').map(column => column.code.toUpperCase()))
  const previewSheets = importSheets.map(sheet => {
    const flat = !/^000[12689]\b/i.test(sheet.name.trim())
    const headers = sheet.headers.map(header => displayHeaders[importNorm(header)] ?? header)
    if (flat && operation !== 'update' && !headers.some(header => importNorm(header) === 'employeecode'))
      headers.push('Employee Code')
    // Keep the reviewed recurring-only payload identical to the file used for preflight.
    const hasCtc = !salaryInputsOnly && (headers.includes('Annual CTC') || headers.includes('Monthly CTC'))
    if (hasCtc) {
      for (const header of ['Annual CTC', 'Monthly CTC']) if (!headers.includes(header)) headers.push(header)
    }
    // Keep dates in ISO form for validation, preflight and import. Only the preview input formats them for display.
    const dateHeaders = headers.filter(header => {
      const marker = header.match(/\[(CUSTOM:[^\]]+)\]\s*$/i)
      return marker ? customDates.has(marker[1].toUpperCase()) : ['dateofbirth', 'dateofjoining', 'salaryeffectivefrom'].includes(importNorm(header))
    })
    const rows = sheet.rows.map(row => {
      const values = headers.map((header, index) => {
        const value = index < sheet.headers.length ? row[index] ?? '' : ''
        if (dateHeaders.includes(header)) return previewDate(value)
        return /\[SALARY_INPUT:\d+\]$/i.test(header) ? normalizeEmployeeSalaryAmount(value) : value
      })
      if (hasCtc) {
        const annualIndex = headers.indexOf('Annual CTC'), monthlyIndex = headers.indexOf('Monthly CTC')
        const recurring = values[headers.indexOf('Salary Apply Mode')] === 'Recurring'
        const ctc = resolveEmployeeCtc(values[annualIndex], values[monthlyIndex], !recurring && !headers.includes('Salary Effective From'))
        values[annualIndex] = ctc.annual
        values[monthlyIndex] = ctc.monthly
      }
      return values
    })
    const preview = { name: sheet.name, headers, rows, dateHeaders }
    return { ...preview, issues: validateEmployeePreviewSheet(preview, operation, allowBlankCodes) }
  })
  const rows = previewSheets.flatMap(sheet => sheet.rows)
  const issues = previewSheets.flatMap(sheet => (sheet.issues ?? []).map(issue => ({ ...issue, message: `${sheet.name}: ${issue.message}` })))
  if (!rows.length) throw new Error('No employee import rows found.')
  return { headers: previewSheets[0]?.headers ?? [], rows, issues, sheets: previewSheets, sourceSheets: sheets, clientId, excludedEmployeeRows }
}

function previewCell(headers: string[], row: string[], name: string) {
  const index = headers.findIndex(header => importNorm(header) === importNorm(name))
  const value = index >= 0 ? row[index] ?? '' : ''
  return ['dateofjoining', 'dateofbirth'].includes(importNorm(name)) ? previewDate(value) : value
}

function importNorm(value: string) {
  return value.replace(/[\s_-]/g, '').toLowerCase()
}

function employeeClientIdFromSheets(sheets: ImportPreviewSheet[]) {
  for (const sheet of sheets) {
    if (!['references', 'reference', 'masters', 'instructions'].includes(sheet.name.trim().toLowerCase())) continue
    for (const row of sheet.rows) {
      const type = previewCell(sheet.headers, row, 'Reference Type') || previewCell(sheet.headers, row, 'Master Type')
      if (importNorm(type) !== 'client') continue
      const id = Number(previewCell(sheet.headers, row, 'Id') || previewCell(sheet.headers, row, 'Client Id'))
      if (Number.isFinite(id) && id > 0) return id
    }
  }
  return 0
}

function validateEmployeePreviewSheet(data: ImportPreviewData & { name?: string; dateHeaders?: string[] }, operation: BulkImportOperation, allowBlankCodes = false) {
  const flat = !/^000[12689]\b/i.test(data.name?.trim() ?? '')
  return validateImportPreview(data, employeeSheetPreviewRules(data.headers, operation, allowBlankCodes || flat && operation !== 'update', data.dateHeaders))
}

function employeeSheetPreviewRules(headers: string[], operation: BulkImportOperation, allowBlankCodes = false, dateHeaders?: string[]): ImportPreviewRules {
  const has = (name: string) => headers.some(header => importNorm(header) === importNorm(name))
  return {
    required: allowBlankCodes ? [] : ['Employee Code'],
    unique: [['Employee Code']],
    booleans: ['Portal Access', 'Active'].filter(has),
    numbers: ['Work Location Id'].filter(has),
    dates: dateHeaders?.filter(header => header !== 'Salary Effective From') ?? ['Date Of Joining', 'Date Of Birth'].filter(has),
    normalizeDate: normalizeEmployeeImportDate,
    enums: {
      ...(has('Gender') ? { Gender: ['Male', 'Female', 'Other'] } : {}),
      ...(has('Payment Mode') ? { 'Payment Mode': ['Bank Transfer', 'Cheque', 'Cash'] } : {})
    },
    custom: (row, rowNumber) => {
      const issues: ImportPreviewIssue[] = employeeSalaryImportIssues(headers, row, rowNumber, operation !== 'update')
      const salaryJson = row['Salary Json']?.trim()
      if (salaryJson) {
        try { const parsed = JSON.parse(salaryJson); if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) issues.push({ rowNumber, column: 'Salary Json', message: 'Salary Json must be a JSON object.' }) }
        catch { issues.push({ rowNumber, column: 'Salary Json', message: 'Salary Json must be valid JSON.' }) }
      }
      const email = row['Work Email']?.trim()
      if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) issues.push({ rowNumber, column: 'Work Email', message: 'Work Email must be a valid email address.' })
      const managerEmail = row['Reporting Manager Email']?.trim()
      if (managerEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(managerEmail)) issues.push({ rowNumber, column: 'Reporting Manager Email', message: 'Reporting Manager Email must be a valid email address.' })
      return issues
    }
  }
}

function resolveDuplicateEmployeeSheets(sheets: ImportPreviewSheet[], mode: 'skip' | 'replace' | 'replaceAll', sheetName: string) {
  return sheets.map(sheet => {
    if (['references', 'reference', 'masters', 'instructions'].includes(sheet.name.trim().toLowerCase())) return sheet
    if (mode === 'replace' && sheet.name !== sheetName) return sheet
    const index = sheet.headers.findIndex(header => importNorm(header) === 'employeecode')
    if (index < 0) return sheet
    const rows = mode === 'skip' ? keepFirstEmployeeRows(sheet.rows, index) : keepLastEmployeeRows(sheet.rows, index)
    return { ...sheet, rows }
  })
}

function employeePreviewFile(draft: BulkUploadPreviewState, sourceSheets: ImportPreviewSheet[], fileName: string) {
  const isInfotype = (name: string) => /^000[12689]\b/i.test(name.trim())
  const cleanSheetName = (name: string) => isInfotype(name) ? name : 'Employees'
  const importNames = new Set((draft.sheets?.map(sheet => sheet.name.toLowerCase()) ?? []))
  const importSheets = draft.sheets?.length
    ? draft.sheets.map(sheet => ({ name: cleanSheetName(sheet.name), rows: [sheet.headers.map(header => header.trim()), ...sheet.rows] }))
    : [{ name: 'Employees', rows: [draft.headers.map(header => header.trim()), ...draft.rows] }]
  const referenceSheets = sourceSheets
    .filter(sheet => !importNames.has(sheet.name.toLowerCase()))
    .map(sheet => ({ name: sheet.name, rows: [sheet.headers, ...sheet.rows] }))
  const name = fileName.replace(/\.[^.]+$/i, '') + '-preview.xlsx'
  return new File([buildXlsxBlob([...importSheets, ...referenceSheets])], name, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
}

function keepFirstEmployeeRows(rows: string[][], codeIndex: number) {
  const seen = new Set<string>()
  return rows.filter(row => {
    const code = (row[codeIndex] ?? '').trim().toLowerCase()
    if (!code) return true
    if (seen.has(code)) return false
    seen.add(code)
    return true
  })
}

function keepLastEmployeeRows(rows: string[][], codeIndex: number) {
  const order: string[] = []
  const byCode = new Map<string, string[]>()
  const blanks: string[][] = []
  for (const row of rows) {
    const code = (row[codeIndex] ?? '').trim().toLowerCase()
    if (!code) { blanks.push(row); continue }
    if (!byCode.has(code)) order.push(code)
    byCode.set(code, row)
  }
  return [...order.map(code => byCode.get(code)!).filter(Boolean), ...blanks]
}

function saveBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  link.click()
  URL.revokeObjectURL(url)
}

function previewDate(value: string) {
  return normalizeEmployeeImportDate(value) ?? value
}

const employeeJoiningDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const employeeCtcAmount = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 0, maximumFractionDigits: 2 })
const monthlyEmployeeCtc = (annualCtc: number) => Number(resolveEmployeeCtc(String(annualCtc), '').monthly || annualCtc / 12)

type EmployeeContactTarget = 'mail' | 'manager-mail' | 'details' | 'password' | 'salary' | 'attendance'

function EmployeeMailIcon({ name, manager, canCall, onClick }: { name: string; manager?: boolean; canCall?: boolean; onClick: () => void }) {
  const windows = useWindowsMode()
  const label = manager ? `Open reporting manager mailbox for ${name}`
    : windows && canCall ? `Email or call employee ${name}` : `Open mailbox for ${name}`
  return <Button size="small" shape="circle" className={`employee-mail-icon${manager ? ' employee-mail-icon--manager' : ''}`}
    icon={<WorkspaceIcon icon={manager ? 'managerMessage' : canCall ? 'contactCall' : 'contactMessage'}><MailOutlined aria-hidden /></WorkspaceIcon>}
    aria-label={label} title={label} onClick={onClick} />
}

function EmployeeDirectory(p: { onEmployeesChanged: () => Promise<void>; loadDetailsReferences: () => Promise<EmployeeEditorReferences | undefined>; managers: WorkflowApprover[]; components: Component[]; templates: Structure[]; fieldExchange: EmployeeFieldExchange; configureFields: (clientId: number) => void; onExcelExport: (rows: Employee[]) => void; documentRevision: number; clients: Client[]; clientScopeOptions: PayrollScopeOption[]; locations: WorkLocation[]; employees: Employee[]; clientFilter: number; dashboardKey: string; referenceContext?: boolean; dashboardFilters: string; clearDashboard: () => void; onNew: () => void; onEdit: (employee: Employee, infotype?: EmployeeInfotypeCode) => void; onDelete: (employee: Employee) => void; onResign: (employee: Employee) => void; onDownloadTemplate: () => void; onBulkTool: (action: 'excel' | 'assign' | 'reconcile' | 'salary-components', matching?: Employee[]) => void }) {
  const session = useAuthSession()
  const completion = useEmployeeProfileCompletion(p.employees, p.clients, p.clientFilter, p.documentRevision, p.configureFields, p.clientScopeOptions)
  const scope = session?.user.id + ':' + p.clientFilter
  const activeScope = useRef(scope); activeScope.current = scope
  const canManage = session?.user.permissions.includes('employees.manage')
  const notify = useToast()
  const [statusModal, statusModalHolder] = Modal.useModal()
  const changeActiveStatus = (row: Employee) => {
    const isActive = !row.isActive
    const label = isActive ? 'Set active' : 'Set inactive'
    statusModal.confirm({
      centered: true,
      title: `${label} for ${employeeName(row)} (${row.employeeCode})?`, okText: label, cancelText: 'Cancel',
      content: isActive ? 'This employee can be selected for payroll when eligible.' : 'This employee will be excluded from new payroll runs.',
      onOk: async () => {
        if (activeScope.current !== scope) return
        const result = await setEmployeeActiveStatus(row.id, row.clientId, isActive)
        if (!result.ok || result.data?.isActive !== isActive) {
          const message = result.error || 'The employee status could not be confirmed.'
          notify(message, 'error')
          throw Error(message)
        }
        notifyEmployeeMasterSaved(row.clientId, { payrollEligibilityChanged: true })
        notify(`${row.employeeCode} is now ${isActive ? 'active' : 'inactive'}.`, 'success')
        if (activeScope.current === scope) await p.onEmployeesChanged()
      },
    })
  }
  const breakpoints = Grid.useBreakpoint()
  const wideScreen = breakpoints.md
  const windows = useWindowsMode()
  const symbolId = useId()
  const actionIcons = ['employeeId', 'salaryWallet', 'calendarCheck', 'Drafts', 'mailPreview', 'employeeKey', 'activate', 'deactivate', 'resign', 'trash'] as const
  const actionIcon = (icon: typeof actionIcons[number]) => windows ? <svg width="18" height="18" className="module-artwork ui-icon employee-action-art" aria-hidden="true" viewBox="0 0 128 112">
    <use href={`#${symbolId}-${icon}`} />
  </svg> : undefined
  const canManagePasswords = !!canManage && !!session?.user.isActive && !session.user.mustChangePassword && isGlobalSuperAdmin(session.user)
  const canChangePassword = (row: Employee) => canManagePasswords && row.isActive && row.id !== session?.user.employeeId
    && (!session?.user.clientId || row.clientId === session.user.clientId)
  const canViewEmployeeMail = !!session?.user.permissions.includes('employee.communication.view')
  const canViewManagerMail = canViewEmployeeMail && session?.user.permissions.some(permission => permission === 'employees.view' || permission === 'employees.manage')
  const [profileTarget, setProfileTarget] = useState<{ id: number; clientId: number; scope: string; kind: EmployeeContactTarget }>()
  const profileEmployee = profileTarget?.scope === scope
    ? p.employees.find(row => row.id === profileTarget.id && row.clientId === profileTarget.clientId) : undefined
  useEffect(() => { setProfileTarget(undefined) }, [scope])
  const openProfile = (employee: Employee, kind: EmployeeContactTarget) => {
    setProfileTarget({ id: employee.id, clientId: employee.clientId, scope, kind })
    if (kind === 'details' || kind === 'salary') void p.loadDetailsReferences()
  }
  const [unassignedOnly, setUnassignedOnly] = useSessionPreference('employees.ui:' + scope + ':withoutSalaryTemplate', false)
  const directoryRows = useMemo(() => unassignedOnly ? p.employees.filter(row => !currentSalaryTemplateId(row)) : p.employees, [p.employees, unassignedOnly])
  const activeCount = directoryRows.filter(row => row.isActive).length
  const matchingRows = useRef<Employee[]>([])
  const [employeeSelection, setEmployeeSelection] = useState<{ scope: string; ids: number[] }>({ scope, ids: [] })
  const [selectionAction, setSelectionAction] = useState<{ kind: EmployeeBulkSelectionKind; scope: string; employeeIds: number[] }>()
  const bulkSelectionEnabled = !!canManage && !!p.clientFilter
  const canSelectEmployee = (row: Employee) => !!p.clientFilter && row.clientId === p.clientFilter
  const selectedIds = new Set(bulkSelectionEnabled && employeeSelection.scope === scope ? employeeSelection.ids : [])
  const setBulkIds = (update: number[] | ((ids: number[]) => number[])) => setEmployeeSelection(current => ({
    scope, ids: typeof update === 'function' ? update(current.scope === scope ? current.ids : []) : update,
  }))
  const bulkEmployees = p.employees.filter(row => selectedIds.has(Number(row.id)) && canSelectEmployee(row))
  const activeBulkEmployees = bulkEmployees.filter(row => row.isActive)
  const exitEmployees = activeBulkEmployees.filter(row => !row.lastWorkingDate)
  const toggleEmployee = (row: Employee, checked: boolean) => {
    if (!canSelectEmployee(row)) return
    const id = Number(row.id)
    setBulkIds(current => checked ? [...new Set([...current, id])] : current.filter(value => value !== id))
  }
  const bulkSelection: TableRowSelection<Employee> = {
    selectedRowKeys: bulkEmployees.map(row => Number(row.id)),
    preserveSelectedRowKeys: true,
    hideSelectAll: true,
    onSelect: (row, checked) => toggleEmployee(row, checked),
    onChange: (keys, _, info) => {
      if (info.type === 'single') return
      const eligibleIds = new Set(p.employees.filter(canSelectEmployee).map(row => Number(row.id)))
      setBulkIds([...new Set(keys.map(Number))].filter(id => eligibleIds.has(id)))
    },
    getCheckboxProps: row => ({ disabled: !canSelectEmployee(row) }),
  }
  const openSelectionAction = (kind: EmployeeBulkSelectionKind) => {
    const employees = kind === 'delete' ? bulkEmployees : activeBulkEmployees
    if (bulkSelectionEnabled && employees.length) setSelectionAction({ kind, scope, employeeIds: employees.map(row => row.id) })
  }
  useEffect(() => { setEmployeeSelection({ scope, ids: [] }); setSelectionAction(undefined) }, [scope])
  const [view, setView] = useSessionPreference<RecruitmentView>('employees.ui:' + scope + ':view:v2', 'Table')
  const compactActions = windows && !breakpoints.xl && view === 'Table'
  const [savedSearch, setSearch] = useSessionPreference('employees.ui:' + scope + ':search', '')
  const [dashboardSearch, setDashboardSearch] = useState('')
  useEffect(() => { if (p.dashboardKey) { setView('Table'); setDashboardSearch('') } }, [p.dashboardKey])
  const checkDocuments = useMemo(() => createEmployeeDocumentCheck(), [p.documentRevision, session?.user.id])
  const clientName = (id: number) => p.clients.find(client => client.id === id)?.name ?? 'Client #' + id
  const employeeName = (row: Employee) => `${row.firstName} ${row.lastName}`.trim() || row.employeeCode
  const employeePhoto = (row: Employee, size: number) => <EmployeeMasterPhoto key={`${row.clientId}:${row.id}`}
    employeeId={row.id} personName={employeeName(row)} hasPhoto={row.hasPhoto} size={size}
    canUpload={Boolean(canManage)} canReplace={Boolean(canManage)} onUploaded={() => { void p.onEmployeesChanged() }} />
  const employeeMailbox = (row: Employee) => canViewEmployeeMail
    ? <EmployeeMailIcon name={row.employeeCode} canCall={canUseGlobalMailbox(session?.user)} onClick={() => openProfile(row, 'mail')} /> : null
  const workLocationColumn: Column<Employee> = { key: 'workLocationName', label: 'Work Location', value: row => workforceValue(row, 'location', p.locations) }
  const managerColumn: Column<Employee> = {
    key: 'reportingManagerName', label: 'Reporting Manager', width: 211, wrap: true,
    render: row => {
      const managerName = row.reportingManagerName?.trim()
      if (!managerName) return '—'
      return <span className="employee-table-manager">
        {canViewManagerMail && row.reportingManagerHasPhoto && <ReportingManagerPhoto employeeId={row.id} clientId={row.clientId}
          managerUserId={row.reportingManagerPhotoUserId} managerEmployeeId={row.reportingManagerPhotoEmployeeId}
          personName={managerName} hasPhoto canUpload={false} size={24} />}
        {canViewManagerMail && <EmployeeMailIcon name={managerName} manager onClick={() => openProfile(row, 'manager-mail')} />}
        <span className="employee-table-manager-name" title={managerName}>{managerName}</span>
      </span>
    },
  }
  const salaryTemplateColumn: Column<Employee> = { key: 'salaryTemplate', label: 'Salary Template', value: currentSalaryTemplateLabel, wrap: true }
  const statusColumn: Column<Employee> = {
    key: 'status', label: 'Status', value: row => row.employmentStatus || (row.isActive ? 'Active' : 'Inactive'),
    render: row => <><Tag color={row.lastWorkingDate ? 'red' : row.isActive ? 'green' : 'default'}>{row.employmentStatus || (row.isActive ? 'Active' : 'Inactive')}</Tag>{row.lastWorkingDate && <small>Last working: {row.lastWorkingDate}</small>}</>,
  }
  const tableColumns: Column<Employee>[] = [
    { key: 'employeeCode', label: 'Emp Code', width: 132 },
    { key: 'employeeName', label: 'Employee Name', value: employeeName, width: 220, wrap: true, render: row => <span className="employee-table-name">
      {employeePhoto(row, windows ? 34 : 28)}
      {employeeMailbox(row)}
      <strong>{employeeName(row)}</strong>
    </span> },
    { key: 'designation', label: 'Designation' },
    { key: 'monthlyCtc', label: 'Monthly CTC', width: 132, value: row => monthlyEmployeeCtc(row.annualCtc),
      render: row => employeeCtcAmount.format(monthlyEmployeeCtc(row.annualCtc)) },
    managerColumn,
    workLocationColumn,
    { key: 'workEmail', label: 'Work Email' },
    { key: 'mobile', label: 'Mobile', value: row => row.personalDetails.mobile, width: 145 },
    { key: 'dateOfJoining', label: 'DOJ', value: row => row.dateOfJoining?.slice(0, 10), render: row => {
      const date = normalizeEmployeeImportDate(row.dateOfJoining || '')
      return date ? employeeJoiningDate.format(new Date(date)) : '—'
    } },
    salaryTemplateColumn,
    { key: 'annualCtc', label: 'Annual CTC', render: row => employeeCtcAmount.format(row.annualCtc) },
    statusColumn,
  ]
  const cardColumns: Column<Employee>[] = [
      { key: 'employeeName', label: 'Employee', value: row => `${row.firstName} ${row.lastName}`.trim(), render: row => <strong>{row.firstName} {row.lastName}</strong> },
      { key: 'employeeCode', label: 'Code' },
      { key: 'clientName', label: 'Client', value: row => clientName(row.clientId) },
      { ...salaryTemplateColumn, label: 'Salary template' },
      workLocationColumn,
      { key: 'department', label: 'Department' },
      { key: 'designation', label: 'Designation' },
      managerColumn,
      { key: 'employmentType', label: 'Employee type', value: row => workforceValue(row, 'employmentType') },
      { key: 'grade', label: 'Grade' },
      { key: 'skillCategory', label: 'Employee category', value: row => row.personalDetails.skillCategory || 'Not categorized' },
      { key: 'workEmail', label: 'Work email' },
      statusColumn,
      ...p.fieldExchange.fields.map(field => ({ key: field.code, label: field.field.label, value: (row: Employee) => p.fieldExchange.values[row.id]?.[field.code] || '' })),
    ]
  const columns = view === 'Table' ? tableColumns : cardColumns
  const extraSearchColumns = view === 'Table' ? cardColumns.filter(column => !tableColumns.some(visible => visible.key === column.key)) : undefined
  const managementActions = (row: Employee) => {
    const items = [
      { key: 'edit', label: canManage ? 'Edit' : 'View', icon: actionIcon(canManage ? 'Drafts' : 'mailPreview'), onClick: () => p.onEdit(row) },
      ...(canChangePassword(row) ? [{ key: 'password', label: 'Change password', icon: actionIcon('employeeKey'), onClick: () => openProfile(row, 'password') }] : []),
      ...(canManage && !row.lastWorkingDate ? [{ key: 'status', label: row.isActive ? 'Set inactive' : 'Set active', icon: actionIcon(row.isActive ? 'deactivate' : 'activate'), onClick: () => changeActiveStatus(row) }] : []),
      ...(canManage && row.isActive && !row.lastWorkingDate ? [{ key: 'resign', label: 'Resign', icon: actionIcon('resign'), onClick: () => p.onResign(row) }] : []),
      ...(canManage ? [{ key: 'delete', label: 'Delete', danger: true, icon: actionIcon('trash'), onClick: () => p.onDelete(row) }] : []),
    ]
    return compactActions ? <Dropdown trigger={['click']} menu={{ items }}>
      <Button size="small" aria-label={`More actions for ${row.employeeCode}`}>More <DownOutlined /></Button>
    </Dropdown> : items.map(item => <Button size="small" key={item.key} icon={item.icon} danger={item.key === 'delete'}
      aria-label={item.key === 'password' ? `Change password for ${row.employeeCode}` : undefined} onClick={item.onClick}>{item.label}</Button>)
  }
  const employeeCardExtra = (row: Employee) => <>
    <dl className="employee-card-ctc">
      <div><dt>Monthly CTC</dt><dd>{employeeCtcAmount.format(monthlyEmployeeCtc(row.annualCtc))}</dd></div>
      <div><dt>Annual CTC</dt><dd>{employeeCtcAmount.format(row.annualCtc)}</dd></div>
    </dl>
    {row.lastWorkingDate ? <Space><Tag color="red">{row.employmentStatus}</Tag><span>Last working: {row.lastWorkingDate}</span></Space>
      : !row.isActive ? <Tag>Inactive</Tag> : <EmployeeMissingInformation additionalIssues={[...completion.additionalMissing(row), ...p.fieldExchange.fields.filter(field => field.field.isRequired && !p.fieldExchange.values[row.id]?.[field.code]).map(field => ({ infotype: field.infotypeCode, label: field.field.label }))]} employee={row} checkDocuments={checkDocuments} onOpen={infotype => p.onEdit(row, infotype)} />}
  </>
  return <RecruitmentViewContext.Provider value={{ view, scope, namespace: 'employees.ui' }}>
    {statusModalHolder}
    {windows && <ArtworkSymbols id={symbolId} icons={actionIcons} />}
    <PageHeaderPortal slot="employees-view-controls"><Space wrap><Segmented className="employee-layout-switch" options={[
      { label: 'Card view', value: 'Cards', icon: windows ? <WorkspaceIcon icon="employeeCards" /> : undefined },
      { label: 'Table view', value: 'Table', icon: windows ? <WorkspaceIcon icon="employeeTable" /> : undefined },
    ]} value={view} onChange={value => setView(value as RecruitmentView)} /><Checkbox checked={unassignedOnly} onChange={event => setUnassignedOnly(event.target.checked)}>Without salary template</Checkbox>{directoryRows.length > activeCount && <Tag>{activeCount} active · {directoryRows.length - activeCount} inactive</Tag>}</Space></PageHeaderPortal>
    <PageHeaderPortal slot="employees-page-controls">{bulkSelectionEnabled ? completion.bulkActionFor(activeBulkEmployees) : completion.bulkAction}{bulkSelectionEnabled && bulkEmployees.length > 0 && <Space wrap>
      <Tag>{bulkEmployees.length} selected</Tag>
      <Button disabled={!activeBulkEmployees.length} onClick={() => openSelectionAction('annual-ctc')}>Set Annual CTC</Button>
      <Button danger onClick={() => openSelectionAction('delete')}>Bulk delete</Button>
      <EmployeeResignationAction clientId={p.clientFilter} employees={exitEmployees.map(row => ({ id: row.id, employeeCode: row.employeeCode, name: employeeName(row) }))} onSaved={async () => { setBulkIds([]); await p.onEmployeesChanged() }} />
    </Space>}
      {canManage && <TalentAcquisitionEmployeeImport clientId={p.clientFilter} clientName={clientName(p.clientFilter)} onImported={p.onEmployeesChanged} />}
      <Dropdown trigger={['click']} disabled={!p.clientFilter && !canManage} menu={{ items: [
        { key: 'excel-template', label: canManage ? 'Bulk employee Excel' : 'Download Excel template' },
        ...(canManage ? [
          { key: 'salary-components', label: 'Bulk update salary component' }, { key: 'reconcile', label: 'Employee Sanitization' },
          { key: 'assign', label: 'Bulk assign salary template' },
          { key: 'profile-settings', label: 'Employee profile settings' },
        ] : []),
      ].map(item => ({ ...item, disabled: !p.clientFilter && item.key !== 'profile-settings' })), onClick: ({ key }) => {
        if (key === 'excel-template') return canManage ? p.onBulkTool('excel') : p.onDownloadTemplate()
        if (key === 'profile-settings') completion.openProfileSettings()
        else if (key === 'assign') p.onBulkTool('assign', matchingRows.current)
        else if (key === 'reconcile' || key === 'salary-components') p.onBulkTool(key)
      } }}><Button icon={windows ? <WorkspaceIcon icon="adjustments" /> : undefined} data-testid="employee-bulk-tools" aria-label="Bulk tools" aria-haspopup="menu" disabled={!p.clientFilter && !canManage}>Bulk tools <DownOutlined aria-hidden /></Button></Dropdown>
      {canManage && <Button type="primary" icon={windows ? <WorkspaceIcon icon="employeeAdd" /> : undefined} onClick={p.onNew}>New employee</Button>}
    </PageHeaderPortal>
    <section className={`recruitment-monitor-page recruitment-experience recruitment-viewport employee-record-workspace${view === 'Cards' ? ' employee-card-view' : ''}`}>
      {completion.statusNotice}
      {p.dashboardFilters && <div className="employee-dashboard-scope"><Tag color="blue">{p.referenceContext ? 'Employee' : 'Dashboard'}: {p.dashboardFilters}</Tag><Button size="small" onClick={p.clearDashboard}>{p.referenceContext ? 'Show all employees' : 'Clear dashboard filter'}</Button></div>}
      <div className="recruitment-workspace-surface"><div className="recruitment-workspace-content">
        <RecruitmentRecordList rowSelection={bulkSelectionEnabled ? bulkSelection : completion.rowSelection} selection={bulkSelectionEnabled ? row => <Checkbox checked={selectedIds.has(Number(row.id))} disabled={!canSelectEmployee(row)} onChange={event => toggleEmployee(row, event.target.checked)}>Select</Checkbox> : completion.selection} rowClassName={row => row.lastWorkingDate ? 'employee-exit-record' : ''} selectOnlyMatching={bulkSelectionEnabled} selectAllDescription={bulkSelectionEnabled ? 'Select all matching employees' : 'Select all matching employees with missing information, email and ESS access'} cardExtra={employeeCardExtra} key={scope + ':' + p.dashboardKey} rows={directoryRows} onVisibleRowsChange={rows => { matchingRows.current = rows }} columns={columns} extraSearchColumns={extraSearchColumns} title={row => (row.firstName + ' ' + row.lastName).trim() || row.employeeCode} subtitle={row => row.employeeCode + ' / ' + (row.designation || 'Designation not mapped')} exportFileName="employees" onExcelExport={p.onExcelExport} searchPlaceholder="Search by employee name, code, department or email" searchValue={p.dashboardKey ? dashboardSearch : savedSearch} onSearchChange={p.dashboardKey ? setDashboardSearch : setSearch} hiddenCardColumns={['employeeName', 'employeeCode', 'designation']} cardTitlePrefix={employeeMailbox} cardAvatar={row => employeePhoto(row, 38)} cardSummaryColumns={['reportingManagerName', 'salaryTemplate', 'workLocationName', 'department', 'employmentType', 'skillCategory']}
          filters={['location', 'department', 'designation', 'employmentType', 'skillCategory'].map(key => ({ key, label: ({ location: 'Work location', department: 'Department', designation: 'Designation', employmentType: 'Employee type', skillCategory: 'Employee category' } as Record<string, string>)[key], value: (row: Employee) => workforceValue(row, key as typeof workforceFields[number], p.locations) }))}
          actionsWidth={windows ? compactActions ? 182 : 448 : canManagePasswords ? (wideScreen ? 400 : 190) : canManage ? 300 : 190} actions={row => <span className={compactActions ? 'row-actions is-compact' : 'row-actions'}>
            <Button size="small" title={compactActions ? 'All Details' : undefined} icon={actionIcon('employeeId') ?? <IdcardOutlined aria-hidden />} aria-label={`All Details for ${row.employeeCode}`} onClick={() => openProfile(row, 'details')}>All Details</Button>
            <Button size="small" title={compactActions ? 'Salary Profile' : undefined} icon={actionIcon('salaryWallet') ?? <WalletOutlined aria-hidden />} aria-label={`Salary Profile for ${row.employeeCode}`} onClick={() => openProfile(row, 'salary')}>Salary Profile</Button>
            <Button size="small" title={compactActions ? 'Attendance Policy Profile' : undefined} icon={actionIcon('calendarCheck') ?? <CalendarOutlined aria-hidden />} aria-label={`Attendance Policy Profile for ${row.employeeCode}`} onClick={() => openProfile(row, 'attendance')}>Attendance Policy Profile</Button>
            {managementActions(row)}</span>} />
      </div></div>
    </section>
    {bulkSelectionEnabled && selectionAction?.scope === scope && <EmployeeBulkSelectionAction key={`${scope}:${selectionAction.kind}`} kind={selectionAction.kind}
      clientId={p.clientFilter} clientName={clientName(p.clientFilter)} employeeIds={selectionAction.employeeIds}
      onClose={() => setSelectionAction(undefined)} onApplied={deletedIds => {
        if (activeScope.current !== scope) return
        if (deletedIds.length) {
          const deleted = new Set(deletedIds)
          setBulkIds(current => current.filter(id => !deleted.has(id)))
        }
        void p.onEmployeesChanged()
      }} />}
    {completion.dialogs}
    {profileEmployee && profileTarget?.kind === 'attendance' && <AttendancePolicyProfile key={`${scope}:${profileEmployee.clientId}:${profileEmployee.id}`}
      employee={profileEmployee} canEdit={!!canManage} onClose={() => setProfileTarget(undefined)} />}
    {profileEmployee && profileTarget?.kind === 'salary' && <SalaryProfileDrawer key={`${scope}:${profileEmployee.clientId}:${profileEmployee.id}`}
      employee={profileEmployee} templates={p.templates} components={p.components}
      canPreview={canPreviewBasicPay(session?.user)} onClose={() => setProfileTarget(undefined)}
      renderNew={canManage ? (history, onBack, onSaved) => <SalaryProfileEditor employee={profileEmployee}
        templates={templatesForClient(p.templates, profileEmployee.clientId)} components={p.components}
        history={history} onBack={onBack} backLabel="Cancel" onSaved={onSaved} /> : undefined} />}
    {profileEmployee && profileTarget?.kind === 'password' && canChangePassword(profileEmployee) && <DirectoryPasswordDialog
      key={`${scope}:${profileEmployee.clientId}:${profileEmployee.id}`} kind="employee" clientId={profileEmployee.clientId} targetId={profileEmployee.id}
      displayName={`${employeeName(profileEmployee)} · ${profileEmployee.employeeCode}`} onClose={() => setProfileTarget(undefined)} />}
    {profileEmployee && profileTarget?.kind === 'details' && <EmployeeDetailsDrawer key={`${scope}:${profileEmployee.clientId}:${profileEmployee.id}`}
      employee={profileEmployee} clients={p.clients} locations={p.locations} managers={p.managers} employees={p.employees} components={p.components}
      fieldExchange={p.fieldExchange} onClose={() => setProfileTarget(undefined)}
      canEditPhoto={Boolean(canManage)} onPhotoUploaded={() => { void p.onEmployeesChanged() }}
      onOpenMail={canViewEmployeeMail ? () => openProfile(profileEmployee, 'mail') : undefined} />}
    {profileEmployee && (profileTarget?.kind === 'mail' && canViewEmployeeMail || profileTarget?.kind === 'manager-mail' && canViewManagerMail) && <EmployeeMailConversation
      key={`${scope}:${profileEmployee.clientId}:${profileEmployee.id}:${profileTarget?.kind}`} employee={profileEmployee}
      workLocation={workforceValue(profileEmployee, 'location', p.locations)} reportingManager={profileTarget?.kind === 'manager-mail'}
      canUploadPhoto={Boolean(canManage)} onPhotoUploaded={() => { void p.onEmployeesChanged() }}
      canSend={completion.canSend} eligible={completion.eligible(profileEmployee)} reason={completion.disabledReason(profileEmployee)} onClose={() => setProfileTarget(undefined)} />}
  </RecruitmentViewContext.Provider>
}

function EmployeeCtcInput({ label, annualCtc, onChange, disabled }: {
  label: 'Annual CTC' | 'Monthly CTC'; annualCtc: number; onChange: (annual: number) => void; disabled: boolean
}) {
  const [draft, setDraft] = useState<{ text: string; annualCtc: number } | null>(null)
  const displayAmount = label === 'Monthly CTC' ? monthlyEmployeeCtc(annualCtc) : annualCtc
  return <input inputMode="decimal" aria-label={label} disabled={disabled} value={draft?.annualCtc === annualCtc ? draft.text : String(displayAmount)}
    onBlur={() => setDraft(null)} onChange={event => {
      const text = event.currentTarget.value
      if (text === '.') { setDraft({ text, annualCtc }); return }
      const result = label === 'Monthly CTC' ? resolveEmployeeCtc('', text) : resolveEmployeeCtc(text, '')
      if (result.issues.length) return
      const annual = Number(result.annual.replaceAll(',', ''))
      setDraft({ text, annualCtc: annual })
      if (annual !== annualCtc) onChange(annual)
    }} />
}

function BasicPayAmountInput({ label, value, units = 1, onChange }: { label: string; value: string; units?: number; onChange?: (value: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  return <input inputMode="decimal" aria-label={label} readOnly={!onChange} placeholder="—" value={draft ?? (units === 1 ? value : employeeSalaryPeriodAmount(value, units))}
    onBlur={() => setDraft(null)} onChange={event => {
      if (!onChange) return
      const text = event.currentTarget.value
      if (text === '.') { setDraft(text); return }
      const amount = employeeSalaryUnitAmount(text, units)
      if (amount === null) return
      setDraft(text)
      if (amount !== value) onChange(amount)
    }} />
}

function canPreviewBasicPay(user: NonNullable<ReturnType<typeof useAuthSession>>['user'] | undefined) {
  return !!user?.isActive && !user.mustChangePassword && (user.permissions.some(permission => ['employees.manage', 'payroll.run', 'settings.manage'].includes(permission))
    || (user.clientId ?? 0) > 0 && user.permissions.includes('client.settings.manage'))
}

function SalaryProfileEditor({ row, employee, templates, components, history, onBack, onSaved, backLabel = 'Back to Basic Pay' }: {
  row?: EmployeeInfotypeRecord; employee: Employee; templates: Structure[]; components: Component[]
  history: EmployeeInfotypeRecord[]; onBack: () => void; onSaved: () => void; backLabel?: string
}) {
  const data = safeJsonObject<Record<string, unknown>>(row?.dataJson ?? '{}', {})
  const [from, setFrom] = useState(row?.effectiveFrom.slice(0, 10) ?? '')
  const [to, setTo] = useState(row?.effectiveTo?.slice(0, 10) ?? '')
  const [annual, setAnnual] = useState(Number(data.AnnualCtc ?? employee.annualCtc))
  const [templateId, setTemplateId] = useState(() => {
    const saved = refId(String(data.SalaryStructureId ?? '')).trim()
    return saved && saved !== '0' ? saved : currentSalaryTemplateId(employee)
  })
  const [reason, setReason] = useState(row?.changeReason ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [amounts, setAmounts] = useState<Record<string, string>>(() => {
    const saved = row ? data.SalaryComponents : employee.salaryComponents
    const values = typeof saved === 'string' ? safeJsonObject<Record<string, number>>(saved, {}) : saved ?? {}
    return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, String(value)]))
  })
  const template = templates.find(t => t.active && String(t.id) === templateId)
  const fields = template ? employeeSalaryInputFields(template, components) : []
  const initialIndex = fields.findIndex(field => field.aliases?.[0]?.toUpperCase() === 'INITIAL_CTC')
  if (initialIndex > 0) fields.unshift(...fields.splice(initialIndex, 1))
  const previous = !row && from && history.find(h => h.infotypeCode === '0008' && h.id > 0 && h.actionType !== 'Salary Template Revision'
    && !h.effectiveTo && h.effectiveFrom.slice(0, 10) < from)
  const save = async () => {
    if (saving || !template || !from) return
    const inputs: Record<string, number> = {}
    for (const field of fields) {
      const id = field.code.split(':')[1]
      const amount = amounts[id] ?? amounts[field.aliases?.[0] ?? '']
      if (amount?.trim()) inputs[id] = Number(amount)
    }
    setSaving(true)
    setError('')
    try {
      const response = await saveSalaryProfile(employee.id, { clientId: employee.clientId, id: row?.id,
        effectiveFrom: from, effectiveTo: to || null, salaryStructureId: templateId, annualCtc: annual, inputs, changeReason: reason })
      if (!response.ok || !response.data?.id) { setError(response.error || 'Could not save this salary profile.'); return }
      onSaved()
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not save this salary profile.') }
    finally { setSaving(false) }
  }
  return <div className="employee-salary-panel">
    <h4>{row ? 'Edit salary profile' : 'Add salary profile'}</h4>
    <div className="grid">
      <F l="Start date"><input type="date" autoFocus required value={from} onChange={e => setFrom(e.target.value)} /></F>
      <F l="End date (blank for ongoing)"><input type="date" min={from} value={to} onChange={e => setTo(e.target.value)} /></F>
      <F l="Salary template" w><Select aria-label="Salary profile template" value={template?.id ? templateId : undefined} placeholder="Choose a salary template"
        options={templates.filter(t => t.active).map(t => ({ value: String(t.id), label: t.name }))}
        onChange={id => { setTemplateId(id); setAmounts({}) }} /></F>
      <F l="Annual CTC"><EmployeeCtcInput label="Annual CTC" annualCtc={annual} onChange={setAnnual} disabled={saving} /></F>
      <F l="Monthly CTC"><EmployeeCtcInput label="Monthly CTC" annualCtc={annual} onChange={setAnnual} disabled={saving} /></F>
      {fields.map(field => {
        const id = field.code.split(':')[1]
        return <F key={id} l={field.label}><BasicPayAmountInput label={field.label} value={amounts[id] ?? amounts[field.aliases?.[0] ?? ''] ?? ''}
          onChange={value => setAmounts(current => ({ ...current, [id]: value }))} /></F>
      })}
      <F l="Change reason" w><input maxLength={500} value={reason} onChange={event => setReason(event.target.value)} /></F>
    </div>
    {previous && <p>The previous open profile will end the day before this one starts.</p>}
    {to && to < from && <Alert type="warning" message="End date must be on or after the start date." />}
    {error && <Alert type="error" showIcon message={error} />}
    <div className="employee-salary-controls">
      <Button disabled={saving} onClick={onBack}>{backLabel}</Button>
      <Button type="primary" loading={saving} disabled={!from || !!to && to < from || !template || annual <= 0} onClick={() => void save()}>Save profile</Button>
    </div>
  </div>
}

function EmployeePanel(p: { onProfileSaved: () => void; dirty: boolean; saving: boolean; saveError: string; clientScoped: boolean; employee: Employee; setEmployeeCode: (code: string) => void; setEmployee: (employee: Employee) => void; employeeInfotype: EmployeeInfotypeCode; setEmployeeInfotype: (code: string) => void; changeReason: string; setChangeReason: (value: string) => void; clients: Client[]; locations: WorkLocation[]; managerUsers: WorkflowApprover[]; templates: Structure[]; salaryComponents: Component[]; deps: string[]; desigs: string[]; grades: string[]; skillCategories: string[]; employmentTypes: string[]; applyClient: (value: string) => void; applyStructure: (value: string) => void; applyCtc: (value: number) => void; structureComponents: Component[]; savedAmounts: Record<string, string>; salaryOverrides: Record<string, string>; empLine: (id: string, value: string) => void; saveEmployee: () => void; closeModal: () => void; infotypes: EmployeeInfotypeRecord[]; runEmployeeAction: (request: EmployeeActionRequest) => Promise<void> }) {
  const user = useAuthSession()?.user
  const [searchParams] = useSearchParams()
  const [historicalPayId, setHistoricalPayId] = useState<number>()
  const [payableDaysInput, setPayableDaysInput] = useState<string>()
  const [previewMonth, setPreviewMonth] = useState<string>()
  const [revisionRefresh, setRevisionRefresh] = useState(0)
  const [nativePreview, setNativePreview] = useState<{ request: Parameters<typeof simulateBasicPay>[0]; result: SimulationResult | null; error: string }>()
  useEffect(() => onEmployeeMasterSaved(p.employee.clientId, change => {
    if (change?.salaryTemplateRevisionChanged || change?.birthdayAllowanceChanged) { setNativePreview(undefined); setRevisionRefresh(value => value + 1) }
  }), [p.employee.clientId])
  const currentPayPanel = useRef<HTMLDivElement>(null)
  const profileRecord = p.employeeInfotype === '0008' && historicalPayId !== undefined
    ? p.infotypes.find(row => row.id === historicalPayId && row.infotypeCode === '0008' && row.employeeId === p.employee.id && row.clientId === p.employee.clientId)
    : undefined
  const historicalPay = p.employeeInfotype === '0008' && (historicalPayId === 0 || !!profileRecord)
  const returnToCurrentPay = () => {
    setHistoricalPayId(undefined)
    window.requestAnimationFrame(() => currentPayPanel.current?.focus({ preventScroll: true }))
  }
  const salaryTemplates = templatesForClient(p.templates, p.employee.clientId)
  const salaryAssignment = refId(p.employee.salaryStructureId).trim()
  const assignedTemplate = assignedEmployeeSalaryTemplate(p.templates, p.employee.clientId, salaryAssignment)
  const editableInputs = usesEmployeeTemplateInputs(p.employee) && assignedTemplate
    ? new Set(employeeSalaryInputFields(assignedTemplate, p.salaryComponents).map(field => field.code)) : undefined
  const editableAmount = (component: Component) => editableInputs ? editableInputs.has(`SALARY_INPUT:${component.id}`) : canOverrideSalaryComponent(component)
  const initialCtc = p.structureComponents.find(component => component.code.toUpperCase() === 'INITIAL_CTC')
  const initialId = initialCtc && String(initialCtc.id)
  const unavailableAssignment = !!salaryAssignment && salaryAssignment !== '0' && !assignedTemplate
  const hasDailyRates = p.structureComponents.some(component => component.calculationType === 'Daily Rate')
  const personal = p.employee.personalDetails, payment = p.employee.paymentDetails
  const statutorySelections = readEmployeeDeductions(p.employee.personalJson)
  const deductionIncluded = (id: string) => p.employee.statutoryDeductionChanges?.[id] ?? statutorySelections[id] ?? true
  const setDeduction = (id: string, included: boolean) => {
    const changes = { ...p.employee.statutoryDeductionChanges }
    if (included === (statutorySelections[id] ?? true)) delete changes[id]
    else changes[id] = included
    p.setEmployee({ ...p.employee, statutoryDeductionChanges: changes })
  }
  const currentMonth = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Kolkata' }).slice(0, 7)
  const linkedMonth = searchParams.get('month') ?? searchParams.get('payPeriod') ?? ''
  const payPeriod = previewMonth ?? (calendarDaysForSimulation(linkedMonth) ? linkedMonth : currentMonth)
  const calendarDays = calendarDaysForSimulation(payPeriod)
  const fallbackPayrollDays = calendarDays ?? calendarDaysForSimulation(currentMonth) ?? 30
  const lastPreview = nativePreview?.request.clientId === p.employee.clientId && nativePreview.request.employeeId === (p.employee.id || undefined)
    && nativePreview.request.payPeriod === payPeriod && nativePreview.request.template.id === assignedTemplate?.id ? nativePreview.result : null
  const splitAttendance = !!lastPreview?.monthlySplit?.length
  const effectiveDays = lastPreview?.attendanceCycleDays || splitAttendance ? lastPreview?.inputs.find(input => input.name === 'PAYROLL_DAYS')?.value : null
  const payrollDays = effectiveDays ?? fallbackPayrollDays
  const currentRevision = p.infotypes.find(row => row.actionType === 'Salary Template Revision'
    && row.effectiveFrom.slice(0, 7) <= currentMonth && infotypeValue(row, ['SalaryStructureId'], String) === salaryAssignment)
  const revisedMonthlyCtc = currentRevision ? infotypeValue(currentRevision, ['CalculatedMonthlyCtc'], String) : ''
  const splitDays = splitAttendance ? lastPreview?.inputs.find(input => input.name === 'PAYABLE_DAYS')?.value : null
  const payableDaysText = splitDays != null ? String(splitDays) : payableDaysInput ?? String(payrollDays)
  const payableDays = Number(payableDaysText)
  const maxPayableDays = lastPreview?.allowPayableAbovePayrollDays ? 999.99 : payrollDays
  const validDays = calendarDays !== null && /^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(payableDaysText) && payableDays <= maxPayableDays
  const canPreviewPay = canPreviewBasicPay(user)
  const currentBasicPay = p.employeeInfotype === '0008' && !historicalPay
  const knownOptionalPf = canChangeEmployeePf(lastPreview?.inputs)
  const hasHardship = p.structureComponents.some(component => component.code.toUpperCase() === 'HARDSHIP_RATE')
  const usesCategory = usesEmployeeCategoryFormula(assignedTemplate, p.salaryComponents)
  const hasPf = p.structureComponents.some(component => component.statutoryType === 'PF Employee' || component.statutoryType === 'PF Employer')
  const nativeRequest = useMemo(() => {
    if (!currentBasicPay || !canPreviewPay || calendarDays === null || p.employee.clientId <= 0 || !assignedTemplate
      || payableDaysInput !== undefined && (!/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(payableDaysInput) || Number(payableDaysInput) > 999.99)) return undefined
    const lineIds = new Set(assignedTemplate.lines.map(line => String(line.componentId)))
    const amountOverrides = Object.fromEntries(Object.entries(p.salaryOverrides).filter(([id]) => lineIds.has(id))
      .map(([id, value]) => [id, Number(value.replaceAll(',', '').trim())]))
    return { clientId: p.employee.clientId, employeeId: p.employee.id > 0 ? p.employee.id : undefined, workLocationId: hasHardship && p.employee.workLocationId > 0 ? p.employee.workLocationId : undefined, template: assignedTemplate, components: p.salaryComponents, payPeriod, payrollDays: fallbackPayrollDays, payableDays: payableDaysInput === undefined ? null : Number(payableDaysInput),
      annualCtc: p.employee.annualCtc, skillCategory: p.employee.personalDetails.skillCategory, designation: p.employee.designation, employmentType: p.employee.personalDetails.employmentType, amountOverrides,
      pfApplicable: p.employee.pfApplicabilityChange?.applicable, pfCappingChange: p.employee.pfCappingChange, proRataChanges: p.employee.proRataChanges, deductionChanges: p.employee.statutoryDeductionChanges }
  }, [currentBasicPay, canPreviewPay, hasHardship, calendarDays, p.employee.id, p.employee.clientId, p.employee.workLocationId, p.employee.annualCtc, p.employee.personalDetails.skillCategory, p.employee.designation, p.employee.personalDetails.employmentType, p.employee.pfApplicabilityChange, p.employee.pfCappingChange, p.employee.proRataChanges, p.employee.statutoryDeductionChanges, assignedTemplate, p.salaryOverrides, p.salaryComponents, payPeriod, fallbackPayrollDays, payableDaysInput])
  useEffect(() => {
    if (!nativeRequest) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => void simulateBasicPay(nativeRequest, controller.signal).then(response => {
      if (controller.signal.aborted) return
      const result = response.data
      const matches = response.ok && result?.mode === 'Template' && result.clientId === nativeRequest.clientId
        && result.payPeriod === nativeRequest.payPeriod && result.templateId === String(nativeRequest.template.id)
      const error = matches && result.complete && result.net != null ? '' : response.error
        || result?.issues.find(issue => issue.severity === 'Error')?.message || 'The payroll engine could not verify this preview.'
      setNativePreview({ request: nativeRequest, result: matches ? result : null, error })
    }), 250)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [nativeRequest, revisionRefresh])
  const currentNative = nativePreview?.request === nativeRequest ? nativePreview : undefined
  const usesPayrollPreview = hasPf || hasHardship || usesCategory || effectiveDays != null || !!nativeRequest?.employeeId
  const pendingPreview = !!nativeRequest && !currentNative && usesPayrollPreview
  const nativeError = usesPayrollPreview ? currentNative?.error : undefined
  const unavailablePreview = pendingPreview || !!nativeError || hasHardship && !canPreviewPay
  const pfExclusionSource = 'PF Applicable is off in Employee Master'
  const excludedPfLines = currentNative?.result?.lines.filter(line => line.source === pfExclusionSource) ?? []
  const statutoryZeroLines = currentNative?.result?.lines.filter(line => line.source === 'Statutory deduction is off in Employee Master'
    || line.source === 'Statutory Bonus is applied from Regular Run') ?? []
  const pfApplied = currentNative?.result?.lines.some(line => line.source.startsWith('Effective-dated PF policy'))
  const professionalTax = (currentNative?.result ?? lastPreview)?.lines.find(line => line.code === 'PT' && !line.componentId && line.category === 'Deduction')
  const esicOff = p.structureComponents.some(component => component.category === 'Deduction' && isEsicComponent(component) && !deductionIncluded(String(component.id)))
  const pfOff = !(p.employee.pfApplicabilityChange?.applicable ?? readEmployeePfApplicability(p.employee.personalJson).saved)
  const policyResult = !nativeError ? currentNative?.result : undefined
  const excludedIds = new Set([...excludedPfLines, ...statutoryZeroLines].map(line => line.componentId))
  const previewAmounts = { ...p.salaryOverrides }
  for (const component of p.structureComponents) {
    const id = String(component.id), code = component.code.toUpperCase()
    const pf = component.statutoryType === 'PF Employee' || component.statutoryType === 'PF Employer'
      || component.category === 'Deduction' && ['PF', 'EPF'].includes(code)
      || component.category === 'Benefit' && ['PF_ER', 'EPF_ER', 'EPF_ADMIN', 'PF_ADMIN', 'EPF_EDLI', 'EDLI'].includes(code)
    if (component.category === 'Deduction' && !deductionIncluded(id) || esicOff && isEsicComponent(component) || pfOff && pf)
      excludedIds.add(id)
    if (excludedIds.has(id)) previewAmounts[id] = '0'
  }
  const employeeProRata = employeeProration(p.employee.personalJson, payPeriod, p.employee.proRataChanges)
  const calculatePay = (days: number) => calculateSalaryDetails(p.employee.annualCtc, p.salaryComponents, assignedTemplate, previewAmounts, {
    employeeProRata, allowPayableAbovePayrollDays: lastPreview?.allowPayableAbovePayrollDays,
    payrollDays, payableDays: days, skillCategory: p.employee.personalDetails.skillCategory, designation: p.employee.designation, employmentType: p.employee.personalDetails.employmentType,
    pfIncluded: pfOff ? 0 : 1,
    pfMonthlyCeiling: policyResult?.inputs.find(input => input.name === 'PF_MONTHLY_CEILING')?.value,
    dobMonth: policyResult?.inputs.find(input => input.name === 'DOB_MONTH')?.value,
    payrollMonth: policyResult?.inputs.find(input => input.name === 'PAYROLL_MONTH')?.value,
    birthdayAllowanceIncluded: safeJsonObject<{ birthdayAllowanceIncluded?: boolean }>(p.employee.personalJson, {}).birthdayAllowanceIncluded !== false,
    birthdayMonthEligible: policyResult?.inputs.find(input => input.name === 'BIRTHDAY_MONTH_ELIGIBLE')?.value,
    wageRate: policyResult?.lines.find(line => line.inputs?.WAGE_RATE != null)?.inputs.WAGE_RATE,
  })
  const fullMonthRows = currentBasicPay && assignedTemplate ? calculatePay(payrollDays) : []
  const previewRows = !fullMonthRows.length || !validDays ? [] : payableDays === payrollDays ? fullMonthRows : calculatePay(payableDays)
  const fullMonthById = new Map(fullMonthRows.map(row => [String(row.component.id), row]))
  const calculatedById = new Map(policyResult ? policyResult.lines.map(line => [line.componentId, line.earned])
    : unavailablePreview ? [] : previewRows.map(row => [String(row.component.id), row.earned]))
  const policyMonthly = new Map(policyResult?.lines.filter(line => payableDays === payrollDays || line.source === pfExclusionSource
    || isMonthlySplitOutput(policyResult, line) || line.source === 'Saved ESIC policy' || line.source.toLowerCase().includes('hardship rate')).map(line => [line.componentId, line.dailyRate ?? line.monthly]))
  const totals = calculateSalaryTotals(fullMonthRows.length ? fullMonthRows : p.structureComponents.map(component => {
    const componentId = String(component.id)
    const monthly = Number(p.savedAmounts[componentId] || 0) * (component.calculationType === 'Daily Rate' ? payrollDays : 1)
    return { line: { componentId, value: '' }, component, monthly, annual: monthly * 12 }
  }))
  const previewError = nativeError || (hasHardship && !canPreviewPay ? 'Payroll preview access is required for this location-based calculation.' : !policyResult ? previewRows.find(row => row.error)?.error : '')
  const previewNet = policyResult?.net ?? (previewRows.length && !previewError && !pendingPreview ? calculateSalaryTotals(previewRows, 'earned').net : null)
  const badgeClass = (category: string) => category.toLowerCase().replace(/\s+/g, '-')
  const setPersonal = <K extends keyof EmployeePersonalDetails>(key: K, value: EmployeePersonalDetails[K]) => p.setEmployee({ ...p.employee, personalDetails: { ...personal, [key]: value } })
  const copyCorrespondence = (checked: boolean) => p.setEmployee({ ...p.employee, personalDetails: { ...personal, permanentAddress: checked ? personal.correspondenceAddress : personal.permanentAddress } })
  const setPayment = <K extends keyof EmployeePaymentDetails>(key: K, value: EmployeePaymentDetails[K]) => p.setEmployee({ ...p.employee, paymentDetails: { ...payment, [key]: value } })
  const selectedInfotype = employeeInfotypes.find(item => item.code === p.employeeInfotype) ?? employeeInfotypes[1]
  const managerOptions = [{ value: '', label: 'No reporting manager' }, ...p.managerUsers.filter(user => !p.employee.clientId || !user.clientId || user.clientId === p.employee.clientId).map(user => ({ value: user.id, label: `${user.displayName || user.email} / ${user.email}${user.clientName ? ` / ${user.clientName}` : ''}` }))]
  return <section className="employee-card"><header><div><span className="eyebrow purple">{p.employee.id ? 'Edit employee' : 'New employee'}</span><h3>{p.employee.id ? `${p.employee.firstName} ${p.employee.lastName}`.trim() || p.employee.employeeCode : 'Employee details'}</h3><p>{p.employee.employeeCode || 'New code'} / {clientNameFor(p.clients, p.employee.clientId)} / {p.employee.isActive ? 'Active' : 'Inactive'}</p></div><button type="button" className="employee-modal-close" onClick={p.closeModal}>x</button></header>
    <div className="employee-editor-body">
    <section className="employee-basic-strip"><article><span>Code</span><b>{p.employee.employeeCode || '-'}</b></article><article><span>DOJ</span><b>{dateText(p.employee.dateOfJoining) || '-'}</b></article><article><span>Grade</span><b>{p.employee.grade || '-'}</b></article><article><span>Location</span><b>{workLocationName(p.locations, p.employee.workLocationId)}</b></article><article><span>{historicalPay ? 'Current Annual CTC' : 'Annual CTC'}</span><b>{money(p.employee.annualCtc || 0)}</b></article></section>
    <Tabs className="employee-infotype-tabs" activeKey={p.employeeInfotype} onChange={code => { setHistoricalPayId(undefined); p.setEmployeeInfotype(code) }} items={employeeInfotypes.map(item => ({ key: item.code, label: `${item.code} - ${item.name}` }))} />
    <section className="employee-infotype-editor"><h4>{selectedInfotype.code} - {selectedInfotype.name}</h4>
    {p.employeeInfotype === '0000' && <EmployeeActionEditor employee={p.employee} locations={p.locations} deps={p.deps} desigs={p.desigs} grades={p.grades} runEmployeeAction={p.runEmployeeAction} />}
    {p.employeeInfotype === '0001' && <div className="grid">{!p.clientScoped && <F l="Client"><Sel v={String(p.employee.clientId || '')} set={p.applyClient} a={p.clients.map(clientChoice)} /></F>}<F l="Employee code"><input value={p.employee.employeeCode} onChange={event => p.setEmployeeCode(event.target.value)} /></F><F l="Work email"><input value={p.employee.workEmail} onChange={event => p.setEmployee({ ...p.employee, workEmail: event.target.value })} /></F><F l="Department"><Sel v={p.employee.department} set={value => p.setEmployee({ ...p.employee, department: value })} a={p.deps} /></F><F l="Designation"><Sel v={p.employee.designation} set={value => p.setEmployee({ ...p.employee, designation: value })} a={p.desigs} /></F><F l="Employee Grade"><Sel v={p.employee.grade} set={value => p.setEmployee({ ...p.employee, grade: value })} a={p.grades} /></F><F l="Employee type"><Sel v={personal.employmentType || ''} set={value => setPersonal('employmentType', value)} a={p.employmentTypes} /></F><F l="Employee category"><Sel v={personal.skillCategory || ''} set={value => setPersonal('skillCategory', value)} a={p.skillCategories} /></F><F l="Work location"><Sel v={String(p.employee.workLocationId || '')} set={value => p.setEmployee({ ...p.employee, workLocationId: Number(value.split(':')[0] || 0) })} a={p.locations.filter(item => item.isActive && item.clientId === p.employee.clientId).map(item => `${item.id}:${item.name}`)} /></F><F l="Reporting manager"><SearchSelect value={p.employee.reportingManagerUserId ?? ''} onChange={value => p.setEmployee({ ...p.employee, reportingManagerUserId: value ? Number(value) : null })} options={managerOptions} /></F><Chk l="Portal access" v={p.employee.portalAccess} set={value => p.setEmployee({ ...p.employee, portalAccess: value })} /><Chk l="Active" v={p.employee.isActive} set={value => p.setEmployee({ ...p.employee, isActive: value })} /></div>}
    {p.employeeInfotype === '0002' && <div className="grid">
      <F l="First name"><input value={p.employee.firstName} onChange={event => p.setEmployee({ ...p.employee, firstName: event.target.value })} /></F>
      <F l="Last name"><input value={p.employee.lastName} onChange={event => p.setEmployee({ ...p.employee, lastName: event.target.value })} /></F>
      <F l="Gender"><Sel v={p.employee.gender} set={value => p.setEmployee({ ...p.employee, gender: value })} a={['Male', 'Female', 'Other']} /></F>
      <F l="Date of joining"><input type="date" value={p.employee.dateOfJoining} onChange={event => p.setEmployee({ ...p.employee, dateOfJoining: event.target.value })} /></F>
      <F l="Date of birth"><input type="date" value={personal.dateOfBirth || ''} onChange={event => setPersonal('dateOfBirth', event.target.value)} /></F>
      <F l="PAN"><input value={personal.panNumber || ''} onChange={event => setPersonal('panNumber', event.target.value)} /></F>
      <F l="Aadhaar"><input value={personal.aadhaarNumber || ''} onChange={event => setPersonal('aadhaarNumber', event.target.value)} /></F>
      <F l="UAN Number"><input value={personal.uanNumber || ''} onChange={event => setPersonal('uanNumber', event.target.value)} /></F>
      <F l="Mobile"><input value={personal.mobile || ''} onChange={event => setPersonal('mobile', event.target.value)} /></F>
    </div>}
    {p.employeeInfotype === '0006' && <div className="grid"><F l="Address" w><input value={personal.address || ''} onChange={event => setPersonal('address', event.target.value)} /></F><F l="Correspondence Address" w><input value={personal.correspondenceAddress || ''} onChange={event => setPersonal('correspondenceAddress', event.target.value)} /></F><label className="employee-same-address"><input type="checkbox" checked={!!personal.correspondenceAddress && personal.permanentAddress === personal.correspondenceAddress} onChange={event => copyCorrespondence(event.target.checked)} />Same as correspondence address</label><F l="Permanent Address" w><input value={personal.permanentAddress || ''} onChange={event => setPersonal('permanentAddress', event.target.value)} /></F></div>}
    {p.employeeInfotype === '0008' && (historicalPay
      ? profileRecord && (profileRecord.id < 0 || profileRecord.actionType === 'Closed Excel Salary')
        ? <EmployeeBasicPayHistoryPreview key={profileRecord.id} record={profileRecord} templates={p.templates} components={p.salaryComponents} onBack={returnToCurrentPay} />
        : <SalaryProfileEditor key={historicalPayId} row={profileRecord} employee={p.employee} templates={salaryTemplates} components={p.salaryComponents}
            history={p.infotypes} onBack={returnToCurrentPay} onSaved={() => { returnToCurrentPay(); setNativePreview(undefined); setRevisionRefresh(v => v + 1); p.onProfileSaved() }} />
      : <div className="employee-salary-panel" tabIndex={-1} ref={currentPayPanel}>
      {(p.employee.id > 0 || hasPf) && <div className="employee-pay-actions">
        {p.employee.id > 0 && <Button disabled={p.saving} onClick={() => setHistoricalPayId(0)}>+ Add salary profile</Button>}
        {hasPf && assignedTemplate && <EmployeePfCapping personalJson={p.employee.personalJson}
          templateCap={templatePfCapping(assignedTemplate, p.salaryComponents)} change={p.employee.pfCappingChange}
          disabled={p.saving || pfOff} onChange={pfCappingChange => p.setEmployee({ ...p.employee, pfCappingChange })} />}
      </div>}
      {!assignedTemplate && <Alert showIcon type="warning" message={unavailableAssignment ? `Assigned salary template #${salaryAssignment} is unavailable for this client` : 'Salary template not assigned'} description={unavailableAssignment ? 'Existing salary data is retained. Choose a template available for this client, or select No template assigned to clear the link.' : salaryTemplates.length ? 'Existing Basic Pay and Annual CTC are retained. Select a salary template when you are ready to bind it.' : 'Existing Basic Pay and Annual CTC are retained. Create a salary template for this client, then select it here.'} />}
      <div className={initialCtc ? "employee-salary-controls has-initial-ctc" : "employee-salary-controls"}><F l="Salary template"><Select className="app-search-select" aria-label="Salary template" aria-invalid={unavailableAssignment} showSearch optionFilterProp="label" value={salaryAssignment && salaryAssignment !== '0' ? salaryAssignment : ''} onChange={p.applyStructure} options={[{ value: '', label: 'No template assigned' }, ...(unavailableAssignment ? [{ value: salaryAssignment, label: `Unavailable assigned template (#${salaryAssignment})`, disabled: true }] : []), ...salaryTemplates.map(item => ({ value: String(item.id), label: item.name }))]} /></F>
        <F l="Annual CTC"><EmployeeCtcInput label="Annual CTC" annualCtc={p.employee.annualCtc} onChange={p.applyCtc} disabled={p.saving} /></F>
        <F l="Monthly CTC"><EmployeeCtcInput label="Monthly CTC" annualCtc={p.employee.annualCtc} onChange={p.applyCtc} disabled={p.saving} /></F>
        {initialCtc && initialId && <F l="Initial CTC"><BasicPayAmountInput key={initialId} label="Initial CTC"
          value={p.salaryOverrides[initialId] ?? p.savedAmounts[initialId] ?? p.savedAmounts[initialCtc.code] ?? ''}
          onChange={!p.saving && editableAmount(initialCtc) ? value => p.empLine(initialId, value) : undefined} /></F>}
        <F l="Preview month"><input type="month" value={payPeriod} aria-invalid={calendarDays === null} onChange={event => { setPreviewMonth(event.target.value); setPayableDaysInput(undefined) }} /></F>
        <F l="Payable days"><input type="number" inputMode="decimal" min={0} max={maxPayableDays} step={0.01} readOnly={splitAttendance} title={splitAttendance ? 'Edit split days in Monthly Attendance' : undefined} value={payableDaysText} aria-invalid={!validDays} onChange={event => setPayableDaysInput(event.target.value)} /></F>
      </div>
      <div className="employee-salary-summary"><article><span>{policyResult ? 'Preview gross' : hasDailyRates ? `${payrollDays}-day gross equivalent` : 'Monthly gross'}</span><b>{unavailablePreview ? '—' : money(policyResult?.gross ?? totals.gross)}</b></article><article><span>{policyResult ? 'Preview deductions' : hasDailyRates ? `${payrollDays}-day deduction equivalent` : 'Monthly deductions'}</span><b>{unavailablePreview ? '—' : money(policyResult?.deductions ?? totals.deductions)}</b></article>
        <article className="employee-net-preview"><span><WalletOutlined /> Net salary preview</span><output aria-label="Net salary preview" aria-live="polite">{pendingPreview ? 'Calculating…' : previewNet !== null && Number.isFinite(previewNet) ? `Rs ${previewNet.toLocaleString('en-IN', { maximumFractionDigits: 2 })}` : '—'}</output><small>{calendarDays === null ? 'Select a preview month.' : !validDays ? `Enter 0 to ${maxPayableDays} days.` : `${payableDays} of ${payrollDays} days${excludedPfLines.length ? ' · PF off' : pfApplied ? ' · PF policy applied' : policyResult ? ' · Payroll engine' : pendingPreview || previewError ? '' : ' · Template estimate'}`}</small>{policyResult?.pfCappingStatus && <small>PF Capping {policyResult.pfCappingStatus}</small>}</article>
        <article><span>{revisedMonthlyCtc ? 'Annual CTC at revision' : 'Annual CTC'}</span><b>{money(revisedMonthlyCtc ? Number(revisedMonthlyCtc) * 12 : p.employee.annualCtc)}</b>
          {revisedMonthlyCtc && currentRevision && <small>Effective {dateText(currentRevision.effectiveFrom)}</small>}</article></div>
      <MonthlySplitSummary lines={policyResult?.monthlySplit} />
      {policyResult?.issues.filter(issue => issue.component === 'Hardship allowance' && issue.severity === 'Warning').map(issue => <Alert key={issue.message} type="warning" showIcon message={issue.message} description={issue.action} />)}
      {previewError && <Alert type="warning" showIcon message={`Net salary preview unavailable. ${previewError}`} />}
      {assignedTemplate && <small>Pro rata changes apply from {payPeriod} until changed. OFF pays the full monthly earning once when payable days are positive.</small>}
      <div className="employee-salary-table">
        <div className="employee-salary-row employee-salary-head"><span>Component</span><span>Name</span><span>{hasDailyRates ? 'Monthly / daily rate' : 'Monthly'}</span><span>Annual</span><span>Calculated data<SalaryFieldHelp label="Calculated data" text="Amount for the selected month and payable days, including any applicable PF policy. Employee pro rata choices apply from the preview month until changed. Use template restores the default." example="Rs 31,000 with pro-rata and 21 of 31 payable days gives Rs 21,000." /></span></div>
        {p.structureComponents.length ? p.structureComponents.map(component => {
          const id = String(component.id), fullAmount = fullMonthById.get(id)
          const formula = salaryRuleExpression(assignedTemplate?.lines.find(line => String(line.componentId) === id), component)
          const dailyRate = component.calculationType === 'Daily Rate'
          const testedMonthly = policyMonthly.get(id)
          const deduction = component.category === 'Deduction'
          const pfDeduction = isPfDeduction(component)
          const esicDeduction = component.category === 'Deduction' && isEsicComponent(component)
          const excluded = excludedIds.has(id)
          const calculated = excluded ? 0 : calculatedById.get(id)
          const postingRate = component.code.toUpperCase() === 'HARDSHIP_RATE' && !!policyResult?.lines.some(line => line.componentId === id && line.source.toLowerCase().includes('hardship rate'))
          const policyAmount = !!policyResult?.lines.some(line => line.componentId === id && (line.source === 'Saved ESIC policy' || isMonthlySplitOutput(policyResult, line)))
          const value = excluded ? '0' : (postingRate || policyAmount) && testedMonthly !== undefined ? String(testedMonthly) : p.salaryOverrides[id] ?? (testedMonthly !== undefined ? String(testedMonthly) : fullAmount ? fullAmount.error ? '' : String(fullAmount.dailyRate ?? fullAmount.monthly) : p.savedAmounts[id] ?? '')
          const update = !excluded && !postingRate && !policyAmount && editableAmount(component) && !p.saving ? (amount: string) => p.empLine(id, amount) : undefined
          return <div className="employee-salary-row" key={`${salaryAssignment}:${id}`}>
            <div className="employee-salary-code"><span className={`salary-badge ${badgeClass(component.category)}`}>{component.category}</span><b title={component.code}>{component.code}</b></div>
            <div><strong title={component.name}>{component.name}</strong>
              {formula && <code className="employee-salary-formula" title={formula}>{formula}</code>}
              <EmployeeProRata component={component} line={assignedTemplate?.lines.find(line => String(line.componentId) === id)}
                month={payPeriod} override={employeeProRata[id]} disabled={p.saving}
                onChange={change => p.setEmployee({ ...p.employee, proRataChanges: withProRataChange(p.employee.proRataChanges, change) })} />
              {deduction && <div title={esicDeduction ? 'Controls both Employee and Employer ESIC' : undefined}>
                {pfDeduction ? <EmployeePfApplicability personalJson={p.employee.personalJson} change={p.employee.pfApplicabilityChange}
                  disabled={p.saving || !knownOptionalPf} label={`Include ${component.name}`} onChange={pfApplicabilityChange => p.setEmployee({ ...p.employee, pfApplicabilityChange })} />
                  : <Checkbox aria-label={`Include ${component.name}`} disabled={p.saving}
                    checked={deductionIncluded(id)}
                    onChange={event => setDeduction(id, event.target.checked)}>Include</Checkbox>}
              </div>}
            </div>
            <div><BasicPayAmountInput label={`${component.name} ${dailyRate ? 'daily rate' : 'monthly'}`} value={value} onChange={update} />
              {dailyRate && <small>Rs / day · {employeeSalaryPeriodAmount(value, payrollDays) || '—'} this month</small>}</div>
            <div><BasicPayAmountInput label={`${component.name} annual`} value={value} units={dailyRate ? payrollDays * 12 : 12} onChange={update} />
              {dailyRate && <small>12 × {payrollDays}-day equivalent</small>}</div>
            <output aria-label={`${component.name} calculated amount`}>{calculated !== undefined && Number.isFinite(calculated) ? `Rs ${calculated.toLocaleString('en-IN', { maximumFractionDigits: 2 })}` : '—'}</output>
          </div>
        }) : <p className="employee-salary-empty">Select a salary template to preview the salary breakup for this CTC.</p>}
        {professionalTax && <div className="employee-salary-row">
          <div className="employee-salary-code"><span className="salary-badge deduction">Deduction</span><b>PT</b></div>
          <div><strong>Professional Tax</strong>
            <code className="employee-salary-formula">{professionalTax.formula || professionalTax.source}</code>
            <div><Checkbox aria-label="Include Professional Tax" disabled={p.saving}
            checked={deductionIncluded('PT')} onChange={event => setDeduction('PT', event.target.checked)}>Include</Checkbox></div></div>
          <span>—</span><span>—</span>
          <output aria-label="Professional Tax calculated amount">{!deductionIncluded('PT') ? 'Rs 0' : pendingPreview ? 'Calculating…' : money(professionalTax.earned)}</output>
        </div>}
      </div>
    </div>)}
    {p.employeeInfotype === '0009' && <div className="grid"><F l="Bank"><input value={payment.bankName || ''} onChange={event => setPayment('bankName', event.target.value)} /></F><F l="Account no"><input value={payment.bankAccountNo || ''} onChange={event => setPayment('bankAccountNo', event.target.value)} /></F><F l="IFSC"><input value={payment.ifscCode || ''} onChange={event => setPayment('ifscCode', event.target.value)} /></F><F l="Payment mode"><Sel v={payment.paymentMode || ''} set={value => setPayment('paymentMode', value)} a={['Bank Transfer', 'Cheque', 'Cash']} /></F></div>}
    {p.employeeInfotype === 'DOCS' && <EmployeeAttachmentPanel employeeId={p.employee.id} clientId={p.employee.clientId} />}
    {p.employeeInfotype === '360' && <EmployeeActivity360 employeeId={p.employee.id} clientId={p.employee.clientId} />}
    {!historicalPay && p.employeeInfotype !== '0000' && p.employeeInfotype !== 'DOCS' && p.employeeInfotype !== '360' && <div className="grid"><F l="Change reason" w><input value={p.changeReason} onChange={event => p.setChangeReason(event.target.value)} placeholder="Reason for this infotype change" /></F></div>}
    </section>
    {p.employee.id > 0 && p.employee.clientId > 0 && !['0000', 'DOCS', '360'].includes(p.employeeInfotype) && <div hidden={!!historicalPay}>
      <EmployeeDynamicFields employeeId={p.employee.id} clientId={p.employee.clientId} infotypeCode={p.employeeInfotype} changeReason={p.changeReason} />
    </div>}
    {p.employeeInfotype === '0008' && p.employee.id > 0 && <div hidden={!!historicalPay}>
      <EmptySalarySetupCleanup employeeId={p.employee.id} clientId={p.employee.clientId} employeeCode={p.employee.employeeCode} onApplied={p.closeModal} />
    </div>}
    <InfotypeHistory employee={p.employee} infotypeCode={p.employeeInfotype} infotypes={p.infotypes} clients={p.clients} locations={p.locations} managerUsers={p.managerUsers} templates={p.templates} onEditSalary={!historicalPay && p.employeeInfotype === '0008' && !p.saving ? row => setHistoricalPayId(row.id) : undefined} />
    {!historicalPay && p.saveError && <Alert type="error" showIcon role="alert" message={p.saveError} />}
    </div>
    <div className="actions">
      <button type="button" className="secondary" onClick={p.closeModal}>{p.employeeInfotype === 'DOCS' || p.employeeInfotype === '360' ? 'Close' : 'Cancel'}</button>
      {p.employeeInfotype === 'DOCS' && !p.employee.id && <button type="button" onClick={() => p.setEmployeeInfotype('0001')}>Enter employee details</button>}
      {!historicalPay && p.employeeInfotype !== 'DOCS' && p.employeeInfotype !== '360' && <button id="employee-infotype-save" type="button" className={p.dirty ? 'employee-update' : undefined} disabled={p.saving || p.employeeInfotype === '0000'} onClick={p.saveEmployee}>{p.saving ? (p.employee.id ? 'Updating…' : 'Saving…') : p.dirty ? 'Update' : 'Save infotype'}</button>}
    </div></section>
}

function EmployeeActivity360({ employeeId, clientId }: { employeeId: number; clientId: number }) {
  const [events, setEvents] = useState<PersonActivityEvent[]>([])
  const [module, setModule] = useState('')
  useEffect(() => { if (employeeId) void getEmployeeActivity360(employeeId).then(setEvents) }, [employeeId])
  if (!employeeId) return <p className="employee-salary-empty">Save the employee first to view the consolidated activity timeline.</p>
  const modules = Array.from(new Set(events.map(row => row.moduleCode).filter(Boolean)))
  const visible = module ? events.filter(row => row.moduleCode === module) : events
  const candidateId = events.find(row => Number(row.candidateId) > 0)?.candidateId || 0
  return <section className="employee-360-panel">
    <header><div><h4>Person-centric activity timeline</h4><p>Recruitment history, infotype changes and secure document actions remain connected after candidate-to-employee conversion.</p></div><SearchSelect value={module} onChange={value => setModule(String(value))} options={selectOptions(modules, 'All modules')} /></header>
    <div className="employee-360-timeline">{visible.map(row => <article key={`${row.moduleCode}-${row.eventType}-${row.id}`}><i /><div><b>{row.eventTitle}</b><p>{row.eventSummary || row.eventType}</p><small>{new Date(row.occurredAt).toLocaleString('en-IN')} · {row.actorName || 'System'} · {row.moduleCode}</small></div></article>)}{!visible.length && <p>No consolidated activity is available yet.</p>}</div>
    {candidateId > 0 && <EntityAttachmentPanel entityType="CANDIDATE" entityId={candidateId} clientId={clientId} moduleCode="RECRUITMENT" formCodes={['EMPLOYEE_REFERRAL', 'CANDIDATE_APPLICATION', 'PRE_ONBOARDING']} title="Recruitment documents" description="Read-only candidate documents retained in the global document system; files are not duplicated during employee conversion." readOnly />}
  </section>
}

function EmployeeActionEditor(p: { employee: Employee; locations: WorkLocation[]; deps: string[]; desigs: string[]; grades: string[]; runEmployeeAction: (request: EmployeeActionRequest) => Promise<void> }) {
  const [action, setAction] = useState<EmployeeActionRequest>(() => actionFromEmployee(p.employee))
  useEffect(() => { setAction(actionFromEmployee(p.employee)) }, [p.employee.id])
  const set = <K extends keyof EmployeeActionRequest>(key: K, value: EmployeeActionRequest[K]) => setAction(current => ({ ...current, [key]: value }))
  const submit = () => {
    void p.runEmployeeAction({ ...action, employeeId: p.employee.id, salaryStructureId: '', annualCtc: 0, salaryJson: '{}' })
  }
  if (!p.employee.id) return <p className="employee-salary-empty">Save the employee first to enable infotype actions.</p>
  return <section className="employee-action-box"><div className="grid"><F l="Action"><Sel v={action.actionType} set={value => set('actionType', value)} a={['Promotion', 'Demotion', 'Transfer', 'Retire', 'Terminate', 'Resign', 'Rehire']} /></F><F l="Effective date"><input type="date" value={action.effectiveDate} onChange={event => set('effectiveDate', event.target.value)} /></F><F l="Reason"><input value={action.reason} onChange={event => set('reason', event.target.value)} /></F><F l="Department"><Sel v={action.department} set={value => set('department', value)} a={p.deps} /></F><F l="Designation"><Sel v={action.designation} set={value => set('designation', value)} a={p.desigs} /></F><F l="Grade"><Sel v={action.grade} set={value => set('grade', value)} a={p.grades} /></F><F l="Work location"><Sel v={String(action.workLocationId || '')} set={value => set('workLocationId', Number(value.split(':')[0] || 0))} a={p.locations.filter(item => item.isActive && item.clientId === p.employee.clientId).map(item => `${item.id}:${item.name}`)} /></F></div><button type="button" onClick={submit}>Save action</button></section>
}

function InfotypeHistory(p: { employee: Employee; infotypeCode: EmployeeInfotypeCode; infotypes: EmployeeInfotypeRecord[]; clients: Client[]; locations: WorkLocation[]; managerUsers: WorkflowApprover[]; templates: Structure[]; onEditSalary?: (row: EmployeeInfotypeRecord) => void }) {
  if (!p.employee.id || p.infotypeCode === 'DOCS' || p.infotypeCode === '360') return null
  const rows = p.infotypes.filter(row => row.infotypeCode === p.infotypeCode).sort((a, b) => statusRank(a.status) - statusRank(b.status) || String(b.effectiveFrom).localeCompare(String(a.effectiveFrom)))
  const infotypeName = employeeInfotypes.find(item => item.code === p.infotypeCode)?.name ?? 'Infotype'
  const actions = p.onEditSalary ? (row: EmployeeInfotypeRecord) => {
    if (row.actionType === 'Salary Template Revision' || row.employeeId !== p.employee.id || row.clientId !== p.employee.clientId) return null
    const action = row.id < 0 || row.actionType === 'Closed Excel Salary' ? 'View' : 'Edit'
    return <Button size="small" aria-label={`${action} salary profile from ${dateText(row.effectiveFrom)}`} onClick={() => p.onEditSalary?.(row)}>{action}</Button>
  } : undefined
  const columns = infotypeHistoryColumns(p.infotypeCode, p)
  if (rows.some(row => row.actionType === 'Salary Template Revision')) columns.push({
    key: 'revisionCtc', label: 'Monthly CTC revision', width: '210px',
    value: row => row.actionType === 'Salary Template Revision'
      ? `${infotypeValue(row, ['PreviousMonthlyCtc'])} → ${infotypeValue(row, ['CalculatedMonthlyCtc'])}` : '',
  })
  return <section className="employee-history-grid single"><div><h4>{p.infotypeCode} - {infotypeName} historical records</h4><DataTable rows={rows} getRowId={row => row.id} emptyText="No records for this infotype yet." exportFileName={`employee-infotypes-${p.employee.employeeCode}-${p.infotypeCode}`} columns={columns} actions={actions} actionsWidth={94} /></div></section>
}

function infotypeHistoryColumns(code: EmployeeInfotypeCode, refs: { clients: Client[]; locations: WorkLocation[]; managerUsers: WorkflowApprover[]; templates: Structure[] }): Column<EmployeeInfotypeRecord>[] {
  const common: Column<EmployeeInfotypeRecord>[] = [
    { key: 'status', label: 'Status', width: '110px', render: row => <span className={`employee-status-pill ${row.status.toLowerCase()}`}>{row.status}</span>, value: row => row.status },
    { key: 'actionType', label: 'Action', width: '130px' },
    { key: 'effectiveFrom', label: 'From', width: '120px', value: row => dateText(row.effectiveFrom) },
    { key: 'effectiveTo', label: 'To', width: '120px', value: row => dateText(row.effectiveTo) }
  ]
  const trail: Column<EmployeeInfotypeRecord>[] = [
    { key: 'changeReason', label: 'Reason', width: '180px' },
    { key: 'createdBy', label: 'By', width: '140px' }
  ]
  const valueColumn = (key: string, label: string, path: string[], width = '150px', map?: (value: unknown) => string): Column<EmployeeInfotypeRecord> => ({ key, label, width, value: row => infotypeValue(row, path, map) })
  const clientName = (value: unknown) => refs.clients.find(client => client.id === Number(value))?.name || String(value || '')
  const locationName = (value: unknown) => refs.locations.find(location => location.id === Number(value))?.name || String(value || '')
  const managerName = (value: unknown) => refs.managerUsers.find(user => user.id === Number(value))?.displayName || String(value || '')
  const templateName = (value: unknown) => refs.templates.find(template => String(template.id) === String(value))?.name || String(value || '')
  const byCode: Record<EmployeeInfotypeCode, Column<EmployeeInfotypeRecord>[]> = {
    '0000': [valueColumn('activeValue', 'Active', ['IsActive', 'isActive']), valueColumn('dojValue', 'Joining date', ['DateOfJoining', 'dateOfJoining'])],
    '0001': [valueColumn('clientValue', 'Client', ['ClientId', 'clientId'], '170px', clientName), valueColumn('deptValue', 'Department', ['Department', 'department']), valueColumn('desigValue', 'Designation', ['Designation', 'designation']), valueColumn('gradeValue', 'Grade', ['Grade', 'grade']), valueColumn('locationValue', 'Location', ['WorkLocationId', 'workLocationId'], '170px', locationName), valueColumn('managerUserValue', 'Manager user', ['ReportingManagerUser', 'reportingManagerUser', 'ReportingManagerUserId', 'reportingManagerUserId'], '190px', managerName), valueColumn('emailValue', 'Work email', ['WorkEmail', 'workEmail'], '190px')],
    '0002': [valueColumn('firstNameValue', 'First name', ['FirstName', 'firstName']), valueColumn('lastNameValue', 'Last name', ['LastName', 'lastName']), valueColumn('genderValue', 'Gender', ['Gender', 'gender']), valueColumn('dobValue', 'DOB', ['PersonalDetails.DateOfBirth', 'personalDetails.dateOfBirth', 'PersonalDetails.dateOfBirth']), valueColumn('panValue', 'PAN', ['PersonalDetails.PanNumber', 'personalDetails.panNumber']), valueColumn('uanValue', 'UAN', ['PersonalDetails.UanNumber', 'personalDetails.uanNumber']), valueColumn('mobileValue', 'Mobile', ['PersonalDetails.Mobile', 'personalDetails.mobile'])],
    '0006': [valueColumn('addressValue', 'Address', ['Address', 'address'], '220px'), valueColumn('correspondenceValue', 'Correspondence', ['CorrespondenceAddress', 'correspondenceAddress'], '220px'), valueColumn('permanentValue', 'Permanent', ['PermanentAddress', 'permanentAddress'], '220px')],
    '0008': [valueColumn('templateValue', 'Template', ['SalaryStructureId', 'salaryStructureId'], '180px', templateName), valueColumn('ctcValue', 'Annual CTC', ['AnnualCtc', 'annualCtc']), valueColumn('componentsValue', 'Components', ['SalaryComponents', 'salaryComponents'], '260px')],
    '0009': [valueColumn('bankValue', 'Bank', ['BankName', 'bankName']), valueColumn('accountValue', 'Account no', ['BankAccountNo', 'bankAccountNo'], '180px'), valueColumn('ifscValue', 'IFSC', ['IfscCode', 'ifscCode']), valueColumn('modeValue', 'Mode', ['PaymentMode', 'paymentMode'])],
    'DOCS': [],
    '360': []
  }
  return [...common, ...byCode[code], ...trail]
}

function infotypeValue(row: EmployeeInfotypeRecord, paths: string[], map?: (value: unknown) => string) {
  const data = safeJsonRecord(row.dataJson) as Record<string, unknown>
  const values = paths.map(path => nestedValue(data, path)).filter(value => value !== undefined && value !== null && value !== '')
  const value = values[0]
  if (value === undefined || value === null || value === '') return ''
  if (map) return map(value)
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'number') return value.toLocaleString('en-IN')
  if (typeof value === 'object') return objectSummary(value as Record<string, unknown>)
  return String(value)
}

function objectSummary(value: Record<string, unknown>) {
  const entries = Object.entries(value).filter(([, item]) => item !== undefined && item !== null && item !== '')
  if (!entries.length) return ''
  return entries.slice(0, 4).map(([key, item]) => `${key}: ${typeof item === 'number' ? item.toLocaleString('en-IN') : String(item)}`).join(', ') + (entries.length > 4 ? '...' : '')
}

function nestedValue(source: Record<string, unknown>, path: string) {
  return path.split('.').reduce<unknown>((current, key) => current && typeof current === 'object' ? (current as Record<string, unknown>)[key] : undefined, source)
}

function statusRank(status: string) {
  return status.toLowerCase() === 'active' ? 0 : 1
}

function actionFromEmployee(employee: Employee): EmployeeActionRequest {
  return { employeeId: employee.id, actionType: !employee.isActive || employee.lastWorkingDate ? 'Rehire' : 'Promotion', effectiveDate: new Date().toISOString().slice(0, 10), reason: '', department: employee.department, designation: employee.designation, grade: employee.grade, workLocationId: employee.workLocationId, salaryStructureId: employee.salaryStructureId, annualCtc: employee.annualCtc, salaryJson: employee.salaryJson || '{}' }
}

function dateText(value?: string | null) {
  return value ? String(value).slice(0, 10) : ''
}

function clientNameFor(clients: Client[], id: number) {
  return clients.find(client => client.id === id)?.name || 'No client'
}

function workLocationName(locations: WorkLocation[], id: number) {
  return locations.find(location => location.id === id)?.name || '-'
}

function normalizeEmployeeDetails(row: Employee): Employee {
  const personalJson = safeJsonRecord(row.personalJson)
  const paymentJson = safeJsonRecord(row.paymentJson)
  const salaryComponents = Object.keys(row.salaryComponents || {}).length ? row.salaryComponents : numberRecord(row.salaryJson)
  return {
    ...row,
    grade: row.grade || '',
    reportingManagerUserId: row.reportingManagerUserId ? Number(row.reportingManagerUserId) : null,
    salaryComponents,
    salaryJson: JSON.stringify(salaryComponents),
    personalDetails: {
      ...personal0,
      ...row.personalDetails,
      employmentType: row.personalDetails?.employmentType || String(personalJson.employmentType || ''),
      skillCategory: row.personalDetails?.skillCategory || String(personalJson.skillCategory || ''),
      dateOfBirth: row.personalDetails?.dateOfBirth || personalJson.dateOfBirth || personalJson.dob || '',
      panNumber: row.personalDetails?.panNumber || personalJson.panNumber || personalJson.pan || '',
      aadhaarNumber: row.personalDetails?.aadhaarNumber || personalJson.aadhaarNumber || personalJson.aadhaar || '',
      uanNumber: row.personalDetails?.uanNumber || personalJson.uanNumber || personalJson.uan || '',
      esicNumber: row.personalDetails?.esicNumber || personalJson.esicNumber || personalJson.esic || '',
      mobile: row.personalDetails?.mobile || personalJson.mobile || '',
      address: row.personalDetails?.address || personalJson.address || '',
      correspondenceAddress: row.personalDetails?.correspondenceAddress || personalJson.correspondenceAddress || '',
      permanentAddress: row.personalDetails?.permanentAddress || personalJson.permanentAddress || ''
    },
    paymentDetails: {
      ...payment0,
      ...row.paymentDetails,
      bankName: row.paymentDetails?.bankName || paymentJson.bankName || paymentJson.bank || '',
      bankAccountNo: row.paymentDetails?.bankAccountNo || paymentJson.bankAccountNo || paymentJson.account || paymentJson.accountNumber || '',
      ifscCode: row.paymentDetails?.ifscCode || paymentJson.ifscCode || paymentJson.ifsc || '',
      paymentMode: row.paymentDetails?.paymentMode || paymentJson.paymentMode || paymentJson.mode || ''
    }
  }
}

function toEmployeePayload(row: Employee): Employee {
  const salaryComponents = Object.fromEntries(Object.entries(row.salaryComponents || {}).map(([key, value]) => [key, Number(value) || 0]))
  const personalJson = {
    employmentType: row.personalDetails.employmentType,
    skillCategory: row.personalDetails.skillCategory,
    dob: row.personalDetails.dateOfBirth,
    dateOfBirth: row.personalDetails.dateOfBirth,
    mobile: row.personalDetails.mobile,
    pan: row.personalDetails.panNumber,
    panNumber: row.personalDetails.panNumber,
    aadhaar: row.personalDetails.aadhaarNumber,
    aadhaarNumber: row.personalDetails.aadhaarNumber,
    uan: row.personalDetails.uanNumber,
    uanNumber: row.personalDetails.uanNumber,
    esic: row.personalDetails.esicNumber,
    esicNumber: row.personalDetails.esicNumber,
    address: row.personalDetails.address,
    correspondenceAddress: row.personalDetails.correspondenceAddress,
    permanentAddress: row.personalDetails.permanentAddress,
    source: row.personalDetails.source,
    sourceLocation: row.personalDetails.sourceLocation,
    city: row.personalDetails.city,
    district: row.personalDetails.district,
    state: row.personalDetails.state,
    rawDesignation: row.personalDetails.rawDesignation,
    originalEmployeeCode: row.personalDetails.originalEmployeeCode,
    duplicateResolution: row.personalDetails.duplicateResolution,
    excelRow: row.personalDetails.excelRow,
    esicEmployee: row.personalDetails.esicEmployee,
    ptLwfWorkmenComp: row.personalDetails.ptLwfWorkmenComp,
    tds: row.personalDetails.tds,
    recovery: row.personalDetails.recovery
  }
  const paymentJson = {
    bank: row.paymentDetails.bankName,
    bankName: row.paymentDetails.bankName,
    account: row.paymentDetails.bankAccountNo,
    bankAccountNo: row.paymentDetails.bankAccountNo,
    ifsc: row.paymentDetails.ifscCode,
    ifscCode: row.paymentDetails.ifscCode,
    mode: row.paymentDetails.paymentMode,
    paymentMode: row.paymentDetails.paymentMode
  }
  return { ...row, reportingManagerUserId: row.reportingManagerUserId ? Number(row.reportingManagerUserId) : null, salaryComponents, salaryJson: JSON.stringify(salaryComponents), personalJson: JSON.stringify(personalJson), paymentJson: JSON.stringify(paymentJson) }
}

function salaryRecord(row: Employee) {
  return Object.keys(row.salaryComponents || {}).length ? Object.fromEntries(Object.entries(row.salaryComponents).map(([key, value]) => [key, String(value)])) : safeJsonRecord(row.salaryJson)
}

function numberRecord(json: string) {
  return Object.fromEntries(Object.entries(safeJsonRecord(json)).map(([key, value]) => [key, Number(value) || 0]))
}

function refId(value: string | number | null | undefined) {
  return String(value ?? '').split(':')[0]
}

function templatesForClient(templates: Structure[], clientId: number | string) {
  return employeeSalaryTemplates(templates, clientId)
}
