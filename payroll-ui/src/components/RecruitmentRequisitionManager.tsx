import { clientChoice, clientSelectProps } from './ClientOption'
import ClientTableIdentity from './ClientTableIdentity'
import { useRecruitmentRefresh } from '../hooks/useRecruitmentRefresh'
import DataTable, { type Column } from './DataTable'
import RecruitmentRecordList from './RecruitmentRecordList'
import { useRecruitmentPreference, useRecruitmentView } from '../hooks/useRecruitmentPreferences'
import type { ReactNode } from 'react'
import RecruitmentWorkOrderFields from './RecruitmentWorkOrderFields'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeftOutlined, ArrowRightOutlined, BranchesOutlined, CheckCircleOutlined, DeleteOutlined, DownloadOutlined, EditOutlined, EyeOutlined, FilePdfOutlined, FileTextOutlined, MinusOutlined, PlusOutlined, ReloadOutlined, RobotOutlined, SaveOutlined, SearchOutlined, SendOutlined, SettingOutlined, SlidersOutlined, UploadOutlined,
} from '@ant-design/icons'
import {
  Alert, AutoComplete, Button, Collapse, Form, Input, InputNumber, Modal, Popconfirm, Progress, Select, Space, Spin, Switch,
  Tag, Tooltip, message,
} from 'antd'
import type { ColumnsType, ColumnType } from 'antd/es/table'
import { useAuthSession } from './AuthGate'
import { getClients, getEmployees } from '../services/payrollService'
import { getJson, getJsonResult } from '../services/apiClient'
import { requisitionTextError, requisitionTextErrors, type RequisitionTextLimit } from '../services/requisitionTextLimits'
import {
  deleteRecruitmentRequisition, getRecruitmentMasterOptions, getRecruitmentRequisitions, getRecruitmentRequisitionsResult, saveRecruitmentRequisition,
  parseRecruitmentRequestDocument, submitRecruitmentRequisition, getRecruitmentRequesters,
} from '../services/recruitmentService'
import { getEffectiveAttachmentConfigurationsResult, uploadEntityAttachment } from '../services/attachmentService'
import { getDropdowns, getWorkLocations } from '../services/settingsService'
import { getRecruitmentWorkOrder, getRecruitmentWorkOrders } from '../services/recruitmentCaseService'
import { getRecruitmentPipelineVersions, getRecruitmentPipelines } from '../services/recruitmentOrchestrationService'
import type {
  Client, Drop, Employee, RecruitmentOpenPosition, RecruitmentRequisition, RecruitmentRequestDocumentParseResult, SaveRecruitmentRequisition, WorkLocation,
} from '../types/payroll'
import { recruitmentStageColor } from '../utils/recruitmentStage'
import { recruitmentRequesterOptions, recruitmentRequesterSelection, type RecruitmentRequesterSnapshot } from '../utils/recruitmentRequesters'
import { buildRecruitmentRequisitionOptions } from '../utils/recruitmentRequisitionOptions'
import { applyRecruitmentRequestDefaults, recruitmentRequestDefaults, type RecruitmentRequestDefaults } from '../utils/recruitmentRequestDefaults'
import RecruitmentEditorDrawer from './RecruitmentEditorDrawer'
import RecruitmentQEditorDrawer from './recruitment-q/RecruitmentQEditorDrawer'
import RecruitmentQEditField, { RecruitmentQEditIssues, type RecruitmentQEditIssue } from './recruitment-q/RecruitmentQEditField'
import RecruitmentQSourceFiles from './recruitment-q/RecruitmentQSourceFiles'
import RecruitmentMasterSelect from './RecruitmentMasterSelect'
import RecruitmentJdTemplateDownload from './RecruitmentJdTemplateDownload'
import RecruitmentSourceAttachmentSetup, { findRecruitmentSourceAttachment } from './RecruitmentSourceAttachmentSetup'
import RecruitmentSeedPackModal from './RecruitmentSeedPackModal'
import RecruitmentJobDescriptionManager, { normalizeDescription, validateDescription, type RecruitmentJobDescriptionManagerHandle } from './RecruitmentJobDescriptionManager'
import RecruitmentJobDescriptionAgent from './RecruitmentJobDescriptionAgent'
import type { JobDescriptionConfigurationDraft } from './agentic/workflows/recruitmentPlanningWorkflow'
import { saveRecruitmentJobDescription } from '../services/recruitmentOrchestrationService'
import type { RecruitmentJobDescriptionVersion } from '../types/recruitmentOrchestration'
import EntityAttachmentPanel from './EntityAttachmentPanel'
import { downloadHiringSeedTemplate } from '../services/recruitmentSeedPackService'
import { PageHeaderPortal } from './layout/AppPageHeader'
import { canCreateHiringRequests, canEditHiringRequest, canMaintainApprovedRequisitions, hiringRequestDeleteBlock } from '../utils/requisitionAccess'
import { useRecruitmentAgenticTask } from './agentic/RecruitmentAgenticContext'
import { requisitionOperationError, type RequisitionOperationError, type RequisitionOperationStage, type RequisitionRequestFailure } from '../utils/requisitionOperationError'
import './RecruitmentRequisitionManager.css'
import './recruitment-q/RecruitmentQHiringEdit.css'

type Props = {
  initialClientId?: number
  clientScopeManaged?: boolean
  initialOpen?: boolean
  initialRequisitionId?: number
  initialJdHistory?: boolean
  initialWorkOrderId?: number
  initialWorkOrderLineId?: number
  statusScope?: string[]
  showStatusFilter?: boolean
  embedded?: boolean
  pipelinePositions?: RecruitmentOpenPosition[]
  onOpenPipeline?: (position: RecruitmentOpenPosition) => void
  onOpenRequestPipeline?: (request: RecruitmentRequisition) => void
  onChanged?: (row: RecruitmentRequisition) => void
  onPrepareJobDescription?: (row: RecruitmentRequisition) => void
  focusedRequest?: RecruitmentRequisition
  onFocusedClose?: () => void
  onFocusedPendingChange?: (state: { dirty: boolean; busy: boolean }) => void
}

type MasterOptions = {
  hiringTypes: string[]
  positionCategories: string[]
  experienceRanges: string[]
  priorities: string[]
}

type BrowserDraftSnapshot = {
  version: 1
  savedAt: string
  values: SaveRecruitmentRequisition
  sourceParse: RecruitmentRequestDocumentParseResult | null
  sourceFilePending: boolean
  jdDraft?: RecruitmentJobDescriptionVersion | null
  defaults?: { clientId: number; values: RecruitmentRequestDefaults } | null
}

type AutoSaveState = 'idle' | 'local'
type FocusedHiringPane = 'settings' | 'role' | 'screening' | 'source'
type FocusedHiringField = keyof SaveRecruitmentRequisition | 'salary'
const focusedPaneTitles: Record<FocusedHiringPane, string> = { settings: 'Request options', role: 'Job description', screening: 'Screening', source: 'Source files' }
const focusedLookupOptions = { loader: false, toast: false } as const

const focusedHiringLabels: Partial<Record<FocusedHiringField, string>> = {
  positionTitle: 'Position title', clientId: 'Client', requesterUserId: 'Requested by',
  department: 'Team / department', numberOfOpenings: 'Openings', jobLocation: 'Posting location',
  salary: 'Salary budget', salaryMin: 'Minimum salary', salaryMax: 'Maximum salary', currency: 'Currency',
  requestDate: 'Request date', targetJoiningDate: 'Target joining', budgetAmount: 'Hiring budget',
  budgetApproverUserId: 'Budget approver', replacementEmployeeId: 'Employee being replaced',
  workOrderReview: 'Work Order', hiringType: 'Hiring type', employmentType: 'Employment type',
  positionCategory: 'Position category', experienceRange: 'Experience', externalPositionCode: 'Client position code',
  branchId: 'Work location',
}
const mainHiringFields = new Set<FocusedHiringField>(['positionTitle', 'department', 'jobLocation', 'numberOfOpenings', 'salary', 'targetJoiningDate'])
const requestOptionFields = new Set<FocusedHiringField>(['clientId', 'requesterUserId', 'requestDate', 'hiringType', 'employmentType', 'positionCategory', 'hiringPriority', 'isReplacement', 'budgetAvailable', 'budgetAmount', 'budgetApproverUserId', 'replacementEmployeeId'])

const editableStatuses = new Set(['Draft', 'Sent Back'])
const emptyMasters: MasterOptions = {
  hiringTypes: [], positionCategories: [], experienceRanges: [], priorities: [],
}

function HiringFieldGroup({ focused, title, children }: { focused: boolean; title: string; children: ReactNode }) {
  return focused ? <section className="recruitment-q-editor-section">
    <h3>{title}</h3>
    <div className="recruitment-q-editor-grid">{children}</div>
  </section> : <>{children}</>
}

export default function RecruitmentRequisitionManager({ initialClientId = 0, clientScopeManaged = false, initialOpen = false, initialRequisitionId = 0, initialJdHistory = false, initialWorkOrderId = 0, initialWorkOrderLineId = 0, statusScope = [], showStatusFilter = true, embedded = false, pipelinePositions = [], onOpenPipeline, onOpenRequestPipeline, onChanged, onPrepareJobDescription, focusedRequest, onFocusedClose, onFocusedPendingChange }: Props) {
  const session = useAuthSession()
  const focusedEditor = Boolean(focusedRequest)
  const [focusedDirty, setFocusedDirty] = useState(false)
  const canReviewWorkOrder = Boolean(session?.user.permissions.some(permission => ['recruitment.manage', 'settings.manage'].includes(permission)))
  const canDelete = canMaintainApprovedRequisitions(session?.user)
  const canManageMasters = Boolean(session?.user.permissions.includes('settings.manage'))
  const [form] = Form.useForm<SaveRecruitmentRequisition>()
  const [clients, setClients] = useState<Client[]>([])
  const [dropdowns, setDropdowns] = useState<Drop[]>([])
  const [locations, setLocations] = useState<WorkLocation[]>([])
  const [employees, setEmployees] = useState<Employee[]>([])
  const [requesterSnapshot, setRequesterSnapshot] = useState<RecruitmentRequesterSnapshot>({ clientId: 0, rows: [], status: 'idle', error: '' })
  const [requesterRetry, setRequesterRetry] = useState(0)
  const [masters, setMasters] = useState<MasterOptions>(emptyMasters)
  const [textLimits, setTextLimits] = useState<RequisitionTextLimit[]>([])
  const [textErrors, setTextErrors] = useState<string[]>([])
  const [advancedOpen, setAdvancedOpen] = useState<string[]>([])
  const [jdOpen, setJdOpen] = useState<string[]>([])
  const [focusedPane, setFocusedPane] = useState<FocusedHiringPane | null>(null)
  const [focusedField, setFocusedField] = useState<FocusedHiringField | null>(null)
  const [focusedIssues, setFocusedIssues] = useState<RecruitmentQEditIssue[]>([])
  const [focusedFailure, setFocusedFailure] = useState<{ stage: RequisitionOperationStage; unconfirmed: boolean } | null>(null)
  const [focusedJdBusy, setFocusedJdBusy] = useState(false)
  const [focusedJdOpened, setFocusedJdOpened] = useState(false)
  const focusedPaneTop = useRef<HTMLDivElement>(null)
  const [focusedOptionsRequested, setFocusedOptionsRequested] = useState(false)
  const [focusedLimitsRetry, setFocusedLimitsRetry] = useState(0)
  const [focusedLimitsError, setFocusedLimitsError] = useState('')
  useEffect(() => {
    if (focusedPane === 'role' || focusedPane === 'screening') setFocusedJdOpened(true)
    if (focusedPane === 'settings' || focusedPane === 'source' || focusedField === 'department' || focusedField === 'jobLocation' || focusedField === 'salary') setFocusedOptionsRequested(true)
  }, [focusedPane, focusedField])
  useEffect(() => { focusedPaneTop.current?.closest('.ant-drawer-body')?.scrollTo({ top: 0 }) }, [focusedPane])
  const [rows, setRows] = useState<RecruitmentRequisition[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [saveFailure, setSaveFailure] = useState<RequisitionOperationError | null>(null)
  const saveFeedbackRef = useRef<HTMLDivElement | null>(null)
  const saveInFlight = useRef(false)
  const [submitting, setSubmitting] = useState(false)
  const [submitDraft, setSubmitDraft] = useState<RecruitmentRequisition | null>(null)
  const [submissionNotice, setSubmissionNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null)
  const [dialogOpen, setDialogOpen] = useState(initialOpen)
  const [readOnly, setReadOnly] = useState(false)
  const [activeRequest, setActiveRequest] = useState<RecruitmentRequisition | null>(null)
  const [jdHistoryRequest, setJdHistoryRequest] = useState<RecruitmentRequisition | null>(null)
  const [jdAgentDraft, setJdAgentDraft] = useState<JobDescriptionConfigurationDraft | null>(null)
  const [agenticApprovalRequest, setAgenticApprovalRequest] = useState<RecruitmentRequisition | null>(null)
  const [sourcePrefillLoading, setSourcePrefillLoading] = useState(initialOpen && !focusedEditor)
  const [sourcePrefillWarning, setSourcePrefillWarning] = useState('')
  const recordView = useRecruitmentView()
  const [query, setQuery] = useRecruitmentPreference('requests:search', '')
  const [clientFilter, setClientFilter] = useState(initialClientId)
  const [statusFilter, setStatusFilter] = useRecruitmentPreference('requests:status', '')
  const [seedPackOpen, setSeedPackOpen] = useState(false)
  const [sourceFile, setSourceFile] = useState<File | null>(null)
  const [sourceParse, setSourceParse] = useState<RecruitmentRequestDocumentParseResult | null>(null)
  const [sourceParsing, setSourceParsing] = useState(false)
  const [sourceUploadProgress, setSourceUploadProgress] = useState(0)
  const [attachmentRefresh, setAttachmentRefresh] = useState(0)
  const [autoSaveState, setAutoSaveState] = useState<AutoSaveState>('idle')
  const [autoSavedAt, setAutoSavedAt] = useState<Date | null>(null)
  const [reviewLoading, setReviewLoading] = useState(false)
  const editorBusy = saving || sourceParsing || reviewLoading || focusedJdBusy
  const updateFocusedJdNavigation = useCallback(({ dirty, busy }: { dirty: boolean; busy: boolean }) => {
    if (dirty) setFocusedDirty(true)
    setFocusedJdBusy(busy)
  }, [])
  useEffect(() => { if (focusedEditor) onFocusedPendingChange?.({ dirty: focusedDirty, busy: editorBusy }) }, [focusedEditor, focusedDirty, editorBusy, onFocusedPendingChange])
  useEffect(() => () => { if (focusedEditor) onFocusedPendingChange?.({ dirty: false, busy: false }) }, [focusedEditor, onFocusedPendingChange])
  const [reviewDraft, setReviewDraft] = useState<SaveRecruitmentRequisition | null>(null)
  const [watchedForm, setWatchedForm] = useState({ id: 0, clientId: 0, isReplacement: false, budgetAvailable: false })
  const [budgetApprovers, setBudgetApprovers] = useState<{ id: number; displayName: string; email: string }[]>([])
  useEffect(() => {
    let active = true
    setBudgetApprovers([])
    if (watchedForm.clientId > 0 && watchedForm.budgetAvailable && (!focusedEditor || focusedPane === 'settings'))
      void getJson<{ id: number; displayName: string; email: string }[]>(`/api/recruitment/budget-approvers?clientId=${watchedForm.clientId}`, [], focusedEditor ? focusedLookupOptions : undefined).then(rows => { if (active) setBudgetApprovers(rows) })
    return () => { active = false }
  }, [watchedForm.clientId, watchedForm.budgetAvailable, focusedEditor, focusedPane])
  const [embeddedJdRefreshKey, setEmbeddedJdRefreshKey] = useState(0)
  const [atsSkillWeight, setAtsSkillWeight] = useState(0)
  const [targetSlaDays, setTargetSlaDays] = useState<number | null>(null)
  const openedInitialRequisitionId = useRef(0)
  const targetJoiningManual = useRef(false)
  const targetSlaLoad = useRef(0)
  const embeddedJdRef = useRef<RecruitmentJobDescriptionManagerHandle>(null)
  const agenticApprovalJdRef = useRef<RecruitmentJobDescriptionManagerHandle>(null)
  const activeBrowserDraftKey = useRef('')
  const sourceFileRef = useRef<File | null>(null)
  const sourceParseRef = useRef<RecruitmentRequestDocumentParseResult | null>(null)
  const pendingJdRef = useRef<RecruitmentJobDescriptionVersion | null>(null)
  const generatedDefaults = useRef<{ clientId: number; values: RecruitmentRequestDefaults } | null>(null)
  const selectedClientId = watchedForm.clientId
  const sourceDocumentName = Form.useWatch('sourceDocumentName', form) || ''
  const liveValues = Form.useWatch([], { form, preserve: true })
  const canSeedHiring = canReviewWorkOrder && canCreateHiringRequests(session?.user) && (statusScope.length === 0 || statusScope.some(status => editableStatuses.has(status)))
  const replacementHiring = watchedForm.isReplacement
  const budgetAvailable = watchedForm.budgetAvailable
  useEffect(() => { if (saveError) saveFeedbackRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }) }, [saveError])
  const approvedEdit = activeRequest?.status === 'Approved' && watchedForm.id > 0 && canEditHiringRequest(session?.user, activeRequest) && !readOnly
  const clientOptions = useMemo(() => clients.map(clientChoice), [clients])

  function newBrowserDraftKey() {
    return `frevo:hiring-request:draft:${session?.user.id || 'anonymous'}:${initialClientId || clientFilter || 0}:${initialWorkOrderId || 0}:${initialWorkOrderLineId || 0}:${new URLSearchParams(window.location.search).get('draft') || 'default'}`
  }

  function updateSourceParse(value: RecruitmentRequestDocumentParseResult | null) {
    sourceParseRef.current = value
    setSourceParse(value)
  }

  function persistBrowserDraft(values = form.getFieldsValue(true) as SaveRecruitmentRequisition) {
    if (!activeBrowserDraftKey.current || readOnly || approvedEdit) return
    try {
      const snapshot: BrowserDraftSnapshot = {
        version: 1,
        savedAt: new Date().toISOString(),
        values,
        sourceParse: sourceParseRef.current,
        sourceFilePending: Boolean(sourceFileRef.current),
        jdDraft: pendingJdRef.current,
        defaults: generatedDefaults.current,
      }
      window.localStorage.setItem(activeBrowserDraftKey.current, JSON.stringify(snapshot))
      setAutoSavedAt(new Date(snapshot.savedAt))
      setAutoSaveState('local')
      return true
    } catch { /* Browser storage can be unavailable in restricted sessions. */ }
  }

  function restoreBrowserDraft(base: SaveRecruitmentRequisition, key: string) {
    activeBrowserDraftKey.current = key
    try {
      const raw = window.localStorage.getItem(key)
      if (!raw) return base
      const snapshot = JSON.parse(raw) as BrowserDraftSnapshot
      if (snapshot.version !== 1 || !snapshot.values) return base
      pendingJdRef.current = snapshot.jdDraft || null
      generatedDefaults.current = snapshot.defaults || null
      updateSourceParse(snapshot.sourceParse || null)
      setAutoSavedAt(snapshot.savedAt ? new Date(snapshot.savedAt) : null)
      setAutoSaveState('local')
      if (snapshot.sourceFilePending && !sourceFileRef.current) setSourcePrefillWarning('Your field values were restored. Re-select the source document if it had not finished attaching before refresh.')
      if (snapshot.values.sourceParsedJson) { setAdvancedOpen(['advanced']); setJdOpen(['job-description']) }
      return { ...base, ...snapshot.values }
    } catch {
      window.localStorage.removeItem(key)
      return base
    }
  }

  function clearBrowserDraft(requestId = 0) {
    if (activeBrowserDraftKey.current) window.localStorage.removeItem(activeBrowserDraftKey.current)
    if (requestId) window.localStorage.removeItem(`frevo:hiring-request:request:${session?.user.id || 'anonymous'}:${requestId}`)
    activeBrowserDraftKey.current = ''
    setAutoSaveState('idle')
    setAutoSavedAt(null)
  }

  function textRules(field: string) {
    return [{ validator: async (_: unknown, value: unknown) => {
      const rule = textLimits.find(row => row.field === field)
      const error = rule ? requisitionTextError(value, rule) : ''
      if (error) throw new Error(error)
    } }]
  }

  function configuredMasterRules(field: string, options: string[], label: string) {
    return [...textRules(field), { validator: async (_: unknown, value: unknown) => {
      const selected = typeof value === 'string' ? value.trim().toLowerCase() : ''
      if (focusedEditor && activeRequest && selected === String(activeRequest[field as keyof RecruitmentRequisition] || '').trim().toLowerCase()) return
      if (selected && !options.some(option => option.trim().toLowerCase() === selected))
        throw new Error(`Choose an active ${label}${canManageMasters ? ', add this value here,' : ''} or clear the optional field.`)
    } }]
  }

  function checkTextLengths(values: SaveRecruitmentRequisition, reveal = false) {
    // No second hardcoded limit table: the API's schema contract drives the form.
    if (!textLimits.length) {
      if (focusedEditor && !reveal) return true
      setTextErrors(['Field limits could not be loaded. Refresh before saving; your draft is retained in this browser.'])
      return false
    }
    const errors = requisitionTextErrors(values, textLimits)
    setTextErrors(errors.flatMap(row => row.errors))
    if (errors.length) {
      form.setFields(errors)
      if (reveal) setAdvancedOpen(['advanced'])
      if (focusedEditor && reveal) showFocusedIssues(errors)
    }
    return errors.length === 0
  }

  function scheduleAutoSave(values?: SaveRecruitmentRequisition, _delay = 1200) {
    const current = values || form.getFieldsValue(true) as SaveRecruitmentRequisition
    persistBrowserDraft(current)
  }

  const applyDraft = (draft: SaveRecruitmentRequisition, selectedClient?: Client) => {
    const client = selectedClient || clients.find(row => row.id === draft.clientId)
    if (!draft.id && client && generatedDefaults.current?.clientId !== client.id) {
      const values = recruitmentRequestDefaults(client)
      draft = applyRecruitmentRequestDefaults(draft, values, generatedDefaults.current?.values)
      generatedDefaults.current = { clientId: client.id, values }
    }
    const normalized = {
      workOrderReview: undefined,
      ...draft,
      id: Number(draft.id || 0),
      clientId: Number(draft.clientId || 0),
      requesterUserId: Number(draft.requesterUserId || 0) || null,
      requestedByEmployeeId: draft.id ? Number(draft.requestedByEmployeeId || 0) || null : null,
    }
    form.setFieldsValue(normalized)
    setTextErrors(requisitionTextErrors(normalized, textLimits).flatMap(row => row.errors))
    setWatchedForm({ id: normalized.id, clientId: normalized.clientId, isReplacement: Boolean(normalized.isReplacement), budgetAvailable: Boolean(normalized.budgetAvailable) })
  }

  useEffect(() => {
    let active = true
    if (focusedRequest) {
      openRequest(focusedRequest)
      setLoading(false)
      return
    }
    if (initialOpen) {
      applyDraft(blankRequest(initialClientId))
      setDialogOpen(true)
    }
    if (!focusedEditor) void getRecruitmentRequisitions({}).then(requestRows => {
      if (!active) return
      setRows(requestRows)
      setLoading(false)
    })
    const clientsRequest = getClients(true).then(rows => {
      if (active) setClients(rows)
      return rows
    })
    void Promise.all([clientsRequest, fetchWorkspace()]).then(async ([clientRows, data]) => {
      if (!active) return
      setDropdowns(data.dropRows)
      setLocations(data.locationRows)
      setEmployees(data.employeeRows)
      setTextLimits(data.fieldLimits)
      setMasters({
        hiringTypes: data.hiringTypes, positionCategories: data.positionCategories,
        experienceRanges: data.experienceRanges, priorities: data.priorities,
      })
      if (initialOpen) {
        const nextClientId = initialClientId || clientRows[0]?.id || 0
        let draft = blankRequest(nextClientId)
        if (initialWorkOrderId) {
          const workOrder = await getRecruitmentWorkOrder(initialWorkOrderId)
          if (!active) return
          const line = initialWorkOrderLineId ? workOrder?.lines?.find(row => row.id === initialWorkOrderLineId) : undefined
          if (workOrder && (!initialWorkOrderLineId || line)) {
            draft.clientId = workOrder.clientId
            draft.workOrderId = workOrder.id
            draft.workOrderLineNumber = line?.lineNumber ?? null
            if (line) {
              draft.positionTitle = line.positionName
              draft.numberOfOpenings = line.numberOfPositions
              draft.jobLocation = line.location
              draft.businessUnit = line.division
            }
            draft.sourceType = 'Client Work Order'
            draft.sourceReference = workOrder.workOrderNumber
            draft.sourceAuthority = workOrder.receivedFrom
            draft.sourceNotes = workOrder.remarks
          } else {
            setSourcePrefillWarning(workOrder
              ? 'The selected work-order role is no longer available. A new blank hiring request is open; return to Work Orders and choose an active request.'
              : 'The linked work order could not be loaded. A new blank hiring request is open; return to Work Orders and retry from the active order.')
          }
        }
        draft.requesterUserId = recruitmentRequesterSelection(requesterSnapshot, Number(draft.clientId || 0), null, session?.user.id)
        draft = restoreBrowserDraft(draft, newBrowserDraftKey())
        targetJoiningManual.current = Boolean(draft.targetJoiningDate)
        applyDraft(draft, clientRows.find(row => row.id === draft.clientId))
        setEmbeddedJdRefreshKey(value => value + 1)
        void applyPipelineTarget(Number(draft.clientId || 0), draft.requestDate, true)
        setDialogOpen(true)
      }
      setSourcePrefillLoading(false)
      setLoading(false)
    }).catch(() => {
      if (!active) return
      setSourcePrefillLoading(false)
      setSourcePrefillWarning('Hiring-request setup data could not be loaded. The page is still available, but refresh before saving this request.')
      setLoading(false)
    })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!focusedEditor) return
    let active = true
    setFocusedLimitsError('')
    void getJsonResult<RequisitionTextLimit[]>('/api/recruitment/requisitions/field-limits', [], focusedLookupOptions).then(result => {
      if (!active) return
      if (result.ok && result.data.length) {
        setTextLimits(result.data)
        setTextErrors(requisitionTextErrors(form.getFieldsValue(true), result.data).flatMap(row => row.errors))
      } else setFocusedLimitsError('Could not load the field limits. Your edits are still here.')
    })
    return () => { active = false }
  }, [focusedEditor, focusedLimitsRetry, form])

  useEffect(() => {
    if (!focusedEditor || !focusedOptionsRequested || selectedClientId <= 0) return
    let active = true
    const master = (type: string) => getJson<string[]>('/api/recruitment/masters/' + encodeURIComponent(type), [], focusedLookupOptions)
    void Promise.all([
      getJson<Drop[]>('/api/dropdowns', [], focusedLookupOptions), getWorkLocations(focusedLookupOptions),
      master('Hiring Type'), master('Position Category'), master('Experience Range'), master('Assignment Priority'),
    ]).then(([dropRows, locationRows, hiringTypes, positionCategories, experienceRanges, priorities]) => {
      if (!active) return
      setDropdowns(dropRows)
      setLocations(locationRows)
      setMasters({ hiringTypes, positionCategories, experienceRanges, priorities })
    })
    return () => { active = false }
  }, [focusedEditor, focusedOptionsRequested, selectedClientId])

  const needsReplacementLookup = focusedEditor && focusedPane === 'settings' && replacementHiring
  useEffect(() => {
    if (!needsReplacementLookup || employees.length) return
    let active = true
    void getEmployees(focusedLookupOptions).then(rows => { if (active) setEmployees(rows) })
    return () => { active = false }
  }, [employees.length, needsReplacementLookup])

  useEffect(() => {
    if (!initialRequisitionId || openedInitialRequisitionId.current === initialRequisitionId || dialogOpen || loading) return
    const requested = rows.find(row => row.id === initialRequisitionId)
    if (requested) {
      openedInitialRequisitionId.current = initialRequisitionId
      if (initialJdHistory) setJdHistoryRequest(requested)
      else openRequest(requested)
    }
  }, [dialogOpen, initialRequisitionId, initialJdHistory, loading, rows])

  async function refreshRows(showError = true) {
    setLoading(true)
    try {
      const result = await getRecruitmentRequisitionsResult({})
      if (result.ok) setRows(result.data)
      else if (showError) message.warning('The request list could not refresh. Existing records remain visible; check the connection and retry Refresh.')
      return result
    } finally { setLoading(false) }
  }

  useRecruitmentRefresh(initialClientId, async () => { await refreshRows(false) }, !focusedEditor && !dialogOpen && !saving && !submitting && !sourceParsing && !sourcePrefillLoading)
  const filteredRows = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return rows.filter(row => {
      if (clientFilter && row.clientId !== clientFilter) return false
      if (statusScope.length && !statusScope.includes(row.status)) return false
      if (recordView !== 'Cards' && statusFilter && row.status !== statusFilter) return false
      if (recordView === 'Cards' || !needle) return true
      return [row.rfrNumber, row.positionTitle, row.department, row.clientName, row.requestedByName]
        .some(value => String(value || '').toLowerCase().includes(needle))
    })
  }, [recordView, rows, clientFilter, statusFilter, query, statusScope])

  const statuses = useMemo(() => unique(rows.map(row => row.status)), [rows])
  const requestOptions = useMemo(() => buildRecruitmentRequisitionOptions(selectedClientId, dropdowns, employees, locations, masters), [selectedClientId, dropdowns, employees, locations, masters])
  const departmentOptions = asOptions(requestOptions.department), businessUnitOptions = asOptions(requestOptions.businessUnit), costCenterOptions = asOptions(requestOptions.costCenter)
  const employmentOptions = asOptions(requestOptions.employmentType), hiringOptions = asOptions(requestOptions.hiringType), categoryOptions = asOptions(requestOptions.positionCategory)
  const experienceOptions = asOptions(requestOptions.experienceRange), priorityOptions = asOptions(requestOptions.hiringPriority)
  const workModeOptions = requestOptions.workMode, currencyOptions = requestOptions.currency, sourceTypeOptions = requestOptions.sourceType, clientApprovalOptions = requestOptions.externalApprovalStatus
  const locationOptions = asOptions(requestOptions.jobLocation)
  const replacementOptions = useMemo(() => employees
    .filter(row => row.isActive && (!selectedClientId || row.clientId === selectedClientId))
    .map(row => ({ value: row.id, label: `${row.employeeCode} · ${row.firstName} ${row.lastName}` })), [employees, selectedClientId])
  const positionByRequisition = useMemo(() => new Map(pipelinePositions.map(position => [position.requisitionId, position])), [pipelinePositions])

  const requesterOptions = useMemo(() => {
    return recruitmentRequesterOptions(requesterSnapshot, selectedClientId, activeRequest?.id === watchedForm.id ? activeRequest : null)
  }, [requesterSnapshot, selectedClientId, activeRequest, watchedForm.id])
  const requesterUnresolved = !watchedForm.id && selectedClientId > 0
    && (requesterSnapshot.clientId !== selectedClientId || requesterSnapshot.status !== 'ready')
  useEffect(() => {
    if (focusedEditor || !dialogOpen || selectedClientId <= 0) return
    let active = true
    const controller = new AbortController()
    setRequesterSnapshot({ clientId: selectedClientId, rows: [], status: 'loading', error: '' })
    void getRecruitmentRequesters(selectedClientId, controller.signal).then(response => {
      if (!active || controller.signal.aborted) return
      const snapshot: RecruitmentRequesterSnapshot = { clientId: selectedClientId, rows: response.ok ? response.data : [], status: response.ok ? 'ready' : 'error', error: response.ok ? '' : response.error || 'Requesters could not be loaded. Retry before saving.' }
      setRequesterSnapshot(snapshot)
    })
    return () => { active = false; controller.abort() }
  }, [dialogOpen, selectedClientId, requesterRetry, form, session?.user.id]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!dialogOpen || watchedForm.id || requesterSnapshot.status !== 'ready' || requesterSnapshot.clientId !== selectedClientId) return
    const current = form.getFieldsValue(true) as SaveRecruitmentRequisition
    if (current.id || Number(current.clientId) !== selectedClientId) return
    const requesterUserId = recruitmentRequesterSelection(requesterSnapshot, selectedClientId, current.requesterUserId, session?.user.id)
    if ((current.requesterUserId || null) !== requesterUserId) {
      form.setFieldValue('requesterUserId', requesterUserId)
      persistBrowserDraft({ ...current, requesterUserId })
    }
  }, [dialogOpen, requesterSnapshot, selectedClientId, watchedForm, form, session?.user.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const columns: ColumnsType<RecruitmentRequisition> = [
    {
      title: 'Hiring request', key: 'request', fixed: 'left', width: 205,
      render: (_, row) => <div className="rfr-primary-cell"><b>{row.positionTitle || 'Untitled role'}</b><span>{row.rfrNumber || 'Draft request'}</span></div>,
    },
    {
      title: 'Client & team', key: 'client', width: 185,
      render: (_, row) => <div className="rfr-stacked-cell">
        <ClientTableIdentity name={row.clientName || '—'} clientId={row.clientId} />
        <span>{row.department || 'No department'}</span>
      </div>,
    },
    {
      title: 'Hiring plan', key: 'plan', width: 140,
      render: (_, row) => <div className="rfr-stacked-cell"><b>{row.numberOfOpenings} opening{row.numberOfOpenings === 1 ? '' : 's'}</b><span>{[row.hiringType, row.employmentType].filter(Boolean).join(' · ') || 'Not classified'}</span></div>,
    },
    {
      title: 'Current stage', key: 'pipelineStage', width: 260,
      render: (_, row) => {
        const position = positionByRequisition.get(row.id)
        const stageName = position?.pipelineStageName || row.pipelineStageName || (position ? 'Pipeline not started' : requestStageLabel(row.status))
        const stageType = position?.pipelineStageType || row.pipelineStageType || ''
        const canOpen = Boolean((position && onOpenPipeline) || (row.pipelineStageName && onOpenRequestPipeline))
        const openPipeline = () => {
          if (position && onOpenPipeline) onOpenPipeline(position)
          else if (row.pipelineStageName && onOpenRequestPipeline) onOpenRequestPipeline(row)
        }
        return <Tag
          data-testid={`hiring-request-stage-${row.id}`}
          color={position || row.pipelineStageName ? recruitmentStageColor(stageType, stageName) : statusColor(row.status)}
          icon={<BranchesOutlined />}
          role={canOpen ? 'link' : undefined}
          tabIndex={canOpen ? 0 : undefined}
          title={canOpen ? `Open ${stageName} in pipeline` : stageName}
          style={{ cursor: canOpen ? 'pointer' : 'default', marginInlineEnd: 0 }}
          onClick={openPipeline}
          onKeyDown={event => { if (canOpen && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); openPipeline() } }}
        >{stageName}</Tag>
      },
    },
    {
      title: 'Target', key: 'target', width: 145,
      render: (_, row) => <div className="rfr-stacked-cell"><b>{row.targetJoiningDate ? displayDate(row.targetJoiningDate) : 'Not planned'}</b><span>{row.jobLocation || row.workMode || 'Location pending'}</span></div>,
    },
    {
      title: 'Budget', dataIndex: 'budgetAmount', width: 90, align: 'right',
      render: (value: number, row) => row.budgetAvailable ? <b>{money(value, row.currency)}</b> : <span className="rfr-muted">Not tagged</span>,
    },
    {
      title: 'Status', dataIndex: 'status', width: 145,
      render: (value: string, row) => <div className="rfr-stacked-cell"><Tag color={statusColor(value)}>{value || 'Draft'}</Tag>{value === 'Pending Approval' && <span className="rfr-approval-owner">{row.pendingApproverName ? `With ${row.pendingApproverName}` : 'Approver assignment pending'}{row.approvalStageName ? ` · ${row.approvalStageName}` : ''}</span>}</div>,
    },
    {
      title: 'Updated', dataIndex: 'updatedAt', width: 95,
      render: (value: string) => <span className="rfr-muted">{displayDate(value)}</span>,
    },
    {
      title: 'Actions', key: 'actions', fixed: 'right', width: 180,
      render: (_, row) => <Space className="rfr-row-actions" size={4} wrap={false}>
        {canEditHiringRequest(session?.user, row)
          ? <Tooltip title={row.status === 'Approved' ? 'Edit approved request' : 'Edit draft'}><Button aria-label={row.status === 'Approved' ? 'Edit approved request' : 'Edit draft'} size="small" icon={<EditOutlined />} onClick={() => openRequest(row)} /></Tooltip>
          : <Tooltip title="View request"><Button aria-label="View request" size="small" icon={<EyeOutlined />} onClick={() => openRequest(row, true)} /></Tooltip>}
        {canEditHiringRequest(session?.user, row) && editableStatuses.has(row.status) && <Tooltip title="Submit hiring request"><Button aria-label="Submit" size="small" icon={<SendOutlined />} loading={submitting && submitDraft?.id === row.id} onClick={() => { setSubmissionNotice(null); setSubmitDraft(row) }} data-mail-event="RFR.SUBMIT" data-mail-resource-type="RecruitmentRequisition" data-mail-resource-id={row.id} data-mail-client-id={row.clientId} data-mail-action-label="Submit hiring request" /></Tooltip>}
        {(editableStatuses.has(row.status) || row.status === 'Approved') && onPrepareJobDescription && <Tooltip title={jobDescriptionActionLabel(row.jobDescriptionStatus)}><Button aria-label={jobDescriptionActionLabel(row.jobDescriptionStatus)} data-testid={`prepare-jd-${row.id}`} size="small" icon={<FilePdfOutlined />} onClick={() => onPrepareJobDescription(row)} /></Tooltip>}
        {canDelete && <Popconfirm disabled={!!hiringRequestDeleteBlock(row)} placement="left" title="Delete this requisition?" description={<span>Delete its open position and job-description versions first. This cannot be undone.<br /><Button size="small" type="link" onClick={() => setJdHistoryRequest(row)}>Manage linked JD versions</Button></span>} okText="Delete" okButtonProps={{ danger: true }} onConfirm={async () => { const response = await deleteRecruitmentRequisition(row.id); if (response.ok) await refreshRows(); else if (/linked job[- ]description version/i.test(response.error)) setJdHistoryRequest(row) }}><Button disabled={!!hiringRequestDeleteBlock(row)} title={hiringRequestDeleteBlock(row) || "Delete requisition"} danger aria-label="Delete requisition" size="small" icon={<DeleteOutlined />} /></Popconfirm>}
      </Space>,
    },
  ]

  async function applyPipelineTarget(clientId: number, requestDate?: string | null, replaceExisting = false, saveBrowserDraft = true) {
    const sequence = ++targetSlaLoad.current
    if (!clientId || !requestDate) { setTargetSlaDays(null); return }
    const days = await publishedCumulativeSlaDays(clientId)
    if (sequence !== targetSlaLoad.current) return
    setTargetSlaDays(days)
    if (!days || targetJoiningManual.current) return
    const current = form.getFieldsValue(true) as SaveRecruitmentRequisition
    if (current.clientId !== clientId || current.requestDate !== requestDate || (!replaceExisting && current.targetJoiningDate)) return
    const targetJoiningDate = addDays(requestDate, days)
    form.setFieldValue('targetJoiningDate', targetJoiningDate)
    if (saveBrowserDraft) scheduleAutoSave({ ...current, targetJoiningDate })
  }

  async function openNew(discardDraft = false) {
    if (saving || sourceParsing || !canCreateHiringRequests(session?.user)) return
    pendingJdRef.current = null; generatedDefaults.current = null; setJdAgentDraft(null)
    setSaveError('')
    setSaveFailure(null)
    const key = newBrowserDraftKey()
    const keepSourceFile = !discardDraft && activeBrowserDraftKey.current === key
    if (discardDraft) {
      clearBrowserDraft()
      window.localStorage.removeItem(key)
    }
    if (!keepSourceFile) { setSourceFile(null); sourceFileRef.current = null }
    setReadOnly(false)
    setActiveRequest(null)
    setAtsSkillWeight(0)
    setSourcePrefillWarning('')
    updateSourceParse(null)
    setAutoSaveState('idle')
    setAutoSavedAt(null)
    setAdvancedOpen([])
    setJdOpen([])
    const nextClientId = initialClientId || clientFilter || clients[0]?.id || 0
    let draft = blankRequest(nextClientId)
    draft.requesterUserId = recruitmentRequesterSelection(requesterSnapshot, nextClientId, null, session?.user.id)
    draft = restoreBrowserDraft(draft, key)
    const restoredRequest = draft.id ? rows.find(row => row.id === draft.id) : undefined
    if (restoredRequest) {
      setActiveRequest(restoredRequest)
      draft.requesterUserId = restoredRequest.requesterUserId
      draft.requestedByEmployeeId = restoredRequest.requestedByEmployeeId
      setReadOnly(!canEditHiringRequest(session?.user, restoredRequest))
    }
    targetJoiningManual.current = Boolean(draft.targetJoiningDate)
    form.resetFields()
    applyDraft(draft)
    setEmbeddedJdRefreshKey(value => value + 1)
    void applyPipelineTarget(Number(draft.clientId || nextClientId), draft.requestDate, true, false)
    setSourceUploadProgress(0)
    setDialogOpen(true)
  }

  function openRequest(row: RecruitmentRequisition, forceReadOnly = false) {
    pendingJdRef.current = null; generatedDefaults.current = null; setJdAgentDraft(null)
    setSaveError('')
    setSaveFailure(null)
    activeBrowserDraftKey.current = `frevo:hiring-request:request:${session?.user.id || 'anonymous'}:${row.id}`
    setAutoSaveState('idle')
    setAutoSavedAt(row.updatedAt ? new Date(row.updatedAt) : null)
    setAtsSkillWeight(0)
    setReadOnly(forceReadOnly || !canEditHiringRequest(session?.user, row))
    setActiveRequest(row)
    targetJoiningManual.current = true
    setTargetSlaDays(null)
    setSourceFile(null)
    sourceFileRef.current = null
    updateSourceParse(null)
    setSourcePrefillWarning('')
    setAdvancedOpen([])
    setFocusedPane(null)
    setFocusedField(null)
    setFocusedIssues([])
    setFocusedFailure(null)
    setJdOpen(['job-description'])
    const savedValues = fromRow(row)
    const draft = !forceReadOnly && editableStatuses.has(row.status)
      ? restoreBrowserDraft(savedValues, activeBrowserDraftKey.current)
      : savedValues
    if (focusedEditor) {
      setFocusedJdOpened(Boolean(pendingJdRef.current))
      setFocusedDirty(Boolean(pendingJdRef.current) || JSON.stringify(draft) !== JSON.stringify(savedValues))
    }
    applyDraft({ ...draft, requesterUserId: row.requesterUserId, requestedByEmployeeId: row.requestedByEmployeeId })
    setEmbeddedJdRefreshKey(value => value + 1)
    setSourceUploadProgress(0)
    setDialogOpen(true)
  }

  const agenticHiring = useRecruitmentAgenticTask({
    id: 'hiring-request', clientId: initialClientId || clientFilter,
    enabled: !focusedEditor && canCreateHiringRequests(session?.user),
    ready: !loading && !saving && !sourceParsing && !sourcePrefillLoading && textLimits.length > 0,
    run: async context => {
      const scope = initialClientId || clientFilter
      if (context.clientId !== scope) return
      // Initial work-order deep links already use the native source-prefill path.
      if (initialOpen && dialogOpen) return
      const editable = rows.filter(row => row.clientId === scope && canEditHiringRequest(session?.user, row))
      const current = editable.find(row => row.id === context.requisitionId)
      const choice = current?.id ?? (editable.length ? await agenticHiring.choose({
        title: 'Create a hiring request or continue a saved one?',
        description: 'The same document parser, prefill review and approval route will open.',
        choices: [{ value: 'new', label: 'Create a new hiring request' }, ...editable.map(row => ({ value: row.id, label: `${row.rfrNumber} · ${row.positionTitle}`, description: row.status }))],
        initialValue: 'new',
      }) : 'new')
      if (choice == null) return agenticHiring.cancel()
      const selected = editable.find(row => row.id === Number(choice))
      if (selected) openRequest(selected)
      else if (choice === 'new') await openNew()
    },
  })

  const agenticJd = useRecruitmentAgenticTask({
    id: 'jd', clientId: initialClientId || clientFilter,
    enabled: !focusedEditor && canCreateHiringRequests(session?.user),
    ready: !loading && !saving && !sourceParsing && !sourcePrefillLoading && textLimits.length > 0,
    run: async context => {
      const scope = initialClientId || clientFilter
      if (context.clientId !== scope) return
      const editable = rows.filter(row => row.clientId === scope && canEditHiringRequest(session?.user, row))
      if (!editable.length) {
        message.info('Create a hiring request first, or ask its owner for editing access. No JD was changed.')
        return agenticJd.cancel()
      }
      const current = editable.find(row => row.id === context.requisitionId)
      const choice = current?.id ?? await agenticJd.choose({
        title: 'Which hiring request is this JD for?',
        description: 'Upload in Job description & ATS screening, review the parsed sections, then Save draft. Approval remains in the existing workflow.',
        choices: editable.map(row => ({ value: row.id, label: `${row.rfrNumber} · ${row.positionTitle}`, description: row.status })),
      })
      if (choice == null) return agenticJd.cancel()
      const selected = editable.find(row => row.id === Number(choice))
      if (selected) { openRequest(selected); setJdOpen(['job-description']) }
    },
  })
  const agenticHiringReview = useRecruitmentAgenticTask({
    id: 'hiring-review', clientId: initialClientId || clientFilter,
    enabled: !focusedEditor && canCreateHiringRequests(session?.user), ready: !loading && !submitting,
    run: async context => {
      const scope = initialClientId || clientFilter
      if (context.clientId !== scope) return
      const eligible = rows.filter(row => row.clientId === scope && (canEditHiringRequest(session?.user, row) || ['Approved', 'Pending Approval'].includes(row.status)))
      const current = eligible.find(row => row.id === context.requisitionId)
      const choice = current?.id ?? await agenticHiringReview.choose({
        title: 'Which hiring request should be reviewed for submission?',
        description: 'Use the existing submit confirmation. Workflow approvals still belong to the configured approver.',
        choices: eligible.map(row => ({ value: row.id, label: `${row.rfrNumber} · ${row.positionTitle}`, description: row.status })),
      })
      if (choice == null) return agenticHiringReview.cancel()
      const selected = eligible.find(row => row.id === Number(choice))
      if (!selected) return
      if (selected.status === 'Approved') return agenticHiringReview.complete('Hiring request is already approved.', {
        requisitionId: selected.id, ...(selected.openPositionId ? { positionId: selected.openPositionId } : {}),
      })
      if (selected.status === 'Pending Approval') {
        openRequest(selected, true)
        message.info(`Approval is pending${selected.pendingApproverName ? ` with ${selected.pendingApproverName}` : ' with the configured approver'}.`)
        return
      }
      setSubmissionNotice(null); setSubmitDraft(selected)
    },
  })
  const agenticJdApproval = useRecruitmentAgenticTask({
    id: 'jd-approval', clientId: initialClientId || clientFilter,
    enabled: !focusedEditor && canCreateHiringRequests(session?.user), ready: !loading && !saving && !sourceParsing,
    run: async context => {
      const scope = initialClientId || clientFilter
      if (context.clientId !== scope) return
      const eligible = rows.filter(row => row.clientId === scope && row.status === 'Approved')
      const current = eligible.find(row => row.id === context.requisitionId)
      const choice = current?.id ?? await agenticJdApproval.choose({
        title: 'Which approved hiring request has the JD to review?',
        description: 'The same JD editor opens with its direct-approval or workflow route and current approval progress.',
        choices: eligible.map(row => ({ value: row.id, label: `${row.rfrNumber} · ${row.positionTitle}`, description: row.jobDescriptionStatus || 'JD preparation' })),
      })
      if (choice == null) return agenticJdApproval.cancel()
      const selected = eligible.find(row => row.id === Number(choice))
      if (selected) { setDialogOpen(false); setAgenticApprovalRequest(selected) }
    },
  })
  function cancelAgenticEditor() { agenticHiring.cancel(); agenticJd.cancel(); agenticHiringReview.cancel() }

  function closeRequestEditor() {
    if (saving || sourceParsing || focusedEditor && (reviewLoading || focusedJdBusy)) return
    const close = () => {
      persistBrowserDraft()
      setDialogOpen(false)
      cancelAgenticEditor()
      if (focusedEditor) onFocusedClose?.()
    }
    if (focusedEditor && approvedEdit && focusedDirty) {
      Modal.confirm({ className: 'recruitment-q-modal', title: 'Discard changes to this hiring need?', okText: 'Discard', cancelText: 'Keep editing', onOk: close })
    } else close()
  }

  async function parseSourceFile(file: File) {
    if (!/\.(pdf|docx|txt)$/i.test(file.name)) return void message.error('Select a PDF, DOCX or text hiring document.')
    if (file.size > 10 * 1024 * 1024) return void message.error('The source document must be 10 MB or smaller.')
    const current = form.getFieldsValue(true) as SaveRecruitmentRequisition
    const sourceDefaults: Partial<SaveRecruitmentRequisition> = {
      sourceDocumentName: file.name,
      sourceType: current.sourceType || 'Job Description',
      externalApprovalStatus: current.externalApprovalStatus || 'JD Received',
      sourceParsedJson: focusedEditor ? current.sourceParsedJson : '',
    }
    form.setFieldsValue(sourceDefaults)
    if (focusedEditor) setFocusedDirty(true)
    setSourceFile(file)
    sourceFileRef.current = file
    updateSourceParse(null)
    setSourceParsing(true)
    setSourceUploadProgress(0)
    persistBrowserDraft(form.getFieldsValue(true) as SaveRecruitmentRequisition)
    try {
      const response = await parseRecruitmentRequestDocument(file, Number(current.clientId || selectedClientId || 0))
      if (!response.ok || !response.data) {
        updateSourceParse(manualSourceReview(file, { ...current, ...sourceDefaults } as SaveRecruitmentRequisition, response.error))
        return void message.warning('Automatic prefill was unavailable. The document is retained in this editor; complete the visible fields and submit when ready.')
      }
      const result = response.data
      const currentWithSource = form.getFieldsValue(true) as SaveRecruitmentRequisition
      const suggested = result.draft
      const detected = new Set(result.detectedFields)
      const patch: Partial<SaveRecruitmentRequisition> = {}
      for (const field of result.detectedFields) {
        const key = field as keyof SaveRecruitmentRequisition
        if (['id', 'clientId', 'requesterUserId', 'requestedByEmployeeId', 'requestDate', 'branchId'].includes(field)) continue
        const value = suggested[key]
        if (value !== undefined && value !== null && value !== '') Object.assign(patch, { [key]: value })
      }
      if (detected.has('experienceRange')) patch.experienceRange = matchExperienceMaster(suggested.experienceRange, experienceOptions.map(row => String(row.value))) || currentWithSource.experienceRange
      if (detected.has('positionCategory')) patch.positionCategory = matchMaster(suggested.positionCategory, categoryOptions.map(row => String(row.value))) || suggested.positionCategory || currentWithSource.positionCategory
      if (detected.has('hiringType')) patch.hiringType = matchMaster(suggested.hiringType, hiringOptions.map(row => String(row.value))) || currentWithSource.hiringType || suggested.hiringType
      if (detected.has('employmentType')) patch.employmentType = matchMaster(suggested.employmentType, employmentOptions.map(row => String(row.value))) || currentWithSource.employmentType
      if (detected.has('hiringPriority')) patch.hiringPriority = matchMaster(suggested.hiringPriority, priorityOptions.map(row => String(row.value))) || currentWithSource.hiringPriority
      // An oversized master suggestion must remain editable, not disappear during matching.
      for (const error of requisitionTextErrors(suggested, textLimits)) {
        const key = error.name as keyof SaveRecruitmentRequisition
        if (detected.has(error.name)) Object.assign(patch, { [key]: suggested[key] })
      }
      if (detected.has('targetJoiningDate')) targetJoiningManual.current = true
      const sourceParsedJson = focusedEditor ? withFocusedScreeningMetadata(suggested.sourceParsedJson, currentWithSource.sourceParsedJson) : suggested.sourceParsedJson
      const next = { ...currentWithSource, ...patch, sourceDocumentName: file.name, sourceParsedJson }
      form.setFieldsValue(next)
      setWatchedForm({ id: next.id || 0, clientId: next.clientId || 0, isReplacement: Boolean(next.isReplacement), budgetAvailable: Boolean(next.budgetAvailable) })
      updateSourceParse({
        ...result,
        reviewFields: result.reviewFields.filter(field => !(field === 'Client' && next.clientId) && !(field === 'Requested by' && next.requesterUserId)),
      })
      setAdvancedOpen(['advanced'])
      setJdOpen(['job-description'])
      scheduleAutoSave(next, 250)
      const detectedCount = result.detectedFields.filter(field => field !== 'sourceParsedJson').length
      if (result.status === 'Parsed') message.success(`${detectedCount} fields prefilled. Review the JD and ATS sections before saving.`)
      else message.warning(`${detectedCount} fields were suggested. Review the document and complete the remaining fields manually.`)
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : 'The document could not be read automatically.'
      updateSourceParse(manualSourceReview(file, { ...current, ...sourceDefaults } as SaveRecruitmentRequisition, error))
      message.warning('Automatic prefill was unavailable. The document is retained in this editor; complete the visible fields and submit when ready.')
    } finally {
      setSourceParsing(false)
      scheduleAutoSave(form.getFieldsValue(true) as SaveRecruitmentRequisition, 250)
    }
  }

  function reportSaveFailure(stage: RequisitionOperationStage, failure: RequisitionRequestFailure, row?: RecruitmentRequisition) {
    const detail = requisitionOperationError(stage, failure, row)
    setSaveFailure(detail)
    setSaveError(detail.message)
    if (focusedEditor) {
      const unconfirmed = /not confirmed/.test(detail.title)
      setFocusedFailure({ stage, unconfirmed })
      const raw = failure.error || ''
      const matches: Array<[RegExp, FocusedHiringField]> = [
        [/opening/i, 'numberOfOpenings'], [/budget approv/i, 'budgetApproverUserId'], [/budget/i, 'budgetAmount'],
        [/replacement employee/i, 'replacementEmployeeId'], [/work order/i, 'workOrderReview'], [/work location|job location/i, 'jobLocation'],
        [/target joining/i, 'targetJoiningDate'], [/hiring type/i, 'hiringType'], [/position category/i, 'positionCategory'],
        [/experience range/i, 'experienceRange'], [/external position code/i, 'externalPositionCode'],
      ]
      const field = stage === 'save' && !unconfirmed ? matches.find(([pattern]) => pattern.test(raw))?.[1] : undefined
      const pane = stage === 'linked-jd' && !unconfirmed ? /skill|weight|qualification|certification|language/i.test(raw) ? 'screening' : 'role'
        : stage.startsWith('source-') ? 'source' : undefined
      setFocusedIssues([{ label: field ? focusedHiringLabels[field] || field : detail.title, message: raw && !unconfirmed ? raw : detail.message,
        fix: field ? () => focusHiringField(field) : pane ? () => setFocusedPane(pane) : undefined }])
    }
    persistBrowserDraft()
    message.error(detail.title)
  }

  async function storeSourceDocument(row: RecruitmentRequisition, onStep?: (step: RequisitionOperationStage) => void) {
    const pendingFile = sourceFileRef.current
    if (!pendingFile) return true
    onStep?.('source-configuration')
    const configurationResult = await getEffectiveAttachmentConfigurationsResult(row.clientId, 'RECRUITMENT', 'HIRING_REQUEST')
    if (!configurationResult.ok) {
      reportSaveFailure('source-configuration', configurationResult, row)
      return false
    }
    const configuration = findRecruitmentSourceAttachment(configurationResult.data)
    if (!configuration) {
      reportSaveFailure('source-configuration', { error: 'The source attachment field is not configured for this client.', status: 200 }, row)
      return false
    }
    onStep?.('source-upload')
    const response = await uploadEntityAttachment(configuration.id, 'RECRUITMENT_REQUISITION', row.id, pendingFile, {}, setSourceUploadProgress)
    if (!response.ok) {
      setSourceUploadProgress(0)
      reportSaveFailure('source-upload', response, row)
      return false
    }
    if (sourceFileRef.current === pendingFile) {
      sourceFileRef.current = null
      setSourceFile(null)
    }
    setSourceUploadProgress(0)
    setAttachmentRefresh(value => value + 1)
    persistBrowserDraft()
    return true
  }

  async function retryRequestSource() {
    if (!activeRequest || saveInFlight.current || saving || sourceParsing || !sourceFileRef.current) return
    saveInFlight.current = true
    setSaving(true)
    try {
      if (!await storeSourceDocument(activeRequest)) return
      setSaveFailure(null)
      setSaveError('')
      setFocusedIssues([])
      setFocusedFailure(null)
      message.success('Source document attached.')
    } finally {
      saveInFlight.current = false
      setSaving(false)
    }
  }

  async function openSubmissionReview() {
    if (requesterUnresolved) return void message.warning('Wait for the requester list or retry loading it before reviewing this request.')
    const current = form.getFieldsValue(true) as SaveRecruitmentRequisition
    if (!checkTextLengths(current, true)) {
      message.error('Review the field-length messages before opening the final review.')
      return
    }
    try {
      await form.validateFields()
      setReviewLoading(true)
      const values = form.getFieldsValue(true) as SaveRecruitmentRequisition
      if (focusedEditor && !clients.length) setClients(await getClients(true, false, { loader: false }))
      let workOrderId = values.workOrderId
      if (!workOrderId && !values.workOrderReview) {
        const active = (await getRecruitmentWorkOrders(values.clientId)).filter(row => ['Draft', 'Active'].includes(row.status) && !row.workOrderNumber.startsWith('Q-INTERNAL-'))
        if (active.length === 1) workOrderId = active[0].id
      }
      const linked = workOrderId ? await getRecruitmentWorkOrder(workOrderId) : null
      if (workOrderId && (!linked || linked.clientId !== values.clientId)) {
        message.error('The linked work order could not be loaded. Reopen the review to try again.')
        return
      }
      const savedReview = values.workOrderReview?.clientId === values.clientId ? values.workOrderReview : undefined
      setReviewDraft({ ...values, workOrderId, workOrderReview: savedReview || {
        clientId: values.clientId!, workOrderNumber: linked?.workOrderNumber || '',
        receivedAtUtc: linked ? localDateTime(linked.receivedAtUtc) : (values.requestDate?.slice(0, 10) || today()) + 'T00:00',
        status: linked?.status || 'Draft', remarks: linked?.remarks || 'Automatically created from the hiring request.',
      } })
    } catch (validationError) {
      const firstField = (validationError as { errorFields?: Array<{ name?: Array<string | number> }> }).errorFields?.[0]?.name
      message.error('Correct the highlighted fields before reviewing the hiring request.')
      if (firstField?.length) form.scrollToField(firstField, { block: 'center' })
    } finally { setReviewLoading(false) }
  }

  function keepReviewedChanges() {
    if (!reviewDraft) return
    form.setFieldsValue(reviewDraft)
    setWatchedForm({ id: reviewDraft.id || 0, clientId: reviewDraft.clientId || 0, isReplacement: Boolean(reviewDraft.isReplacement), budgetAvailable: Boolean(reviewDraft.budgetAvailable) })
    persistBrowserDraft(reviewDraft)
    setReviewDraft(null)
    if (focusedEditor) setFocusedDirty(true)
    message.success('Work order review saved in this browser draft.')
  }

  async function submitReviewedRequest() {
    if (!reviewDraft) return
    const values = reviewDraft
    form.setFieldsValue(values)
    setWatchedForm({ id: values.id || 0, clientId: values.clientId || 0, isReplacement: Boolean(values.isReplacement), budgetAvailable: Boolean(values.budgetAvailable) })
    persistBrowserDraft(values)
    await saveRequest(true, values)
  }

  async function saveRequest(submitAfterSave: boolean, reviewedValues?: SaveRecruitmentRequisition, preparedDescription?: RecruitmentJobDescriptionVersion) {
    if (saveInFlight.current || saving || sourceParsing || sourcePrefillLoading) return
    setSaveError('')
    setSaveFailure(null)
    setFocusedIssues([])
    setFocusedFailure(null)
    if (!canCreateHiringRequests(session?.user) || activeRequest && !canEditHiringRequest(session?.user, activeRequest)) {
      setSaveError('You do not have permission to edit this hiring request in its current status.')
      return
    }
    if (requesterUnresolved) return void message.warning('Wait for the requester list or retry loading it before saving this request.')
    if (reviewedValues) {
      const current = form.getFieldsValue(true) as SaveRecruitmentRequisition
      // A partial save already has a server identity. Resuming the same agent must update it.
      if (!reviewedValues.id && current.id && current.clientId === reviewedValues.clientId && current.externalPositionCode === reviewedValues.externalPositionCode) {
        reviewedValues = { ...reviewedValues, id: current.id, requesterUserId: current.requesterUserId, requestedByEmployeeId: current.requestedByEmployeeId, workOrderId: current.workOrderId, workOrderLineNumber: current.workOrderLineNumber, workOrderReview: current.workOrderReview }
      }
      applyDraft(reviewedValues)
    }
    persistBrowserDraft()
    if (!checkTextLengths((reviewedValues || form.getFieldsValue(true)) as SaveRecruitmentRequisition, true)) {
      message.error('Review the field-length messages before saving. Your text has not been shortened.')
      return
    }
    let values: SaveRecruitmentRequisition
    try {
      await form.validateFields()
      values = form.getFieldsValue(true) as SaveRecruitmentRequisition
    } catch (validationError) {
      const errors = (validationError as { errorFields?: Array<{ name: Array<string | number>; errors: string[] }> }).errorFields || []
      if (focusedEditor) showFocusedIssues(errors)
      else setAdvancedOpen(['advanced'])
      message.error('Correct the highlighted fields before saving the hiring request.')
      if (!focusedEditor && errors[0]?.name.length) form.scrollToField(errors[0].name, { block: 'center' })
      return
    }
    if (values.workOrderReview) {
      const review = values.workOrderReview
      if (review.clientId !== values.clientId) return void message.error('The request client changed. Reopen the Work Order review.')
      if (!review.receivedAtUtc || Number.isNaN(new Date(review.receivedAtUtc).getTime())) return void message.error('Enter the work order received date and time.')
      if (values.workOrderId && !review.workOrderNumber.trim()) return void message.error('Work order number is required.')
      if (review.workOrderNumber.trim().length > 120) return void message.error('Work order number must be at most 120 characters.')
    }
    let localJd = preparedDescription || (!values.id ? embeddedJdRef.current?.getDraftDescription() || pendingJdRef.current : null)
    const currentJd = embeddedJdRef.current?.getDraftDescription()
    if (preparedDescription && !preparedDescription.id && currentJd?.id && currentJd.requisitionId === values.id && editableStatuses.has(currentJd.status)) localJd = { ...preparedDescription, id: currentJd.id, versionNumber: currentJd.versionNumber }
    const jdIssue = localJd ? validateDescription(localJd) : ''
    if ((preparedDescription || submitAfterSave && embeddedJdRef.current?.hasDraftEdits()) && jdIssue) {
      setJdOpen(['job-description']); message.warning(jdIssue); return
    }
    const readyJd = localJd && !jdIssue ? localJd : null
    if (localJd) pendingJdRef.current = localJd
    // Validation can await; serialize the entire JD/save/attach/submit sequence.
    if (saveInFlight.current) return
    saveInFlight.current = true
    setSaving(true)
    let operationStage: RequisitionOperationStage = 'linked-jd'
    let savedRequest: RecruitmentRequisition | undefined
    try {
      if (!preparedDescription && watchedForm.id > 0 && embeddedJdRef.current && !await embeddedJdRef.current.saveDraftIfNeeded()) {
        reportSaveFailure('linked-jd', embeddedJdRef.current.getLastSaveFailure?.() || { error: 'The linked job description could not be saved. Review the JD message before retrying.' })
        return
      }
      let reviewedJd = embeddedJdRef.current?.getCurrentDescription()
      operationStage = 'save'
      const saved = await saveRecruitmentRequisition(normalize(values))
      if (!saved.ok || !saved.data) {
        reportSaveFailure('save', saved)
        return
      }
      savedRequest = saved.data
      let completed = saved.data
      if (pendingJdRef.current) pendingJdRef.current = { ...pendingJdRef.current, requisitionId: saved.data.id, clientId: saved.data.clientId }
      // Retain the saved identity if attachment upload or submission needs a retry.
      const savedValues = { ...values, ...fromRow(saved.data), workOrderReview: values.workOrderReview ? {
        ...values.workOrderReview, workOrderNumber: values.workOrderReview.workOrderNumber.trim() || 'AUTO-WO-' + saved.data.rfrNumber,
      } : undefined }
      form.setFieldsValue(savedValues)
      setActiveRequest(saved.data)
      setWatchedForm({ id: saved.data.id, clientId: saved.data.clientId, isReplacement: saved.data.isReplacement, budgetAvailable: saved.data.budgetAvailable })
      setReviewDraft(current => current ? savedValues : null)
      const previousDraftKey = activeBrowserDraftKey.current
      activeBrowserDraftKey.current = `frevo:hiring-request:request:${session?.user.id || 'anonymous'}:${saved.data.id}`
      const browserDraftStored = persistBrowserDraft(savedValues)
      // Migrate only after the replacement snapshot is safely stored.
      if (browserDraftStored && previousDraftKey && previousDraftKey !== activeBrowserDraftKey.current) {
        try { window.localStorage.removeItem(previousDraftKey) } catch { /* Keep the original draft if storage is unavailable. */ }
      }
      setJdOpen(['job-description'])
      if (readyJd) {
        operationStage = 'linked-jd'
        const description = await saveRecruitmentJobDescription(normalizeDescription({ ...readyJd, requisitionId: saved.data.id, clientId: saved.data.clientId }))
        if (!description.ok || !description.data) { reportSaveFailure('linked-jd', description, saved.data); setEmbeddedJdRefreshKey(value => value + 1); return }
        reviewedJd = description.data
        pendingJdRef.current = null
        setEmbeddedJdRefreshKey(value => value + 1)
        completed = { ...completed, hasLinkedJobDescription: true, latestJobDescriptionVersionId: reviewedJd.id, latestJobDescriptionVersionNumber: reviewedJd.versionNumber, jobDescriptionStatus: reviewedJd.status }
        persistBrowserDraft(savedValues)
      }
      if (!await storeSourceDocument(completed, step => { operationStage = step })) {
        // Keep the request and JD even if the original document cannot attach yet.
        setActiveRequest(completed)
        persistBrowserDraft(savedValues)
        onChanged?.(completed)
        if (!focusedEditor) await refreshRows(false)
        return !submitAfterSave && !agenticJd.active && !preparedDescription ? completed : undefined
      }
      if (submitAfterSave) {
        operationStage = 'submit'
        const submitted = await submitRecruitmentRequisition(saved.data.id)
        if (!submitted.ok || !submitted.data) {
          reportSaveFailure('submit', submitted, saved.data)
          return
        }
        completed = submitted.data
        savedRequest = submitted.data
        clearBrowserDraft(saved.data.id)
        message.success(submissionSuccess(completed))
      } else message.success(activeRequest?.status === 'Approved' ? 'Approved hiring request, linked vacancy and JD updated.' : pendingJdRef.current ? 'Hiring request and work order saved. Complete the JD / ATS fields to save its draft.' : 'Hiring request and JD draft saved.')
      setReviewDraft(null)
      if (submitAfterSave) setDialogOpen(false)
      else {
        setActiveRequest(completed)
        applyDraft(fromRow(completed))
        setEmbeddedJdRefreshKey(value => value + 1)
      }
      operationStage = 'refresh'
      onChanged?.(completed)
      if (focusedEditor) {
        setFocusedDirty(false)
        if (submitAfterSave) onFocusedClose?.()
      } else {
        const refreshed = await refreshRows(false)
        if (!refreshed.ok) reportSaveFailure('refresh', refreshed, completed)
      }
      // Only an explicit, successful editor save completes an assistant task.
      // Parser prefill and the embedded JD's background autosave never advance it.
      if (agenticJd.active && reviewedJd?.id) {
        setDialogOpen(false)
        agenticJd.complete(`JD reviewed and saved (${reviewedJd.status}). Use its existing approval controls before publishing.`, {
          requisitionId: completed.id, jobDescriptionId: reviewedJd.id,
          ...(completed.openPositionId ? { positionId: completed.openPositionId } : {}),
        }, { suggestNext: completed.status !== 'Pending Approval' })
      } else if (agenticHiring.active) {
        setDialogOpen(false)
        agenticHiring.complete(`Hiring request saved (${completed.status}).${completed.status === 'Pending Approval' ? ' The configured approver must approve it before publishing.' : ''}`, {
          requisitionId: completed.id,
          ...(completed.workOrderId ? { workOrderId: completed.workOrderId } : {}),
          ...(completed.openPositionId ? { positionId: completed.openPositionId } : {}),
        }, { suggestNext: completed.status !== 'Pending Approval' })
      }
      return completed
    } catch (cause) {
      persistBrowserDraft()
      reportSaveFailure(savedRequest && operationStage === 'save' ? 'refresh' : operationStage, { error: cause instanceof Error ? cause.message : 'The operation could not finish.' }, savedRequest)
    } finally {
      saveInFlight.current = false
      setSaving(false)
    }
  }

  async function submitSelectedRequest() {
    if (!submitDraft) return
    setSubmitting(true)
    try {
      const response = await submitRecruitmentRequisition(submitDraft.id)
      if (!response.ok || !response.data) {
        const failure = requisitionOperationError('submit', response, submitDraft)
        const text = `${failure.title}. ${failure.message} ${failure.diagnostics}`
        setSubmissionNotice({ type: 'error', text })
        message.error(text)
        return
      }
      const successText = submissionSuccess(response.data)
      setSubmissionNotice({ type: 'success', text: successText })
      message.success(successText)
      setSubmitDraft(null)
      onChanged?.(response.data)
      await refreshRows()
      agenticHiringReview.complete(submissionSuccess(response.data), {
        requisitionId: response.data.id, ...(response.data.openPositionId ? { positionId: response.data.openPositionId } : {}),
      }, { suggestNext: response.data.status === 'Approved' })
    } finally {
      setSubmitting(false)
    }
  }

  function focusHiringField(field: FocusedHiringField) {
    if (field === 'workOrderReview' && canReviewWorkOrder && !readOnly) {
      void openSubmissionReview()
      return
    }
    const UIField = field === 'salaryMin' || field === 'salaryMax' || field === 'currency' ? 'salary' : field
    if (mainHiringFields.has(UIField)) {
      setFocusedPane(null)
      setFocusedField(UIField)
    } else {
      setFocusedPane('settings')
      if (!requestOptionFields.has(field)) setAdvancedOpen(['advanced'])
      window.setTimeout(() => {
        form.scrollToField(field, { block: 'center' })
        document.getElementById('recruitment-q-hiring-need_' + field)?.focus({ preventScroll: true })
      }, 260)
    }
  }

  function showFocusedIssues(errors: Array<{ name: string | Array<string | number>; errors: string[] }>) {
    const issues = errors.flatMap(({ name, errors: messages }) => {
      const field = (Array.isArray(name) ? name[0] : name) as FocusedHiringField
      return messages.map(error => ({ label: focusedHiringLabels[field] || field, message: error, fix: () => focusHiringField(field) }))
    })
    setFocusedIssues(issues)
    issues[0]?.fix()
  }

  function displayHiringValue(field: keyof SaveRecruitmentRequisition) {
    const value = liveValues?.[field]
    return typeof value === 'number' || typeof value === 'string' ? value : undefined
  }

  function compactField(field: FocusedHiringField, value: ReactNode, children: ReactNode, wide = false) {
    const label = focusedHiringLabels[field] || field
    const error = focusedIssues.find(issue => issue.label === label || field === 'salary' && ['Currency', 'Minimum salary', 'Maximum salary'].includes(issue.label))?.message
    const changed = liveValues && (field === 'salary'
      ? ['salaryMin', 'salaryMax', 'currency'].some(name => displayHiringValue(name as keyof SaveRecruitmentRequisition) !== activeRequest?.[name as keyof RecruitmentRequisition])
      : activeRequest && liveValues[field] !== fromRow(activeRequest)[field])
    return <RecruitmentQEditField label={label} value={value} open={focusedField === field} wide={wide}
      disabled={readOnly || saving} changed={Boolean(activeRequest && changed)} error={error} onOpenChange={open => setFocusedField(open ? field : null)}>
      {children}
    </RecruitmentQEditField>
  }

  function focusedPanelButton(pane: FocusedHiringPane, label: string, icon: ReactNode, detail?: string) {
    return <button type="button" className="recruitment-q-hiring-pane-trigger" onClick={() => setFocusedPane(pane)}>
      <span className="recruitment-q-hiring-pane-icon" aria-hidden="true">{icon}</span>
      <span><strong>{label}</strong>{detail && <small>{detail}</small>}</span><ArrowRightOutlined aria-hidden="true" />
    </button>
  }

  const openings = Number(liveValues?.numberOfOpenings ?? activeRequest?.numberOfOpenings ?? 1)
  const minimumSalary = Number(liveValues?.salaryMin || 0)
  const maximumSalary = Number(liveValues?.salaryMax || 0)
  const salarySummary = minimumSalary || maximumSalary ? [liveValues?.currency || 'INR', [minimumSalary, maximumSalary]
    .filter((value, index, values) => value > 0 && values.indexOf(value) === index).map(value => value.toLocaleString('en-IN')).join(' – '), '/ year'].join(' ') : undefined
  function changeOpenings(amount: number) {
    form.setFieldValue('numberOfOpenings', Math.min(999, Math.max(1, openings + amount)))
    setFocusedDirty(true)
    scheduleAutoSave()
  }

  const selectionMetadata = focusedEditor ? focusedScreeningMetadata(liveValues?.sourceParsedJson) : null
  const screeningThresholds = selectionMetadata ? [selectionMetadata.quickRecruitment.rejectScore, selectionMetadata.quickRecruitment.passScore] as [number, number] : undefined
  function updateFocusedThresholds([rejectScore, passScore]: [number, number]) {
    if (!selectionMetadata || rejectScore >= passScore) return
    form.setFieldValue('sourceParsedJson', JSON.stringify({ ...selectionMetadata, quickRecruitment: { ...selectionMetadata.quickRecruitment, rejectScore, passScore } }))
    setFocusedDirty(true)
    scheduleAutoSave()
  }

  const clientFields = <>
    {focusedEditor ? <>
      <Form.Item name="clientId" hidden rules={[{ required: true, message: 'Select the hiring client.' }]}><InputNumber /></Form.Item>
      <Form.Item label="Client"><Input value={focusedRequest?.clientName} readOnly /></Form.Item>
    </> :
    <Form.Item className={focusedEditor ? undefined : 'rfr-span-2'} name="clientId" label="Client" rules={[{ required: true, message: 'Select the hiring client.' }]}>
      <Select placeholder={clients.length ? 'Select client' : 'Loading client...'} loading={!clients.length} disabled={clientScopeManaged && initialClientId > 0} {...clientSelectProps(clientOptions)}
        onChange={value => {
          form.setFieldValue('requesterUserId', recruitmentRequesterSelection(requesterSnapshot, value, null, session?.user.id))
        }} />
    </Form.Item>}
    {watchedForm.id > 0 && !activeRequest?.requesterUserId ? <Form.Item className={focusedEditor ? undefined : 'rfr-span-2'} label="Requested by">
      <Input aria-label="Saved hiring request requester" value={activeRequest?.requestedByName || 'Saved legacy requester'} readOnly />
    </Form.Item> : <Form.Item className={focusedEditor ? undefined : 'rfr-span-2'} name="requesterUserId" label="Requested by" rules={[{ required: true, message: 'Select the requester user.' }]}
      extra={!watchedForm.id && requesterSnapshot.clientId === selectedClientId && (requesterSnapshot.status === 'error'
        ? <span>{requesterSnapshot.error} <Button type="link" size="small" onClick={() => setRequesterRetry(value => value + 1)}>Retry</Button></span>
        : requesterSnapshot.status === 'ready' && !requesterOptions.length ? 'No active requester is configured for this client. Contact your administrator.' : undefined)}>
      <Select aria-label="Hiring request requester" showSearch optionFilterProp="label" placeholder={watchedForm.id ? 'Saved requester' : 'Select requester'} loading={requesterUnresolved && requesterSnapshot.status !== 'error'} disabled={!!watchedForm.id || !selectedClientId || requesterUnresolved} options={requesterOptions} notFoundContent={requesterUnresolved ? 'Requesters are unavailable. Retry loading the list.' : 'No eligible requester for this client.'} />
    </Form.Item>}
  </>
  const requestDateFields = <>
    <Form.Item name="requestDate" label="Request date" rules={[{ required: true, message: 'Enter the hiring request date.' }]}><Input type="date" /></Form.Item>
  </>
  const positionTitleFields = <>
    <Form.Item name="positionTitle" label={focusedEditor ? 'Position title' : 'Role / position'} rules={[...textRules('positionTitle'), { required: true, whitespace: true, message: 'Enter the position title.' }]}>
      <Input placeholder="For example, Senior .NET Engineer" />
    </Form.Item>
  </>
  const departmentFields = <>
    <Form.Item name="department" label="Department" rules={[...textRules('department'), { required: true, whitespace: true, message: 'Enter the department.' }]}>
      <AutoComplete options={departmentOptions} placeholder="Select or enter department" />
    </Form.Item>
  </>
  const numberOfOpeningsFields = <>
    <Form.Item name="numberOfOpenings" label="Openings" rules={[{ required: true, type: 'number', min: 1, message: 'At least one opening is required.' }]}>
      <InputNumber aria-label={focusedEditor ? "Number of openings" : undefined} min={1} max={999} precision={focusedEditor ? 0 : undefined} controls={!focusedEditor} style={{ width: '100%' }} />
    </Form.Item>
  </>
  const hiringPlanFields = <>
    <Form.Item name="hiringType" rules={configuredMasterRules('hiringType', requestOptions.hiringType, 'hiring type')} label="Hiring type"><RecruitmentMasterSelect masterType="Hiring Type" clientId={selectedClientId} clientName={clients.find(row => row.id === selectedClientId)?.name} values={requestOptions.hiringType} dropdowns={dropdowns} onDropdownsChange={setDropdowns} canAdd={canManageMasters} requireConfigured allowClear testId="rfr-hiring-type" /></Form.Item>
    <Form.Item name="employmentType" rules={textRules('employmentType')} label="Employment type"><RecruitmentMasterSelect masterType="Employment Type" clientId={selectedClientId} clientName={clients.find(row => row.id === selectedClientId)?.name} values={employmentOptions.map(row => String(row.value))} dropdowns={dropdowns} onDropdownsChange={setDropdowns} canAdd={canManageMasters} allowClear testId="rfr-employment-type" /></Form.Item>
    <Form.Item name="positionCategory" rules={configuredMasterRules('positionCategory', requestOptions.positionCategory, 'position category')} label="Position category"><RecruitmentMasterSelect masterType="Position Category" clientId={selectedClientId} clientName={clients.find(row => row.id === selectedClientId)?.name} values={requestOptions.positionCategory} dropdowns={dropdowns} onDropdownsChange={setDropdowns} canAdd={canManageMasters} requireConfigured allowClear testId="rfr-position-category" /></Form.Item>
    <Form.Item name="hiringPriority" rules={textRules('hiringPriority')} label="Priority"><RecruitmentMasterSelect masterType="Assignment Priority" clientId={selectedClientId} clientName={clients.find(row => row.id === selectedClientId)?.name} values={priorityOptions.map(row => String(row.value))} dropdowns={dropdowns} onDropdownsChange={setDropdowns} canAdd={canManageMasters} testId="rfr-priority" /></Form.Item>
  </>
  const jobLocationFields = <>
    <Form.Item name="jobLocation" rules={textRules('jobLocation')} label="Work location"><AutoComplete options={locationOptions} placeholder="Office, city or remote" /></Form.Item>
  </>
  const targetJoiningDateFields = <>
    <Form.Item name="targetJoiningDate" label="Target joining" extra={targetSlaDays ? `Auto-calculated from request date using the published ${targetSlaDays}-day cumulative pipeline SLA.` : undefined}><Input type="date" min={today()} /></Form.Item>
  </>
  const conditionalHiringFields = <>
        <div className={focusedEditor ? 'recruitment-q-editor-wide recruitment-q-editor-grid' : 'rfr-switch-row'}>
          <Form.Item name="isReplacement" label="Replacement hiring" valuePropName="checked"><Switch /></Form.Item>
          <Form.Item name="budgetAvailable" label="Budget approval required" valuePropName="checked"><Switch /></Form.Item>
        </div>
        {(replacementHiring || budgetAvailable) && <div className={focusedEditor ? 'recruitment-q-editor-wide recruitment-q-editor-grid' : 'rfr-context-grid'}>
          {replacementHiring && <Form.Item name="replacementEmployeeId" label="Employee being replaced" rules={[{ required: true, message: 'Select the employee being replaced.' }]}>
            <Select showSearch optionFilterProp="label" options={replacementOptions} placeholder="Search employee" />
          </Form.Item>}
          {budgetAvailable && <Form.Item name="budgetAmount" label="Annual hiring budget" extra="Enter the total annual budget for all openings; no master setup is needed. Salary min/max is the per-person CTC range." rules={[{ required: true, type: 'number', min: 0.01, message: 'Enter a budget greater than zero.' }]}>
            <InputNumber min={0.01} precision={2} controls={false} style={{ width: '100%' }} placeholder="Enter budget amount" />
          </Form.Item>}
          {budgetAvailable && <Form.Item name="budgetApproverUserId" label="Budget approver" extra="Saving a new or changed budget sends an approval task to this user. Offers remain blocked until approved." rules={[{ required: true, message: 'Select the budget approver.' }]}>
            <Select showSearch optionFilterProp="label" placeholder="Select approver" options={budgetApprovers.map(user => ({ value: user.id, label: `${user.displayName} · ${user.email}` }))} />
          </Form.Item>}
        </div>}
  </>
  const salaryFields = <>
    <Form.Item name="salaryMin" label={focusedEditor ? 'Minimum salary' : 'Salary range'}><InputNumber min={0} controls={false} addonBefore={focusedEditor ? undefined : 'Min'} style={{ width: '100%' }} /></Form.Item>
    <Form.Item name="salaryMax" label={focusedEditor ? 'Maximum salary' : ' '}><InputNumber min={0} controls={false} addonBefore={focusedEditor ? undefined : 'Max'} style={{ width: '100%' }} /></Form.Item>
    <Form.Item name="currency" rules={textRules('currency')} label="Currency"><RecruitmentMasterSelect masterType="Currency" clientId={selectedClientId} clientName={clients.find(row => row.id === selectedClientId)?.name} values={currencyOptions} dropdowns={dropdowns} onDropdownsChange={setDropdowns} canAdd={canManageMasters} testId="rfr-currency" /></Form.Item>
  </>

  const advancedFields = <div className={focusedEditor ? 'recruitment-q-hiring-editor-sections' : 'rfr-advanced-grid'}>
    <HiringFieldGroup focused={focusedEditor} title="Team and project">
    <Form.Item name="businessUnit" rules={textRules('businessUnit')} label="Business unit"><AutoComplete options={businessUnitOptions} placeholder="Select or enter business unit" /></Form.Item>
    <Form.Item name="costCenter" rules={textRules('costCenter')} label="Cost center"><AutoComplete options={costCenterOptions} placeholder="Select or enter cost center" /></Form.Item>
    <Form.Item name="workMode" rules={textRules('workMode')} label="Work mode"><RecruitmentMasterSelect masterType="Work Mode" clientId={selectedClientId} clientName={clients.find(row => row.id === selectedClientId)?.name} values={workModeOptions} dropdowns={dropdowns} onDropdownsChange={setDropdowns} canAdd={canManageMasters} testId="rfr-work-mode" /></Form.Item>
    <Form.Item name="project" rules={textRules('project')} label="Project"><Input placeholder="Project or contract" /></Form.Item>
    </HiringFieldGroup>
    <HiringFieldGroup focused={focusedEditor} title="Candidate requirements">
    <Form.Item name="experienceRange" rules={configuredMasterRules('experienceRange', requestOptions.experienceRange, 'experience range')} label="Experience"><RecruitmentMasterSelect masterType="Experience Range" clientId={selectedClientId} clientName={clients.find(row => row.id === selectedClientId)?.name} values={requestOptions.experienceRange} dropdowns={dropdowns} onDropdownsChange={setDropdowns} canAdd={canManageMasters} requireConfigured allowClear testId="rfr-experience-range" /></Form.Item>
    <Form.Item name="qualification" rules={textRules('qualification')} label="Qualification"><Input placeholder="Minimum qualification" /></Form.Item>
    <Form.Item name="requiredSkills" rules={textRules('requiredSkills')} label="Required skills" className="rfr-span-2"><Input.TextArea rows={2} placeholder="Comma-separated must-have skills" /></Form.Item>
    <Form.Item name="preferredSkills" rules={textRules('preferredSkills')} label="Preferred skills" className="rfr-span-2"><Input.TextArea rows={2} placeholder="Good-to-have skills" /></Form.Item>
    <Form.Item name="certifications" rules={textRules('certifications')} label="Certifications"><Input placeholder="Add certifications" /></Form.Item>
    <Form.Item name="languages" rules={textRules('languages')} label="Languages"><Input placeholder="Add languages" /></Form.Item>
    </HiringFieldGroup>
    <HiringFieldGroup focused={focusedEditor} title="Compensation and justification">
    {!focusedEditor && salaryFields}
    <Form.Item name="benefits" rules={textRules('benefits')} label="Benefits"><Input placeholder="Benefits summary" /></Form.Item>
    <Form.Item name="businessJustification" rules={textRules('businessJustification')} label="Business justification" className="rfr-span-2"><Input.TextArea rows={2} placeholder="Why this position is needed" /></Form.Item>
    <Form.Item name="reasonForHiring" rules={textRules('reasonForHiring')} label="Hiring notes" className="rfr-span-2"><Input.TextArea rows={2} placeholder="Context for approvers" /></Form.Item>
    </HiringFieldGroup>
    <HiringFieldGroup focused={focusedEditor} title="Client references and approval">
    <Form.Item name="externalPositionCode" rules={textRules('externalPositionCode')} label="Client position code" extra="Use the exact code stated by the client. If approved, this becomes the open-position code."><Input placeholder="For example, UIDAI_BTC_0_25" /></Form.Item>
    <Form.Item name="sourceType" rules={textRules('sourceType')} label="Source type"><RecruitmentMasterSelect masterType="Recruitment Request Source Type" clientId={selectedClientId} clientName={clients.find(row => row.id === selectedClientId)?.name} values={sourceTypeOptions} dropdowns={dropdowns} onDropdownsChange={setDropdowns} canAdd={canManageMasters} allowClear testId="rfr-source-type" /></Form.Item>
    <Form.Item name="sourceReference" rules={textRules('sourceReference')} label="Source reference"><Input placeholder="File number, computer number or email subject" /></Form.Item>
    <Form.Item name="sourceDocumentDate" label="Source document date"><Input type="date" /></Form.Item>
    <Form.Item name="sourceDocumentName" rules={textRules('sourceDocumentName')} label="Source document" className="rfr-span-2"><Input placeholder="Original PDF file name(s)" /></Form.Item>
    <Form.Item name="sourceAuthority" rules={textRules('sourceAuthority')} label="Source authority"><Input placeholder="Requesting / approving authority" /></Form.Item>
    <Form.Item name="externalApprovalStatus" rules={textRules('externalApprovalStatus')} label="Client approval state"><RecruitmentMasterSelect masterType="Client Approval Status" clientId={selectedClientId} clientName={clients.find(row => row.id === selectedClientId)?.name} values={clientApprovalOptions} dropdowns={dropdowns} onDropdownsChange={setDropdowns} canAdd={canManageMasters} allowClear testId="rfr-client-approval-status" /></Form.Item>
    <Form.Item name="ctcFlexibilityPercent" label="Salary negotiation (%)" extra="Enter the agreed flexibility; no fixed 20–30% rule. Budget approval still applies."><InputNumber min={0} max={999.99} precision={2} controls={false} style={{ width: '100%' }} /></Form.Item>
    <Form.Item name="negotiationSlaExtensionMinutes" label="Negotiation SLA"><NegotiationSlaInput /></Form.Item>
    <Form.Item name="sourceNotes" rules={textRules('sourceNotes')} label="Source notes" className="rfr-span-2"><Input.TextArea rows={3} placeholder="Preserve ambiguities and missing facts without inventing values" /></Form.Item>
    </HiringFieldGroup>
  </div>

  const recordColumns: Column<RecruitmentRequisition>[] = columns.filter(column => column.key !== 'actions').map(column => {
    const field = column as ColumnType<RecruitmentRequisition>
    const key = String(field.dataIndex || field.key)
    return { key, label: String(field.title), width: field.width, wrap: true,
      value: row => key === 'request' ? row.positionTitle + ' ' + row.rfrNumber : key === 'client' ? row.clientName + ' ' + row.department : key === 'plan' ? row.numberOfOpenings + ' ' + row.hiringType : key === 'pipelineStage' ? positionByRequisition.get(row.id)?.pipelineStageName || row.pipelineStageName || requestStageLabel(row.status) : key === 'target' ? row.targetJoiningDate : row[key as keyof RecruitmentRequisition] as string | number | boolean,
      render: field.render ? row => field.render!(row[String(field.dataIndex) as keyof RecruitmentRequisition], row, 0) as ReactNode : undefined }
  })
  const recordActions = (row: RecruitmentRequisition) => (columns.find(column => column.key === 'actions') as ColumnType<RecruitmentRequisition>)?.render?.(undefined, row, 0) as ReactNode
  const RequestDrawer = focusedEditor ? RecruitmentQEditorDrawer : RecruitmentEditorDrawer
  const drawerOptions = !readOnly && <Space wrap>
    <Button icon={<RobotOutlined />} disabled={saving || sourceParsing || sourcePrefillLoading || !watchedForm.clientId}
      onClick={() => setJdAgentDraft({ request: { ...blankRequest(watchedForm.clientId), ...form.getFieldsValue(true) }, description: embeddedJdRef.current?.getDraftDescription() || pendingJdRef.current })}>JD agent</Button>
    <Tooltip title="Weights are automatically redistributed so the cumulative ATS skill weight never exceeds 100%.">
      <div className="rfr-ats-weight-indicator"><Progress type="circle" size={52} percent={Math.min(100, Math.max(0, atsSkillWeight))}
        status={Math.abs(atsSkillWeight - 100) < 0.01 ? 'success' : 'normal'} format={() => `${Math.round(atsSkillWeight)}%`} /><span>Cumulative<br />skill weight</span></div>
    </Tooltip>
  </Space>
  const sourcePicker = !readOnly && <section className={focusedEditor ? 'recruitment-q-hiring-source' : 'rfr-source-parser'} data-testid="hiring-request-source-parser">
    <div className="rfr-source-parser-copy"><FilePdfOutlined /><div><b>{focusedEditor ? 'Import a source document' : 'Prefill from hiring request / JD'}</b>
      <span> {focusedEditor ? 'Choose a PDF, DOCX or TXT to attach and prefill this hiring need.' : sourceDocumentName ? `Source filename: ${sourceDocumentName}. Check Source documents below for the uploaded file; choose a file to attach or replace it.` : 'Choose one PDF, DOCX or TXT. Suggestions stay editable and nothing is submitted automatically.'}</span></div></div>
    <Space wrap><RecruitmentJdTemplateDownload /><label className={`rfr-source-picker${sourceParsing ? ' is-busy' : ''}`}>
      <input data-testid="hiring-request-source-file" type="file" accept=".pdf,.docx,.txt" disabled={sourceParsing || saving} onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void parseSourceFile(file) }} />
      {sourceParsing ? <Spin size="small" /> : <UploadOutlined />}
      <span>{sourceParsing ? 'Reading document...' : sourceFile?.name || (sourceDocumentName ? 'Attach / replace source document' : 'Choose source document')}</span>
    </label></Space>
    {sourceFile && <div className="rfr-source-result"><RecruitmentSourceAttachmentSetup key={selectedClientId} clientId={selectedClientId} disabled={saving || sourceParsing} /></div>}
    {sourceParse && <div className="rfr-source-result" data-testid="hiring-request-source-result">
      <Tag color={sourceParse.status === 'Parsed' ? 'green' : 'orange'} icon={sourceParse.status === 'Parsed' ? <CheckCircleOutlined /> : undefined}>{sourceParse.status}</Tag>
      <span>{sourceParse.detectedFields.filter(field => field !== 'sourceParsedJson').length} fields suggested</span>
      {sourceParse.reviewFields.length > 0 && <span>Complete manually: {sourceParse.reviewFields.join(', ')}</span>}
      {sourceParse.warnings.map(warning => <small key={warning}>{warning}</small>)}
    </div>}
    {sourceUploadProgress > 0 && <small>Securing source document: {sourceUploadProgress}%</small>}
  </section>
  const sourceAttachments = watchedForm.id > 0 && <EntityAttachmentPanel key={`${watchedForm.id}-${attachmentRefresh}`} entityType="RECRUITMENT_REQUISITION"
    entityId={watchedForm.id} clientId={watchedForm.clientId} moduleCode="RECRUITMENT" formCodes={['HIRING_REQUEST']}
    title="Original hiring request / JD" description="Saved source document. Preview or download it here; replacement is handled from the prefill control above." readOnly />

  const embeddedDescription = <RecruitmentJobDescriptionManager
                ref={embeddedJdRef}
                quickPane={focusedEditor ? focusedPane === 'screening' ? 'screening' : 'role' : undefined}
                quickReadOnly={focusedEditor && readOnly}
                onNavigationStateChange={focusedEditor ? updateFocusedJdNavigation : undefined}
                screeningThresholds={focusedEditor ? screeningThresholds : undefined}
                onScreeningThresholdsChange={focusedEditor ? updateFocusedThresholds : undefined}
                onApprovalChanged={focusedEditor ? description => {
                  if (!activeRequest) return
                  const updated = { ...activeRequest, hasLinkedJobDescription: true, latestJobDescriptionVersionId: description.id,
                    latestJobDescriptionVersionNumber: description.versionNumber, jobDescriptionStatus: description.status }
                  setActiveRequest(updated)
                  onChanged?.(updated)
                } : undefined}
                key={`embedded-jd-${watchedForm.id}-${watchedForm.clientId}-${embeddedJdRefreshKey}`}
                embedded
                initialClientId={watchedForm.clientId}
                clientScopeManaged
                initialRequisitionId={watchedForm.id}
                requireSourceAttachment={agenticJd.active}
                onWeightChange={setAtsSkillWeight}
                draftRequest={!watchedForm.id ? { ...blankRequest(watchedForm.clientId), ...form.getFieldsValue(true) } : undefined}
                initialDescription={pendingJdRef.current}
                suspendAutoSave={focusedEditor || saving || Boolean(saveFailure) || Boolean(jdAgentDraft)}
                onDraftChange={description => { pendingJdRef.current = description; persistBrowserDraft() }}
                onSaved={() => { pendingJdRef.current = null; persistBrowserDraft() }}
              />

  return <section className="rfr-manager" data-testid="requisition-manager">
    {!focusedEditor && <>
    {!embedded && <header className="rfr-header">
      <div><span>Recruitment</span><h2>Hiring Requests</h2><p>Raise, review and submit workforce demand without leaving the request register.</p></div>
      <Space wrap>
        {canSeedHiring && <><Button icon={<DownloadOutlined />} onClick={downloadHiringSeedTemplate}>Seed template</Button>
        <Button icon={<UploadOutlined />} onClick={() => setSeedPackOpen(true)}>Import seed pack</Button></>}
        {canCreateHiringRequests(session?.user) && <Button type="primary" icon={<PlusOutlined />} onClick={() => void openNew()} data-testid="new-hiring-request">New hiring request</Button>}
      </Space>
    </header>}

    {recordView !== 'Cards' && <div className={`rfr-toolbar${clientScopeManaged ? ' is-client-scoped' : ''}${!showStatusFilter && clientScopeManaged ? ' is-status-scoped' : ''}`}>
      <Input allowClear prefix={<SearchOutlined />} value={query} onChange={event => setQuery(event.target.value)} placeholder="Search role, RFR or requester" />
      {!clientScopeManaged && <Select allowClear value={clientFilter || undefined} onChange={value => setClientFilter(value || 0)} placeholder="All clients"
        {...clientSelectProps(clients.map(clientChoice))} />}
      {showStatusFilter && <Select allowClear value={statusFilter || undefined} onChange={value => setStatusFilter(value || '')} placeholder="All statuses" options={asOptions(statuses)} />}
    </div>}
      <PageHeaderPortal slot="recruitment-page-controls"><Space className="rfr-toolbar-actions" wrap>
        {canSeedHiring && <Button data-testid="hiring-seed-template" icon={<DownloadOutlined />} onClick={downloadHiringSeedTemplate}>Template</Button>}
        {canSeedHiring && <Button data-testid="hiring-seed-import" icon={<UploadOutlined />} onClick={() => setSeedPackOpen(true)}>Import</Button>}
        <Tooltip title="Refresh register"><Button aria-label="Refresh register" icon={<ReloadOutlined />} onClick={() => void refreshRows()} /></Tooltip>
      </Space></PageHeaderPortal>

    {submissionNotice && <Alert data-testid="requisition-submission-notice" type={submissionNotice.type} showIcon closable message={submissionNotice.text} onClose={() => setSubmissionNotice(null)} />}

    {recordView === 'Cards' ? <RecruitmentRecordList rows={filteredRows} title={row => row.positionTitle || 'Untitled role'} subtitle={row => row.rfrNumber || 'Draft request'}
      exportFileName="hiring-requests" columns={recordColumns.filter(column => column.key !== 'request')} actions={recordActions} cardSummaryColumns={['plan', 'pipelineStage', 'status']}
      filters={[{ key: 'status', label: 'Status', value: row => row.status }, { key: 'department', label: 'Department', value: row => row.department || '' }, { key: 'hiringType', label: 'Hiring type', value: row => row.hiringType || '' }, ...(!clientScopeManaged ? [{ key: 'client', label: 'Client', value: (row: RecruitmentRequisition) => row.clientName || '' }] : [])]}
      quickFilters={statuses.map(status => ({ key: status, label: status, tone: status === 'Approved' ? 'green' : status === 'Rejected' ? 'red' : 'purple', matches: (row: RecruitmentRequisition) => row.status === status }))}
      emptyText="No hiring requests match the selected filters." />
      : <DataTable<RecruitmentRequisition> fillHeight rows={filteredRows} loading={loading} hideSearch exportFileName="hiring-requests" columns={recordColumns} actions={recordActions} emptyText="No hiring requests match the selected filters." />}
    </>}

    <RequestDrawer className={focusedEditor ? 'recruitment-q-hiring-request-drawer' : 'rfr-dialog'} open={dialogOpen}
      width={focusedEditor ? 'min(880px, 100vw)' : 'min(1120px, 96vw)'} destroyOnClose={false}
      onClose={closeRequestEditor} eyebrow={focusedEditor ? 'Hiring Needs' : 'Hiring request'}
      title={focusedEditor ? focusedPane ? focusedPaneTitles[focusedPane] : readOnly ? 'Hiring need' : 'Edit hiring need' : readOnly ? 'Request details' : approvedEdit ? 'Edit approved request' : watchedForm.id ? 'Edit draft' : 'New hiring request'}
      description={focusedEditor
        ? [focusedRequest?.positionTitle, focusedRequest?.rfrNumber].filter(Boolean).join(' · ')
        : readOnly ? activeRequest?.status === 'Pending Approval' ? 'Review the submitted demand and its current approval ownership.' : 'Review the approved demand and its hiring context.' : 'Capture the essential demand first; advanced role and approval context is available below.'}
      extra={focusedEditor ? undefined : drawerOptions}
      footer={<div className={focusedEditor ? 'recruitment-q-editor-footer' : 'rfr-dialog-actions'}>
        {!readOnly && !approvedEdit && <span className={`rfr-autosave-status is-${autoSaveState}`} data-testid="hiring-request-autosave-status">{autoSaveLabel(autoSaveState, autoSavedAt)}</span>}
        <div className="rfr-dialog-action-buttons">
        {focusedEditor && focusedPane
          ? <Button icon={<ArrowLeftOutlined />} onClick={() => setFocusedPane(null)}>Back to hiring need</Button>
          : <Button disabled={saving || sourceParsing} onClick={closeRequestEditor}>Close</Button>}
        {!focusedEditor && !readOnly && !approvedEdit && <Popconfirm title="Clear this browser draft and start a new request?" description="Browser-only changes will be removed. An existing submitted or server-saved record is not deleted." onConfirm={() => openNew(true)}><Button disabled={saving || sourceParsing} data-testid="clear-hiring-request-draft">Clear draft / New</Button></Popconfirm>}
        {focusedEditor && !readOnly && <Button type="primary" icon={<SaveOutlined />} loading={saving}
          disabled={editorBusy || sourcePrefillLoading || !textLimits.length || requesterUnresolved || !focusedDirty}
          onClick={() => void saveRequest(false)} data-testid="save-focused-requisition">Save changes</Button>}
        {!focusedEditor && !readOnly && !approvedEdit && <Button icon={<SaveOutlined />} loading={saving} disabled={sourceParsing || sourcePrefillLoading || !textLimits.length || requesterUnresolved} onClick={() => void saveRequest(false)} data-testid="save-draft-open-jd">Save draft</Button>}
        {!focusedEditor && !readOnly && (approvedEdit
          ? <Button type="primary" icon={<SaveOutlined />} loading={saving} onClick={() => void saveRequest(false)} data-testid="update-approved-requisition">Update approved request</Button>
          : <><Button icon={<EyeOutlined />} disabled={saving || sourceParsing || sourcePrefillLoading || !textLimits.length || !canReviewWorkOrder || requesterUnresolved} loading={reviewLoading} onClick={() => void openSubmissionReview()} data-testid="review-work-order">Review Work Order</Button><Button type="primary" icon={<SendOutlined />} loading={saving} disabled={requesterUnresolved} onClick={() => void saveRequest(true)} data-testid="save-submit-requisition" data-mail-event="RFR.SUBMIT" data-mail-resource-type="RecruitmentRequisition" data-mail-client-id={watchedForm.clientId} data-mail-action-label="Save and submit hiring request">Save & submit</Button></>)}
        </div>
      </div>}>
      {readOnly && activeRequest?.status === 'Pending Approval' && <Alert
        className="rfr-approval-banner"
        type="info"
        showIcon
        message={`Pending at ${activeRequest.pendingApproverName || 'approver assignment'}`}
        description={activeRequest.approvalStageName ? `Current approval stage: ${activeRequest.approvalStageName}` : 'The configured workflow is resolving the current approval stage.'}
      />}
      {sourcePrefillWarning && <Alert className="rfr-source-warning" type="warning" showIcon message="Source record needs attention" description={sourcePrefillWarning} />}
      <Spin spinning={sourcePrefillLoading} tip="Loading the linked work order...">
      {focusedEditor && <div ref={focusedPaneTop} />}
      {focusedEditor && focusedLimitsError && <Alert showIcon type="warning" message={focusedLimitsError}
        action={<Button size="small" onClick={() => setFocusedLimitsRetry(value => value + 1)}>Retry</Button>} />}
      <div ref={saveFeedbackRef}>{saveError && <Alert type="error" showIcon message={saveFailure?.title || 'Hiring request needs attention'} description={<><p>{saveError}</p>{saveFailure?.diagnostics && <small style={{ overflowWrap: 'anywhere' }}>{saveFailure.diagnostics}</small>}</>} data-testid="hiring-request-save-error" style={{ marginBottom: 12 }} />}</div>
      {focusedEditor && <>
        {!focusedPane && <div className="recruitment-q-editor-meta">
          <Tag color={(activeRequest || focusedRequest)?.status === 'Approved' ? 'green' : 'purple'}>{(activeRequest || focusedRequest)?.status || 'Draft'}</Tag>
          {focusedRequest?.clientName && <Tag>{focusedRequest.clientName}</Tag>}
          {readOnly && activeRequest?.status !== 'Pending Approval' && <span>Editing is unavailable for this status or role.</span>}
        </div>}
        <RecruitmentQEditIssues issues={focusedIssues} />
        {focusedFailure?.stage.startsWith('source-') && sourceFile && activeRequest && <Button loading={saving} onClick={() => void retryRequestSource()}>Retry source upload</Button>}
      </>}
      {!focusedEditor && sourcePicker}
      {textErrors.length > 0 && (!focusedEditor || !textLimits.length) && <Alert type="warning" showIcon data-testid="requisition-text-errors" message="Review field lengths before saving" description={<div>{textErrors.map(error => <div key={error}>{error}</div>)}{!focusedEditor && <Button type="link" onClick={() => setAdvancedOpen(['advanced'])}>Show fields to correct</Button>}</div>} />}
      <Form form={form} name={focusedEditor ? 'recruitment-q-hiring-need' : undefined} layout="vertical" disabled={readOnly || sourcePrefillLoading || focusedEditor && saving} requiredMark className={focusedEditor ? 'recruitment-q-hiring-request-form' : 'rfr-form'} onValuesChange={(changed: Partial<SaveRecruitmentRequisition>, values: SaveRecruitmentRequisition) => {
        if (focusedEditor) {
          setFocusedDirty(true)
          const changedLabels = Object.keys(changed).map(field => focusedHiringLabels[field as FocusedHiringField] || field)
          setFocusedIssues(issues => issues.filter(issue => !changedLabels.includes(issue.label)))
        }
        checkTextLengths(values)
        setWatchedForm({ id: values.id || 0, clientId: values.clientId || 0, isReplacement: Boolean(values.isReplacement), budgetAvailable: Boolean(values.budgetAvailable) })
        if (Object.prototype.hasOwnProperty.call(changed, 'targetJoiningDate')) targetJoiningManual.current = true
        if (Object.prototype.hasOwnProperty.call(changed, 'clientId') || Object.prototype.hasOwnProperty.call(changed, 'requestDate')) {
          targetJoiningManual.current = false
          form.setFieldValue('targetJoiningDate', null)
          void applyPipelineTarget(Number(values.clientId || 0), values.requestDate, true)
        }
        if (Object.prototype.hasOwnProperty.call(changed, 'clientId')) {
          if (pendingJdRef.current?.clientId && pendingJdRef.current.clientId !== values.clientId) pendingJdRef.current = null
          applyDraft({ ...values, workOrderReview: undefined })
        }
        scheduleAutoSave(form.getFieldsValue(true))
      }}>
        <Form.Item name="id" hidden><InputNumber /></Form.Item>
        <Form.Item name="branchId" hidden><InputNumber /></Form.Item>
        <Form.Item name="sourceParsedJson" hidden><Input /></Form.Item>
        {focusedEditor ? <>
          <section className="recruitment-q-hiring-stage" hidden={Boolean(focusedPane)}>
          <div className="recruitment-q-hiring-compact-fields">
            {compactField('positionTitle', displayHiringValue('positionTitle'), positionTitleFields, true)}
            {compactField('department', displayHiringValue('department'), departmentFields)}
            {compactField('jobLocation', displayHiringValue('jobLocation'), jobLocationFields)}
            <div className="recruitment-q-hiring-openings">
              {compactField('numberOfOpenings', openings, numberOfOpeningsFields)}
              {!readOnly && <div className="recruitment-q-hiring-opening-stepper">
                <Button icon={<MinusOutlined />} aria-label="Remove an opening" disabled={openings <= 1 || saving} onClick={() => changeOpenings(-1)} />
                <Button icon={<PlusOutlined />} aria-label="Add an opening" disabled={openings >= 999 || saving} onClick={() => changeOpenings(1)} />
              </div>}
            </div>
            {compactField('salary', salarySummary, <div className="recruitment-q-hiring-compact-fields">{salaryFields}</div>)}
            {compactField('targetJoiningDate', displayHiringValue('targetJoiningDate'), targetJoiningDateFields)}
            <RecruitmentQEditField label="Requested by" value={activeRequest?.requestedByName || focusedRequest?.requestedByName} disabled>{null}</RecruitmentQEditField>
          </div>
          <nav className="recruitment-q-hiring-panes" aria-label="Hiring need details">
            {focusedPanelButton('role', 'Job description', <FileTextOutlined />,
              activeRequest?.sourceType === 'Quick Recruitment' && activeRequest.businessJustification?.trim() && activeRequest.jobDescriptionStatus === 'Not Started'
                ? 'Draft ready to review' : activeRequest?.jobDescriptionStatus)}
            {focusedPanelButton('screening', 'Screening', <SlidersOutlined />, atsSkillWeight > 0 ? Math.round(atsSkillWeight) + '% skill weight' : undefined)}
            {focusedPanelButton('settings', 'Request options', <SettingOutlined />, budgetAvailable ? 'Budget approval' : replacementHiring ? 'Replacement' : undefined)}
            {focusedPanelButton('source', 'Source files', <FilePdfOutlined />, sourceFile?.name || sourceDocumentName)}
          </nav>
          </section>
          <section className="recruitment-q-hiring-stage" hidden={focusedPane !== 'settings'}>
            <div className="recruitment-q-hiring-editor-sections">
              <HiringFieldGroup focused title="Hiring plan">{clientFields}{requestDateFields}{hiringPlanFields}</HiringFieldGroup>
              <HiringFieldGroup focused title="Replacement and budget">{conditionalHiringFields}</HiringFieldGroup>
              <div className="recruitment-q-hiring-work-order">
                <strong>Work Order</strong>
                <span>{liveValues?.workOrderReview?.workOrderNumber || (liveValues?.workOrderId ? ['Linked Work Order #' + liveValues.workOrderId, liveValues.workOrderLineNumber ? 'line ' + liveValues.workOrderLineNumber : null].filter(Boolean).join(' · ') : 'Linked when you save')}</span>
                {!liveValues?.workOrderId && canReviewWorkOrder && !readOnly && <Button icon={<EyeOutlined />} loading={reviewLoading} onClick={() => void openSubmissionReview()}>Review Work Order</Button>}
              </div>
              <details className="recruitment-q-hiring-optional" open={advancedOpen.includes('advanced')}
                onToggle={event => setAdvancedOpen(event.currentTarget.open ? ['advanced'] : [])}>
                <summary>Other request details</summary>{advancedFields}
              </details>
            </div>
          </section>
        </> : <>
        <section className={focusedEditor ? 'recruitment-q-hiring-editor-sections' : 'rfr-form-section'}>
          {!focusedEditor && <header className="rfr-form-section-head"><div><b>Request essentials</b><span>Hiring ownership, demand and target details</span></div><Tag color={watchedForm.id ? 'blue' : 'purple'}>{watchedForm.id ? 'Existing request' : 'New request'}</Tag></header>}
          <div className="rfr-essential-grid">
          <HiringFieldGroup focused={false} title="Hiring team">
          {clientFields}
        </HiringFieldGroup>
          <HiringFieldGroup focused={focusedEditor} title="Role and headcount">
          {requestDateFields}
          {positionTitleFields}
          {departmentFields}
          {numberOfOpeningsFields}
          </HiringFieldGroup>
          <HiringFieldGroup focused={focusedEditor} title="Hiring plan">
          {hiringPlanFields}
          {jobLocationFields}
          {targetJoiningDateFields}
          </HiringFieldGroup>
        </div>

        <HiringFieldGroup focused={focusedEditor} title="Replacement and budget">
        {conditionalHiringFields}
        </HiringFieldGroup>
        </section>

        <Collapse ghost className={focusedEditor ? 'recruitment-q-hiring-editor-collapse' : 'rfr-advanced'} activeKey={advancedOpen} onChange={keys => setAdvancedOpen(Array.isArray(keys) ? keys : [keys])}>
          <Collapse.Panel key="advanced" forceRender header={focusedEditor ? 'Requirements, compensation and references' : 'Advanced role, skills and approval context'}>{advancedFields}</Collapse.Panel>
        </Collapse>

        </>}
      </Form>
      {focusedEditor ? <>
        <section className="recruitment-q-hiring-stage" hidden={focusedPane !== 'role' && focusedPane !== 'screening'}>
          {(focusedJdOpened || focusedPane === 'role' || focusedPane === 'screening') && embeddedDescription}
        </section>
        {focusedPane === 'source' && <section className="recruitment-q-hiring-stage recruitment-q-hiring-editor-sections" aria-label="Source files">
          {sourcePicker}
          <RecruitmentQSourceFiles key={watchedForm.id + ':' + attachmentRefresh} requestId={watchedForm.id}
            sourceReference={sourceDocumentName} />
        </section>}
      </> : <>
        {!readOnly && <Collapse ghost className="rfr-advanced rfr-jd-workspace" activeKey={jdOpen} onChange={keys => setJdOpen(Array.isArray(keys) ? keys : [keys])}>
          <Collapse.Panel key="job-description" forceRender header="Job description & ATS screening">{embeddedDescription}</Collapse.Panel>
        </Collapse>}
        {sourceAttachments}
      </>}
      </Spin>
    </RequestDrawer>

    {jdAgentDraft && <RecruitmentJobDescriptionAgent open clientId={Number(jdAgentDraft.request.clientId)} clientName={clients.find(row => row.id === jdAgentDraft.request.clientId)?.name || 'Client'} initialDraft={jdAgentDraft}
      onClose={() => setJdAgentDraft(null)}
      onSave={async (request, description, source) => {
        if (request.clientId !== form.getFieldValue('clientId')) return undefined
        if (source) { sourceFileRef.current = source; setSourceFile(source); setSourceUploadProgress(0) }
        return saveRequest(false, request, description)
      }}
      onSaved={requestId => {
        void refreshRows(false).then(result => {
          if (result.ok && form.getFieldValue('id') !== requestId) {
            const row = result.data.find(item => item.id === requestId)
            if (row) openRequest(row)
          }
        })
      }} />}

    <Modal open={Boolean(agenticApprovalRequest)} width="min(1180px, 96vw)" destroyOnClose title="Review JD and approval route"
      onCancel={() => { setAgenticApprovalRequest(null); agenticJdApproval.cancel() }} footer={<Button onClick={() => {
        const description = agenticApprovalJdRef.current?.getCurrentDescription()
        if (!description?.id || description.status !== 'Approved') {
          message.info('Use the JD approval controls above. A pending workflow still needs its assigned approver.')
          return
        }
        setAgenticApprovalRequest(null)
        agenticJdApproval.complete('Reviewed the existing approved JD.', { requisitionId: description.requisitionId, jobDescriptionId: description.id,
          ...(agenticApprovalRequest?.openPositionId ? { positionId: agenticApprovalRequest.openPositionId } : {}) })
      }}>Use reviewed approved JD</Button>}>
      {agenticApprovalRequest && <RecruitmentJobDescriptionManager key={`agentic-approval-${agenticApprovalRequest.id}`}
        ref={agenticApprovalJdRef}
        initialClientId={agenticApprovalRequest.clientId} clientScopeManaged initialRequisitionId={agenticApprovalRequest.id}
        onApprovalChanged={description => {
          setAgenticApprovalRequest(null)
          agenticJdApproval.complete(description.status === 'Approved' ? 'JD approved using the existing approval route.' : `JD submitted (${description.status}). Wait for the assigned workflow approval before publishing.`, {
            requisitionId: description.requisitionId, jobDescriptionId: description.id,
            ...(agenticApprovalRequest.openPositionId ? { positionId: agenticApprovalRequest.openPositionId } : {}),
          }, { suggestNext: description.status === 'Approved' })
          void refreshRows()
        }} />}
    </Modal>

    <Modal title={jdHistoryRequest ? 'JD versions - ' + jdHistoryRequest.rfrNumber : 'JD versions'}
      open={Boolean(jdHistoryRequest)} width="min(720px, 96vw)" destroyOnClose
      onCancel={() => setJdHistoryRequest(null)} footer={<Button onClick={() => setJdHistoryRequest(null)}>Done</Button>}>
      {jdHistoryRequest && <RecruitmentJobDescriptionManager key={jdHistoryRequest.id} embedded historyOnly
        initialClientId={jdHistoryRequest.clientId} clientScopeManaged initialRequisitionId={jdHistoryRequest.id}
        onDeleted={() => { void refreshRows(); setEmbeddedJdRefreshKey(value => value + 1) }} />}
    </Modal>

    <Modal
      className={focusedEditor ? 'rfr-final-review recruitment-q-modal' : 'rfr-final-review'}
      open={Boolean(reviewDraft)}
      width="min(720px, 96vw)"
      title="Review Work Order"
      closable={!saving}
      maskClosable={!saving}
      onCancel={() => !saving && setReviewDraft(null)}
      footer={<Space wrap>
        <Button disabled={saving} onClick={() => setReviewDraft(null)}>Back to editor</Button>
        <Button icon={<SaveOutlined />} disabled={saving} onClick={keepReviewedChanges}>Save browser draft</Button>
        <Button type="primary" icon={<SendOutlined />} loading={saving} onClick={() => void submitReviewedRequest()}>Submit request</Button>
      </Space>}
    >
      {reviewDraft?.workOrderReview && <>
        <Alert type="info" showIcon message={reviewDraft.workOrderId ? 'Review linked work order' : 'Review automatic work order'}
          description={reviewDraft.workOrderId ? 'These changes update the linked work order when you save the request.' : 'No database row has been created. This work order will be created and linked when you save the request.'} />
        <Form layout="vertical" disabled={saving}>
          <RecruitmentWorkOrderFields value={reviewDraft.workOrderReview} clients={clients} clientDisabled automaticNumber={!reviewDraft.workOrderId}
            onChange={patch => setReviewDraft({ ...reviewDraft, workOrderReview: { ...reviewDraft.workOrderReview!, ...patch } })} />
        </Form>
      </>}
    </Modal>

    <Modal
      open={!!submitDraft}
      title="Submit this hiring request?"
      okText="Submit request"
      cancelText="Keep as draft"
      confirmLoading={submitting}
      closable={!submitting}
      maskClosable={!submitting}
      onCancel={() => { if (!submitting) { setSubmitDraft(null); agenticHiringReview.cancel() } }}
      onOk={() => void submitSelectedRequest()}
    >
      <p><strong>{submitDraft?.rfrNumber}</strong> will move to the configured approval workflow.</p>
      <p>The pending approver and approval stage will be shown in the request status after submission.</p>
      {submissionNotice?.type === 'error' && <Alert type="error" showIcon message={submissionNotice.text} />}
    </Modal>

    <RecruitmentSeedPackModal open={seedPackOpen} mode="hiring" onClose={() => setSeedPackOpen(false)} onImported={() => { void refreshRows() }} />
  </section>
}

function jobDescriptionActionLabel(status?: string) {
  const value = String(status || 'Not Started').toLowerCase()
  if (value === 'draft' || value === 'sent back') return 'Open draft JD'
  if (value === 'pending approval') return 'View pending JD'
  if (value === 'approved') return 'View approved JD'
  if (value === 'published' || value === 'retired') return 'View JD'
  return 'Prepare JD'
}

function focusedScreeningMetadata(value?: string) {
  if (!value) return null
  try {
    const data = JSON.parse(value) as { quickRecruitment?: { rejectScore?: number; passScore?: number } }
    const scores = data?.quickRecruitment
    if (typeof scores?.rejectScore !== 'number' || typeof scores.passScore !== 'number'
      || scores.rejectScore < 0 || scores.passScore > 100 || scores.rejectScore >= scores.passScore) return null
    return { ...data, quickRecruitment: { ...scores, rejectScore: scores.rejectScore, passScore: scores.passScore } }
  } catch { return null }
}

function withFocusedScreeningMetadata(parsed: string, saved: string) {
  const metadata = focusedScreeningMetadata(saved)
  if (!metadata) return parsed
  try {
    const result = JSON.parse(parsed || '{}')
    return JSON.stringify({ ...result, quickRecruitment: metadata.quickRecruitment })
  } catch { return saved }
}

function submissionSuccess(row: RecruitmentRequisition) {
  if (row.status === 'Approved') return 'Hiring request approved automatically; vacancy created.'
  const owner = row.pendingApproverName ? ` Pending with ${row.pendingApproverName}.` : ''
  const stage = row.approvalStageName ? ` Stage: ${row.approvalStageName}.` : ''
  return `Hiring request submitted for approval.${owner}${stage}`
}

function NegotiationSlaInput({ value, onChange }: { value?: number | null; onChange?: (value: number | null) => void }) {
  return <Space direction="vertical">
    <Switch checked={Number(value) > 0} onChange={enabled => onChange?.(enabled ? 1440 : 0)} checkedChildren="Extend" unCheckedChildren="Off" aria-label="Extend pipeline SLA on this negotiation" />
    <span>Extend pipeline SLA on this negotiation</span>
    {Number(value) > 0 && <InputNumber addonAfter="days" min={0.01} max={365} precision={2} value={Number(value) / 1440} onChange={days => onChange?.(Math.max(1, Math.round(Number(days || 0) * 1440)))} />}
    <small>{value == null ? 'Existing pipeline rule applies. Set an explicit override here if needed.' : 'Applied once per offer when negotiation starts; existing deadlines are not changed by editing this field.'}</small>
    {value != null && <Button size="small" type="link" onClick={() => onChange?.(null)}>Use pipeline rule</Button>}
  </Space>
}

function autoSaveLabel(state: AutoSaveState, savedAt: Date | null) {
  if (state === 'local') return `Browser draft saved${savedAt ? ` · ${savedAt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}` : ''}`
  return 'Changes stay in this browser until saved or submitted'
}

export function blankRequest(clientId: number): SaveRecruitmentRequisition {
  return {
    id: 0, requestDate: today(), requesterUserId: null, requestedByEmployeeId: null, clientId: clientId || undefined, workOrderId: null, workOrderLineNumber: null, branchId: 0, businessUnit: '', department: '', costCenter: '', positionTitle: '',
    positionCategory: '', employmentType: 'Contractual', hiringType: '', numberOfOpenings: 1, isReplacement: false,
    replacementEmployeeId: null, targetJoiningDate: null, jobLocation: '', workMode: 'Office', project: '', budgetAvailable: false,
    budgetAmount: null, hiringPriority: 'High', businessJustification: '', reasonForHiring: '', experienceRange: '', qualification: '',
    requiredSkills: '', preferredSkills: '', certifications: '', languages: 'English', salaryMin: 0, salaryMax: 0, currency: 'INR', benefits: 'As per company norms',
    externalPositionCode: '', sourceType: '', sourceReference: '', sourceDocumentName: '', sourceDocumentDate: null,
    sourceAuthority: '', externalApprovalStatus: '', ctcFlexibilityPercent: null, negotiationSlaExtensionMinutes: null, sourceNotes: '', sourceParsedJson: '',
  }
}

export async function publishedCumulativeSlaDays(clientId: number) {
  try {
    const definitions = (await getRecruitmentPipelines(clientId)).filter(row => row.isActive)
    const groups = await Promise.all(definitions.map(async definition => ({ definition, versions: await getRecruitmentPipelineVersions(definition.id) })))
    const minutes = groups.flatMap(({ definition, versions }) => versions
      .filter(version => version.status === 'Published'
        && version.slaMode === 'CumulativeFromAnchor'
        && ['Position', 'Hybrid'].includes(version.scopeType ?? 'Application')
        && (!definition.currentPublishedVersionId || definition.currentPublishedVersionId === version.id))
      .map(version => Number(version.overallSlaMinutes || 0)))
      .filter(value => value > 0)
    return minutes.length ? Math.ceil(Math.max(...minutes) / 1440) : null
  } catch { return null }
}

export function addDays(value: string, days: number) {
  const [year, month, day] = value.slice(0, 10).split('-').map(Number)
  if (!year || !month || !day) return null
  const date = new Date(Date.UTC(year, month - 1, day))
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

async function fetchWorkspace() {
  const [dropRows, locationRows, employeeRows, hiringTypes, positionCategories, experienceRanges, priorities, fieldLimits] = await Promise.all([
    getDropdowns(), getWorkLocations(), getEmployees(),
    getRecruitmentMasterOptions('Hiring Type'), getRecruitmentMasterOptions('Position Category'),
    getRecruitmentMasterOptions('Experience Range'), getRecruitmentMasterOptions('Assignment Priority'),
    getJson<RequisitionTextLimit[]>('/api/recruitment/requisitions/field-limits', []),
  ])
  return { dropRows, locationRows, employeeRows, hiringTypes, positionCategories, experienceRanges, priorities, fieldLimits }
}

export function fromRow(row: RecruitmentRequisition): SaveRecruitmentRequisition {
  return {
    id: row.id, requestDate: row.requestDate?.slice(0, 10) || today(), requesterUserId: row.requesterUserId, requestedByEmployeeId: row.requestedByEmployeeId, clientId: row.clientId, workOrderId: row.workOrderId ?? null, workOrderLineNumber: row.workOrderLineNumber ?? null, branchId: row.branchId || 0, businessUnit: row.businessUnit || '', department: row.department || '',
    costCenter: row.costCenter || '', positionTitle: row.positionTitle || '', positionCategory: row.positionCategory || '',
    employmentType: row.employmentType || '', hiringType: row.hiringType || '', numberOfOpenings: row.numberOfOpenings || 1,
    isReplacement: row.isReplacement, replacementEmployeeId: row.replacementEmployeeId ?? null,
    targetJoiningDate: row.targetJoiningDate?.slice(0, 10) || null, jobLocation: row.jobLocation || '', workMode: row.workMode || 'Office',
    project: row.project || '', budgetAvailable: row.budgetAvailable, budgetAmount: Number(row.budgetAmount || 0),
    budgetApproverUserId: row.budgetApproverUserId, budgetApprovalStatus: row.budgetApprovalStatus,
    hiringPriority: row.hiringPriority || 'Normal', businessJustification: row.businessJustification || '', reasonForHiring: row.reasonForHiring || '',
    experienceRange: row.experienceRange || '', qualification: row.qualification || '', requiredSkills: row.requiredSkills || '',
    preferredSkills: row.preferredSkills || '', certifications: row.certifications || '', languages: row.languages || '',
    salaryMin: Number(row.salaryMin || 0), salaryMax: Number(row.salaryMax || 0), currency: row.currency || 'INR', benefits: row.benefits || '',
    externalPositionCode: row.externalPositionCode || '', sourceType: row.sourceType || '', sourceReference: row.sourceReference || '',
    sourceDocumentName: row.sourceDocumentName || '', sourceDocumentDate: row.sourceDocumentDate?.slice(0, 10) || null,
    sourceAuthority: row.sourceAuthority || '', externalApprovalStatus: row.externalApprovalStatus || '',
    ctcFlexibilityPercent: row.ctcFlexibilityPercent == null ? null : Number(row.ctcFlexibilityPercent), negotiationSlaExtensionMinutes: row.negotiationSlaExtensionMinutes ?? null, sourceNotes: row.sourceNotes || '', sourceParsedJson: row.sourceParsedJson || '',
  }
}

export function normalize(row: SaveRecruitmentRequisition): SaveRecruitmentRequisition {
  const clean = (value?: string | null) => String(value || '').trim()
  return {
    ...row, id: Number(row.id || 0), requesterUserId: Number(row.requesterUserId || 0) || null, requestedByEmployeeId: row.id ? Number(row.requestedByEmployeeId || 0) || null : null, clientId: Number(row.clientId || 0) || undefined, workOrderId: Number(row.workOrderId || 0) || null, workOrderLineNumber: Number(row.workOrderLineNumber || 0) || null, branchId: Number(row.branchId || 0),
    positionTitle: clean(row.positionTitle), department: clean(row.department), businessUnit: clean(row.businessUnit), costCenter: clean(row.costCenter),
    positionCategory: clean(row.positionCategory), employmentType: clean(row.employmentType), hiringType: clean(row.hiringType),
    numberOfOpenings: Number(row.numberOfOpenings || 1), replacementEmployeeId: row.isReplacement ? Number(row.replacementEmployeeId || 0) || null : null,
    targetJoiningDate: row.targetJoiningDate || null, jobLocation: clean(row.jobLocation), workMode: clean(row.workMode) || 'Office', project: clean(row.project),
    budgetAmount: row.budgetAvailable ? Number(row.budgetAmount || 0) : 0, hiringPriority: clean(row.hiringPriority) || 'High',
    businessJustification: clean(row.businessJustification), reasonForHiring: clean(row.reasonForHiring), experienceRange: clean(row.experienceRange),
    qualification: clean(row.qualification), requiredSkills: clean(row.requiredSkills), preferredSkills: clean(row.preferredSkills),
    certifications: clean(row.certifications), languages: clean(row.languages), salaryMin: Number(row.salaryMin || 0), salaryMax: Number(row.salaryMax || 0),
    currency: clean(row.currency) || 'INR', benefits: clean(row.benefits),
    sourceParsedJson: clean(row.sourceParsedJson),
    workOrderReview: row.workOrderReview ? { ...row.workOrderReview, workOrderNumber: clean(row.workOrderReview.workOrderNumber),
      receivedAtUtc: new Date(row.workOrderReview.receivedAtUtc).toISOString() } : undefined,
  }
}

function matchMaster(value: string, options: string[]) {
  const needle = String(value || '').trim().toLowerCase()
  if (!needle) return ''
  return options.find(option => option.trim().toLowerCase() === needle)
    || options.find(option => option.toLowerCase().includes(needle) || needle.includes(option.toLowerCase()))
    || ''
}

function matchExperienceMaster(value: string, options: string[]) {
  const exact = matchMaster(value, options)
  if (exact) return exact
  const raw = String(value || '').trim()
  const years = Number(raw.match(/\d+/)?.[0] || 0)
  if (!years) return raw
  return options.find(option => {
    const numbers = (option.match(/\d+/g) || []).map(Number)
    return numbers.length >= 2 ? years >= numbers[0] && years <= numbers[1] : numbers.length === 1 && years >= numbers[0]
  }) || raw
}

function unique(values: (string | undefined | null)[]) { return [...new Set(values.map(value => String(value || '').trim()).filter(Boolean))] }
function asOptions(values: string[]) { return values.map(value => ({ value, label: value })) }
function displayDate(value: string) { const date = new Date(value); return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) }
function money(value: number, currency = 'INR') { try { return new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: 0 }).format(Number(value || 0)) } catch { return `${currency} ${Number(value || 0).toLocaleString('en-IN')}` } }
function today() { const date = new Date(); date.setMinutes(date.getMinutes() - date.getTimezoneOffset()); return date.toISOString().slice(0, 10) }
function statusColor(status: string) {
  if (status === 'Approved') return 'green'
  if (status === 'Pending Approval') return 'blue'
  if (status === 'Rejected') return 'red'
  if (status === 'Sent Back') return 'orange'
  if (status === 'Withdrawn') return 'default'
  return 'gold'
}

function requestStageLabel(status: string) {
  if (status === 'Pending Approval') return 'Approval pending'
  if (status === 'Sent Back') return 'Request sent back'
  if (status === 'Approved') return 'Vacancy pending'
  if (status === 'Rejected') return 'Request rejected'
  if (status === 'Withdrawn') return 'Request withdrawn'
  return 'Request draft'
}

function manualSourceReview(file: File, draft: SaveRecruitmentRequisition, error: string): RecruitmentRequestDocumentParseResult {
  return {
    status: 'NeedsReview',
    parserName: 'Manual fallback',
    parserVersion: '1.0',
    originalFileName: file.name,
    draft,
    detectedFields: ['sourceType', 'sourceDocumentName', 'externalApprovalStatus'],
    reviewFields: ['Role / position', 'Department', 'Openings'],
    warnings: [error || 'Readable text was not found.', 'The original document will be secured with the hiring request when you save or submit. Continue manually; nothing was saved automatically.'],
  }
}

function localDateTime(value: string) {
  const date = new Date(/[zZ]$|[+-]\d\d:\d\d$/.test(value) ? value : value + 'Z')
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
