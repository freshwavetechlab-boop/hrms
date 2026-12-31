import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Alert, Button, Dropdown, Input, message, Modal, Pagination, Popover, Select, Space, Spin } from 'antd'
import { BranchesOutlined, CalendarOutlined, CheckCircleOutlined, ClockCircleOutlined, CopyOutlined, DownOutlined, EditOutlined, FileExcelOutlined,
  ExportOutlined, FileTextOutlined, InfoCircleOutlined, LockOutlined, PlusOutlined, RobotOutlined, RocketOutlined, SearchOutlined, SettingOutlined, StopOutlined, TeamOutlined } from '@ant-design/icons'
import { WorkspaceIcon } from '../../theme/WorkspaceTheme'
import { getJsonResult, postJson } from '../../services/apiClient'
import { currentRecruitmentJobPostings } from '../../services/recruitmentJobVersions'
import { getPublicCareerJobResult, normalizePublicCareerUrl, publishRecruitmentJobPosting } from '../../services/recruitmentOrchestrationService'
import { submitRecruitmentRequisition } from '../../services/recruitmentService'
import type { Client, RecruitmentOpenPosition, RecruitmentRequisition } from '../../types/payroll'
import type { RecruitmentJobPosting, RecruitmentPositionOption } from '../../types/recruitmentOrchestration'
import { apiUtcDate } from '../../utils/apiDateTime'
import { formatPublicJobSalary, formatRecruitmentExperience } from '../../utils/publicJobsBoard'
import { canEditHiringRequest, hasRecruitmentPermission } from '../../utils/requisitionAccess'
import { useAuthSession } from '../AuthGate'
import RecruitmentHiringProgress from '../RecruitmentHiringProgress'
import RecruitmentUnpublishDialog from '../RecruitmentUnpublishDialog'
import { RecruitmentCtcBadge } from '../RecruitmentOfferCtc'
import type { WorkflowTask } from '../WorkflowTasks'
import RecruitmentQFilterLabel, { recruitmentQFilterOptions } from './RecruitmentQFilterLabel'
import RecruitmentQProgressWater from './RecruitmentQProgressWater'
import RecruitmentQRoleEditor from './RecruitmentQRoleEditor'
import RecruitmentQBulkHiring from './RecruitmentQBulkHiring'
import RecruitmentQBulkCandidates from './RecruitmentQBulkCandidates'
import { publishRecruitmentQRole, type RecruitmentQRoleResult } from './recruitmentQRoleService'
import './RecruitmentQHiring.css'

const loadRequisitionEditor = () => import('../RecruitmentRequisitionManager')
const RecruitmentRequisitionEditor = lazy(loadRequisitionEditor)
const RecruitmentJobEditor = lazy(() => import('../RecruitmentJobPostingManager').then(module => ({ default: module.RecruitmentJobPostingEditor })))

type HiringProps = {
  clientId: number
  clientName: string
  clients: readonly Client[]
  view: 'needs' | 'jobs'
  active?: boolean
  canCreate: boolean
  canPublish: boolean
  canViewJobs?: boolean
  canViewCandidates?: boolean
  onOpenCandidates: (positionId: number, jobPostingId?: number) => void
  refreshKey?: number
  createRequested?: number
  onCreateOpened?: () => void
  onChanged: (job?: RecruitmentJobPosting) => void
  onPendingChange?: (status: { dirty: boolean; busy: boolean }) => void
}

const pageSize = 25
type JobCardPosition = RecruitmentPositionOption & Partial<Pick<RecruitmentOpenPosition, 'approvedPositions' | 'filledPositions' | 'requiredSkills' | 'cancelledPositions' | 'onHoldPositions'>>
type JobCardPosting = RecruitmentJobPosting & { jobLocation?: string }
const money = (value: number, currency?: string) => new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2,
  ...(currency && /^[A-Z]{3}$/.test(currency) ? { style: 'currency', currency } : { style: 'currency', currency: 'INR' }),
}).format(value)

const dateFormatter = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
const postingDateFormatter = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })

function factDate(value?: string | null, fallback = '—') {
  if (!value) return fallback
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? dateFormatter.format(date) : fallback
}

function postingDate(value: string, end = false) {
  const date = apiUtcDate(value)
  return Number.isFinite(date.getTime()) ? postingDateFormatter.format(end ? date.getTime() - 1 : date) : '—'
}

const requestStages: Record<string, string> = {
  'Pending Approval': 'Approval pending', 'Sent Back': 'Request sent back', Approved: 'Vacancy pending',
  Rejected: 'Request rejected', Withdrawn: 'Request withdrawn',
}

function requestProgress(status: string): { percent: number; tone: 'violet' | 'amber' | 'green' | 'red' } | undefined {
  switch (status) {
    case 'Draft': return { percent: 25, tone: 'violet' }
    case 'Sent Back': return { percent: 40, tone: 'amber' }
    case 'Pending Approval': return { percent: 55, tone: 'amber' }
    case 'Approved': return { percent: 100, tone: 'green' }
    case 'Rejected':
    case 'Withdrawn': return { percent: 100, tone: 'red' }
  }
}

function workModeLabel(value?: string) {
  const mode = value?.trim()
  const key = mode?.toLowerCase().replace(/[\s_-]+/g, '')
  if (key === 'office' || key === 'onsite' || key === 'workfromoffice') return 'On-site'
  if (key === 'remote' || key === 'workfromhome') return 'Remote'
  if (key === 'hybrid') return 'Hybrid'
  return mode || 'Not specified'
}

function CardFact({ label, children, emphasized = false, detail }: { label: string; children: ReactNode; emphasized?: boolean; detail?: ReactNode }) {
  return <div className={`recruitment-q-hiring-fact${emphasized ? ' is-emphasized' : ''}`}><dt>{label}</dt><dd>{detail
    ? <Popover title={label} content={detail} trigger="click">
      <button className="recruitment-q-hiring-fact-button" type="button" aria-label={`${label} details`}>{children}<InfoCircleOutlined /></button>
    </Popover> : children}</dd></div>
}

function HiringPillDetails({ label, tone = '', title, detail }: { label: ReactNode; tone?: string; title: string; detail: ReactNode }) {
  return <Popover title={title} content={detail} trigger="click">
    <button type="button" className={`recruitment-q-hiring-pill recruitment-q-press ${tone}`} aria-label={`${title} details`}>{label}<InfoCircleOutlined /></button>
  </Popover>
}

const workflowDecisions = ['Approved', 'Sent Back', 'Rejected'] as const
type WorkflowDecision = (typeof workflowDecisions)[number]
const workflowDecisionLabels: Record<WorkflowDecision, string> = { Approved: 'Approve', 'Sent Back': 'Send back', Rejected: 'Reject' }

function HiringStatusDialog({ row, mode, onClose, onChanged, onPendingChange }: {
  row: RecruitmentRequisition; mode: 'submit' | 'approval'; onClose: () => void; onChanged: (row?: RecruitmentRequisition) => void;
  onPendingChange?: HiringProps['onPendingChange']
}) {
  const [task, setTask] = useState<WorkflowTask>()
  const [loading, setLoading] = useState(mode === 'approval')
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState('')
  const [decision, setDecision] = useState<WorkflowDecision>()
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)

  useEffect(() => {
    if (mode !== 'approval') return
    const controller = new AbortController()
    setLoading(true)
    setTask(undefined)
    setLoadError('')
    void getJsonResult<WorkflowTask[]>('/api/workflows/tasks/pending', [], { signal: controller.signal, loader: false, toast: false }).then(result => {
      if (controller.signal.aborted) return
      if (result.ok) setTask(result.data.find(item => row.workflowInstanceId && item.instanceId === row.workflowInstanceId
        && item.resourceType === 'RecruitmentRequisition' && item.resourceId === String(row.id) && (!item.clientId || item.clientId === row.clientId)))
      else setLoadError(result.error || 'Could not check the assigned approval task.')
      setLoading(false)
    })
    return () => controller.abort()
  }, [attempt, mode, row.clientId, row.id, row.workflowInstanceId])

  async function applyStatus() {
    if (inFlight.current || mode === 'approval' && (!task || !decision)) return
    inFlight.current = true
    setBusy(true)
    setError('')
    onPendingChange?.({ dirty: false, busy: true })
    try {
      if (mode === 'submit') {
        const result = await submitRecruitmentRequisition(row.id)
        if (!result.ok || !result.data) throw new Error(result.error || 'Could not submit this hiring need.')
        onChanged(result.data)
        void message.success(result.data.status === 'Approved' ? 'Hiring need approved.' : 'Hiring need submitted.')
      } else if (task && decision) {
        const result = await postJson(`/api/workflows/tasks/${task.id}/${encodeURIComponent(decision)}`, { comment: comment.trim() }, null, { toast: false })
        if (!result.ok) throw new Error(result.error || 'Could not record this approval decision.')
        onChanged()
        void message.success('Approval decision saved.')
      }
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not update this hiring need.')
      onChanged()
      if (mode === 'approval') setAttempt(value => value + 1)
    } finally {
      inFlight.current = false
      setBusy(false)
      onPendingChange?.({ dirty: false, busy: false })
    }
  }

  return <Modal open centered className="recruitment-q-modal" title={mode === 'submit' ? 'Submit hiring need' : 'Review hiring approval'}
    closable={!busy} maskClosable={!busy} keyboard={!busy} confirmLoading={busy}
    onCancel={() => { if (!inFlight.current) onClose() }} onOk={() => void applyStatus()}
    okText={mode === 'submit' ? 'Submit for approval' : decision ? workflowDecisionLabels[decision] : 'Save decision'}
    okButtonProps={{ disabled: mode === 'approval' && (!task || !decision), danger: decision === 'Rejected' }}>
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <div><strong>{row.positionTitle}</strong> · {row.rfrNumber}</div>
      {mode === 'submit' && <div>The configured workflow determines who reviews this hiring need.</div>}
      {mode === 'approval' && <div>{[row.approvalStageName || 'Approval pending', row.pendingApproverName ? `With ${row.pendingApproverName}` : ''].filter(Boolean).join(' · ')}</div>}
      {loading && <Spin size="small" />}
      {loadError && <Alert type="error" message={loadError} action={<Button size="small" onClick={() => setAttempt(value => value + 1)}>Retry</Button>} />}
      {mode === 'approval' && !task && !loading && !loadError && <Alert type="info" message="This hiring need has no pending decision assigned to you." />}
      {task && <>
        <Select<WorkflowDecision> aria-label="Approval decision"
          placeholder={<RecruitmentQFilterLabel kind="status">Choose a decision</RecruitmentQFilterLabel>}
          disabled={busy} value={decision} onChange={setDecision}
          options={recruitmentQFilterOptions('status', workflowDecisions.map(value => ({ value, label: workflowDecisionLabels[value] })))} />
        <Input.TextArea aria-label="Approval comment" placeholder="Comment (optional)" value={comment} disabled={busy} onChange={event => setComment(event.target.value)} rows={3} />
      </>}
      {error && <Alert type="error" showIcon message={error} />}
    </Space>
  </Modal>
}

function postingStatus(row: RecruitmentJobPosting) {
  if (row.status === 'Published') {
    const now = Date.now()
    if (row.closesAtUtc && apiUtcDate(row.closesAtUtc).getTime() <= now) return 'Ended'
    return row.opensAtUtc && apiUtcDate(row.opensAtUtc).getTime() > now ? 'Scheduled' : 'Live'
  }
  return row.status
}

function openingProgress(position?: JobCardPosition) {
  const required = position?.approvedPositions ?? position?.numberOfPositions ?? position?.requisitionNumberOfOpenings
  const filled = position?.filledPositions
  if (required == null || !Number.isInteger(required) || required <= 0 || filled == null || !Number.isInteger(filled) || filled < 0) return null
  return { required, filled, percent: Math.min(100, filled / required * 100) }
}

const statusTone = (status: string) => {
  if (['Approved', 'Live'].includes(status)) return 'is-success'
  if (['Pending Approval', 'Sent Back', 'Scheduled', 'On Hold'].includes(status)) return 'is-warning'
  if (['Rejected', 'Closed', 'Withdrawn', 'Ended'].includes(status)) return 'is-destructive'
  return 'is-muted'
}

function statusLabel(status: string, view: HiringProps['view']) {
  if (status === 'Draft') return view === 'needs' ? 'Just noted' : 'Not live yet'
  return view === 'jobs' && status === 'Closed' ? 'Unpublished' : status
}
const postingBadges: Record<string, { icon: ReactNode; tone: string }> = {
  Live: { icon: <CheckCircleOutlined />, tone: 'is-success' },
  Scheduled: { icon: <CalendarOutlined />, tone: 'is-warning' },
  Ended: { icon: <ClockCircleOutlined />, tone: 'is-destructive' },
  Closed: { icon: <LockOutlined />, tone: 'is-closed' },
  Draft: { icon: <FileTextOutlined />, tone: 'is-muted' },
}
const priorityLabel = (priority: string) => ({ High: 'Urgent', Normal: 'Normal', Low: 'Can wait' }[priority] || priority)

function experienceLabel(range?: string) {
  return !range || /^0(?:\s*(?:–|-|to)\s*0|\+)?\s*years?$/i.test(range.trim()) ? 'Any experience' : range
}

export default function RecruitmentQHiring({ clientId, clientName, clients, view, active = true, canCreate, canPublish, canViewJobs = true,
  canViewCandidates = true, onOpenCandidates, refreshKey = 0, createRequested = 0, onCreateOpened, onChanged, onPendingChange }: HiringProps) {
  const user = useAuthSession()?.user
  const canReadPositionDetails = hasRecruitmentPermission(user, 'recruitment.interview.schedule', 'recruitment.offer.manage',
    'recruitment.proposal.manage', 'recruitment.position.view', 'recruitment.position.manage', 'recruitment.work-order.manage')
  const [needs, setNeeds] = useState<RecruitmentRequisition[]>([])
  const [jobs, setJobs] = useState<JobCardPosting[]>([])
  const [positions, setPositions] = useState<JobCardPosition[]>([])
  const [editor, setEditor] = useState<'form' | 'pilot'>()
  const pilotOpen = editor === 'pilot'
  const [bulkOpen, setBulkOpen] = useState(false)
  const [bulkCandidateJob, setBulkCandidateJob] = useState<RecruitmentJobPosting>()
  const [focusedNeed, setFocusedNeed] = useState<RecruitmentRequisition>()
  const [focusedJob, setFocusedJob] = useState<RecruitmentJobPosting>()
  const [unpublishId, setUnpublishId] = useState<number>()
  const [needTransition, setNeedTransition] = useState<{ row: RecruitmentRequisition; mode: 'submit' | 'approval' }>()
  const [loading, setLoading] = useState(true)
  const [needsPostingsReady, setNeedsPostingsReady] = useState(false)
  const [needsPostingsFailed, setNeedsPostingsFailed] = useState(false)
  const [jobDetails, setJobDetails] = useState<'loading' | 'ready' | 'unavailable'>('loading')
  const [refresh, setRefresh] = useState(0)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [action, setAction] = useState('')
  const actionGuard = useRef(false)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('')
  const [page, setPage] = useState(1)
  const headings = view === 'needs' ? 'Hiring needs' : 'Jobs'
  const subtitle = view === 'needs' ? 'What a client asked for, before it becomes a job post.' : 'Write a job, make it live and share its link to get resumes.'
  const addLabel = view === 'needs' ? 'Add hiring need' : 'New job'
  const canAdd = clientId > 0 && canCreate && canPublish
  const canStart = canAdd || (view === 'needs' && clientId > 0 && canCreate)
  const canImportCandidates = canViewCandidates && hasRecruitmentPermission(user, 'recruitment.manage')
  const hasHiringNeeds = needs.length > 0
  useEffect(() => {
    if (view !== 'needs' || !active || !hasHiringNeeds) return
    void loadRequisitionEditor().catch(() => { /* The editor imports again when opened. */ })
  }, [view, active, hasHiringNeeds])
  useEffect(() => {
    if (!active || !canAdd || !createRequested || editor) return
    setEditor('form')
    onCreateOpened?.()
  }, [active, canAdd, createRequested, editor, onCreateOpened])

  useEffect(() => {
    if (!clientId || !active) return
    const controller = new AbortController()
    const options = { signal: controller.signal, toast: false as const, loader: false }
    const current = () => !controller.signal.aborted
    setLoading(true)
    setError('')
    const loadPostings = () => getJsonResult<RecruitmentJobPosting[]>(`/api/recruitment-orchestration/job-postings?clientId=${clientId}`, [], options)
    if (view === 'needs') {
      void getJsonResult<RecruitmentRequisition[]>(`/api/recruitment/requisitions?clientId=${clientId}`, [], options).then(result => {
        if (!current()) return
        if (result.ok) setNeeds(result.data.filter(row => row.clientId === clientId))
        else setError(result.error || 'Could not load hiring needs.')
        setLoading(false)
      })
      setNeedsPostingsReady(!canViewJobs)
      setNeedsPostingsFailed(false)
      if (canViewJobs && canPublish) void loadPostings().then(result => {
        if (!current()) return
        if (result.ok) setJobs(currentRecruitmentJobPostings(result.data.filter(row => row.clientId === clientId)))
        setNeedsPostingsReady(result.ok)
        setNeedsPostingsFailed(!result.ok)
      })
    } else if (canViewJobs) {
      void loadPostings().then(result => {
        if (!current()) return
        if (result.ok) setJobs(currentRecruitmentJobPostings(result.data.filter(row => row.clientId === clientId)))
        else setError(result.error || 'Could not load jobs.')
        setLoading(false)
      })
      setJobDetails('loading')
      // Use the focused Open Positions read for recruiters. Publishing-only users
      // can read the position facts through the same lookups as Classic Jobs.
      const details = canReadPositionDetails
        ? getJsonResult<JobCardPosition[]>(`/api/recruitment/open-positions?clientId=${clientId}`, [], options)
        : getJsonResult<{ positions: JobCardPosition[] }>(`/api/recruitment-orchestration/lookups?clientId=${clientId}`, { positions: [] }, options)
          .then(result => ({ ...result, data: result.data.positions || [] }))
      void details.then(result => {
        if (!current()) return
        if (result.ok) setPositions(result.data.filter(row => row.clientId === clientId))
        setJobDetails(result.ok ? 'ready' : 'unavailable')
      })
    } else setLoading(false)
    return () => controller.abort()
  }, [active, clientId, canPublish, canReadPositionDetails, canViewJobs, view, refreshKey, refresh])

  useEffect(() => {
    setPage(1)
    setQuery('')
    setFilter('')
    setFeedback('')
    setUnpublishId(undefined)
  }, [clientId, view])

  function closeEditor() {
    setEditor(undefined)
    setRefresh(value => value + 1)
    onPendingChange?.({ dirty: false, busy: false })
  }

  function refreshNeed(row?: RecruitmentRequisition) {
    if (row?.clientId === clientId) setNeeds(current => current.map(item => item.id === row.id ? row : item))
    setRefresh(value => value + 1)
    onChanged()
  }

  function refreshJob(row: RecruitmentJobPosting) {
    if (row.clientId === clientId) setJobs(current => current.map(item => item.id === row.id ? row : item))
    setRefresh(value => value + 1)
    onChanged()
  }

  function handlePublished(result: RecruitmentQRoleResult) {
    const posting = result.job
    setEditor(undefined)
    onPendingChange?.({ dirty: false, busy: false })
    setRefresh(value => value + 1)
    const title = posting?.publicTitle || result.requisition.positionTitle
    void message.success(!posting ? `${title} saved as a draft in Hiring needs.`
      : postingStatus(posting) === 'Scheduled' ? `${title} scheduled.` : `${title} is live.`)
    onChanged(posting || undefined)
  }

  async function publishPosting(job: RecruitmentJobPosting) {
    if (actionGuard.current || !canPublish || job.clientId !== clientId) return
    actionGuard.current = true
    setAction(`publish:${job.id}`)
    setFeedback('')
    onPendingChange?.({ dirty: false, busy: true })
    try {
      const result = await publishRecruitmentJobPosting(job.id)
      if (!result.ok || !result.data) throw new Error(result.error || 'Could not publish the job.')
      void message.success(postingStatus(result.data) === 'Scheduled' ? 'Job published and scheduled.' : 'Job is live.')
      onChanged(result.data)
    } catch (cause) {
      setFeedback(cause instanceof Error ? cause.message : 'Could not update the job.')
    } finally {
      actionGuard.current = false
      setAction('')
      setRefresh(value => value + 1)
      onPendingChange?.({ dirty: false, busy: false })
    }
  }

  async function finishPublishing(row: RecruitmentRequisition) {
    if (actionGuard.current || !canAdd || row.clientId !== clientId || row.sourceType !== 'Quick Recruitment') return
    actionGuard.current = true
    setAction(`need:${row.id}`)
    setFeedback('')
    onPendingChange?.({ dirty: false, busy: true })
    try {
      const result = await publishRecruitmentQRole(clientId, row.id)
      if (!result.ok || !result.data?.job || result.data.error) throw new Error(result.error || result.data?.error || 'Could not finish publishing.')
      handlePublished(result.data)
    } catch (cause) {
      setFeedback(cause instanceof Error ? cause.message : 'Could not finish publishing.')
    } finally {
      actionGuard.current = false
      setAction('')
      setRefresh(value => value + 1)
      onPendingChange?.({ dirty: false, busy: false })
    }
  }

  async function copyJobLink(job: RecruitmentJobPosting) {
    if (actionGuard.current) return
    const url = normalizePublicCareerUrl(job.publicUrl, job.publicSlug)
    if (!url) { setFeedback('The public link could not be resolved.'); return }
    actionGuard.current = true
    setAction(`copy:${job.id}`)
    setFeedback('')
    try {
      // Invoke clipboard while the browser still has activation, then verify the public route.
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(url)
      else {
        const field = document.createElement('textarea')
        field.value = url
        field.style.position = 'fixed'
        field.style.opacity = '0'
        document.body.append(field)
        field.select()
        try { if (!document.execCommand('copy')) throw new Error('Use View job to copy from the address bar.') }
        finally { field.remove() }
      }
      const publicJob = await getPublicCareerJobResult(job.publicSlug)
      if (!publicJob.ok || !publicJob.data) { setFeedback('Link copied, but the public page could not be verified. Open it before sharing.'); return }
      void message.success('Job link copied.')
    } catch (cause) {
      setFeedback(cause instanceof Error ? cause.message : 'Could not copy the link. Open View job to copy it.')
    } finally {
      actionGuard.current = false
      setAction('')
    }
  }

  const positionById = useMemo(() => new Map(positions.map(row => [row.id, row])), [positions])
  const scopedNeeds = needs.filter(row => row.clientId === clientId)
  const scopedJobs = jobs.filter(row => row.clientId === clientId)
  const postingByPosition = new Map(scopedJobs.filter(row => row.positionId > 0 && ['Published', 'Closed'].includes(row.status))
    .map(row => [row.positionId, row]))
  const unpublishTarget = canPublish && canViewJobs && unpublishId != null && scopedJobs.find(job => job.id === unpublishId && job.status === 'Published')
  function unpublishButton(job: RecruitmentJobPosting) {
    if (!canPublish || !canViewJobs || job.status !== 'Published' || !(job.id > 0)) return null
    return <Button size="small" danger icon={<StopOutlined />} disabled={Boolean(action)}
      aria-label={`Unpublish ${job.publicTitle || job.positionTitle}`}
      onClick={() => { setFeedback(''); setUnpublishId(job.id) }}>Unpublish</Button>
  }
  const statuses = [...new Set(view === 'needs' ? scopedNeeds.map(row => row.status) : scopedJobs.map(postingStatus))].filter(Boolean)
  const search = query.trim().toLowerCase()
  const filteredNeeds = scopedNeeds.filter(row => (!filter || row.status === filter) && `${row.positionTitle} ${row.department} ${row.rfrNumber} ${row.jobLocation}`.toLowerCase().includes(search))
  const filteredJobs = scopedJobs.filter(row => (!filter || postingStatus(row) === filter)
    && `${row.publicTitle} ${row.positionTitle} ${row.positionCode} ${positionById.get(row.positionId)?.jobLocation || row.jobLocation || ''}`.toLowerCase().includes(search))
  const total = view === 'needs' ? filteredNeeds.length : filteredJobs.length
  const current = Math.min(page, Math.max(1, Math.ceil(total / pageSize)))
  const start = (current - 1) * pageSize
  const end = current * pageSize

  if (!active) return null

  return <section className="recruitment-q-view recruitment-q-hiring recruitment-q-rise" aria-label={headings}>
    <header className="recruitment-q-view-header recruitment-q-hiring-header">
      <div><h1>{headings}</h1><p>{subtitle}</p></div>
      {canStart && !pilotOpen && <Space wrap>
        {view === 'needs' && canAdd && <Button icon={<FileExcelOutlined />} disabled={Boolean(action)} onClick={() => setBulkOpen(true)}>Bulk hiring needs</Button>}
        <Button icon={<WorkspaceIcon icon="pilot"><RobotOutlined /></WorkspaceIcon>} disabled={Boolean(action)}
          title={view === 'jobs' ? 'Create a job with FrevoPilot' : 'Create a hiring need with FrevoPilot'}
          onClick={() => setEditor('pilot')}>FrevoPilot</Button>
        {canAdd && <Button type="primary" icon={<PlusOutlined />} disabled={Boolean(action)} onClick={() => setEditor('form')}>{addLabel}</Button>}
      </Space>}
    </header>
    {pilotOpen && canStart && <RecruitmentQRoleEditor key={clientId + view} clientId={clientId} clientName={clientName} view={view} guided canPublish={canPublish}
      seeds={view === 'needs' ? scopedNeeds.map(r => ({ title: r.positionTitle, department: r.department, location: r.jobLocation,
        description: r.sourceType === 'Quick Recruitment' ? r.businessJustification : undefined,
        experience: r.experienceRange, skills: r.requiredSkills, qualification: r.qualification }))
        : scopedJobs.map(job => {
          const pos = positionById.get(job.positionId)
          return { title: job.publicTitle || job.positionTitle, department: pos?.department, location: pos?.jobLocation || job.jobLocation,
            description: pos?.jobDescriptionText, experience: pos?.experienceRange, skills: pos?.requiredSkills }
        })}
      onClose={closeEditor} onSaved={handlePublished} onPendingChange={onPendingChange} />}
    {!pilotOpen && ((view === 'needs' ? scopedNeeds.length : scopedJobs.length) > pageSize || query || filter) && <div className="recruitment-q-filters recruitment-q-hiring-filters">
      <Input value={query} allowClear prefix={<SearchOutlined />} placeholder={`Search ${headings.toLowerCase()}`}
        aria-label={`Search ${headings.toLowerCase()}`} onChange={event => { setQuery(event.target.value); setPage(1) }} />
      <Select aria-label="Status" value={filter || undefined} allowClear
        placeholder={<RecruitmentQFilterLabel kind="status">All statuses</RecruitmentQFilterLabel>}
        options={recruitmentQFilterOptions('status', statuses.map(status => ({ value: status, label: statusLabel(status, view) })))}
        onChange={value => { setFilter(value || ''); setPage(1) }} />
    </div>}
    {error && <Alert type="error" showIcon message={error} action={<Button size="small" onClick={() => setRefresh(value => value + 1)}>Retry</Button>} />}
    {view === 'needs' && needsPostingsFailed && <Alert type="warning" showIcon message="Publishing status could not be loaded." action={<Button size="small" onClick={() => setRefresh(value => value + 1)}>Retry</Button>} />}
    {view === 'jobs' && jobDetails === 'unavailable' && total > 0 && <Alert type="warning" showIcon message="Some job details could not be loaded." action={<Button size="small" onClick={() => setRefresh(value => value + 1)}>Retry</Button>} />}
    {feedback && <Alert type="warning" showIcon message={feedback} closable onClose={() => setFeedback('')} />}
    <Spin spinning={loading && !(view === 'needs' ? scopedNeeds.length : scopedJobs.length)} delay={150}>
      <div className="recruitment-q-hiring-grid" inert={pilotOpen}>
        {view === 'needs' && filteredNeeds.slice(start, end).map(row => {
          const status = row.status || 'Draft'
          const progress = requestProgress(status)
          const canEdit = canEditHiringRequest(user, row)
          const posting = canViewJobs && canPublish && needsPostingsReady && row.openPositionId
            ? postingByPosition.get(row.openPositionId) : undefined
          const jobStatus = posting && postingStatus(posting)
          const finishAvailable = row.sourceType === 'Quick Recruitment' && canAdd && needsPostingsReady
            && ['Draft', 'Approved'].includes(row.status) && !posting
          const candidatesAvailable = canViewCandidates && Boolean(row.openPositionId)
          const statusActions = [
            { key: 'edit', label: canEdit ? 'Edit hiring need' : 'View hiring need', onClick: () => setFocusedNeed(row) },
            ...(canEdit && ['Draft', 'Sent Back'].includes(status)
              ? [{ key: 'submit', label: 'Submit for approval', onClick: () => setNeedTransition({ row, mode: 'submit' as const }) }] : []),
            ...(status === 'Pending Approval'
              ? [{ key: 'approval', label: 'Review approval', onClick: () => setNeedTransition({ row, mode: 'approval' as const }) }] : []),
          ]
          return <article className="recruitment-q-card recruitment-q-glass recruitment-q-hiring-card recruitment-q-need-card recruitment-q-water-card"
            data-need-status={status} data-need-tone={progress?.tone || 'neutral'} key={row.id}>
            {progress && <RecruitmentQProgressWater {...progress} direction="vertical" status={statusLabel(status, view)} />}
            <header className="recruitment-q-hiring-card-head recruitment-q-need-heading">
              <div><p className="recruitment-q-need-reference">{row.rfrNumber || 'Draft request'}</p><h2>{row.positionTitle || 'Untitled role'}</h2></div>
              <div className="recruitment-q-need-badges">
                <Dropdown trigger={['click']} menu={{ items: statusActions }}>
                  <button type="button" className={`recruitment-q-hiring-pill recruitment-q-need-status recruitment-q-press ${statusTone(status)}`} disabled={Boolean(action)}
                    aria-label={`${statusLabel(status, view)} status actions for ${row.positionTitle}`} aria-haspopup="menu">
                    {statusLabel(status, view)} <DownOutlined aria-hidden="true" />
                  </button>
                </Dropdown>
                {canEdit && <Button className="recruitment-q-record-edit" size="small" icon={<EditOutlined />} disabled={Boolean(action)} onClick={() => setFocusedNeed(row)}
                  aria-label={`Edit hiring need for ${row.positionTitle}`}>Edit</Button>}
              </div>
            </header>
            <div className="recruitment-q-hiring-pills">
              <span className="recruitment-q-hiring-pill is-accent">{row.numberOfOpenings} {row.numberOfOpenings === 1 ? 'person' : 'people'} needed</span>
              <span className="recruitment-q-hiring-pill">{experienceLabel(row.experienceRange)}</span>
              {(row.salaryMin > 0 || row.salaryMax > 0) && <span className="recruitment-q-hiring-pill">{formatPublicJobSalary(row)}</span>}
              {row.hiringPriority && <span className={`recruitment-q-hiring-pill ${row.hiringPriority === 'High' ? 'is-destructive' : ''}`}>{priorityLabel(row.hiringPriority)}</span>}
            </div>
            <dl className="recruitment-q-hiring-facts recruitment-q-need-terms">
              <CardFact label="Hiring plan"><strong>{row.numberOfOpenings} opening{row.numberOfOpenings === 1 ? '' : 's'}</strong><small>{[row.hiringType, row.employmentType].filter(Boolean).join(' · ') || 'Not classified'}</small></CardFact>
              <CardFact label="Target"><strong>{factDate(row.targetJoiningDate, 'Not planned')}</strong><small>{row.jobLocation || row.workMode || 'Location pending'}</small></CardFact>
              <CardFact label="Budget"><strong>{row.budgetAvailable ? money(row.budgetAmount, row.currency) : 'Not tagged'}</strong></CardFact>
            </dl>
            <dl className="recruitment-q-hiring-facts recruitment-q-need-lifecycle">
              <CardFact label="Client & team"><strong>{row.clientName || clientName || '—'}</strong><small>{row.department || 'No department'}</small></CardFact>
              {row.isReplacement && <CardFact label="Replacement Hiring"><strong>{row.replacementEmployeeName || 'Replacement'}</strong></CardFact>}
              <CardFact label="Current stage"><span className="recruitment-q-hiring-pill is-accent"><BranchesOutlined aria-hidden="true" />
                {row.pipelineStageName || (row.openPositionId ? 'Pipeline not started' : requestStages[status] || 'Request draft')}</span></CardFact>
              <CardFact label="Updated"><strong>{factDate(row.updatedAt)}</strong></CardFact>
              {status === 'Pending Approval' && <CardFact label="Approval"><strong>{row.pendingApproverName ? `With ${row.pendingApproverName}` : 'Approver assignment pending'}</strong>
                {row.approvalStageName && <small>{row.approvalStageName}</small>}</CardFact>}
            </dl>
            {(posting || finishAvailable || candidatesAvailable) && <div className="recruitment-q-hiring-actions recruitment-q-need-actions">
              {jobStatus && <span className={`recruitment-q-hiring-pill ${postingBadges[jobStatus]?.tone || 'is-muted'}`}>Job · {statusLabel(jobStatus, 'jobs')}</span>}
              {finishAvailable && <Button size="small" loading={action === `need:${row.id}`} disabled={Boolean(action) && action !== `need:${row.id}`}
                onClick={() => void finishPublishing(row)}>Finish publishing</Button>}
              {candidatesAvailable && <Button size="small" icon={<TeamOutlined />} onClick={() => onOpenCandidates(row.openPositionId!)}>Candidates</Button>}
              {posting && unpublishButton(posting)}
            </div>}
          </article>
        })}
        {view === 'jobs' && filteredJobs.slice(start, end).map(row => {
          const status = postingStatus(row)
          const url = normalizePublicCareerUrl(row.publicUrl, row.publicSlug)
          const position = positionById.get(row.positionId)
          const experience = position?.requisitionExperienceRange || position?.experienceRange
          const experienceText = experience ? experienceLabel(experience) : formatRecruitmentExperience({ summary: position?.jobDescriptionText })
          const location = position?.requisitionJobLocation || position?.jobLocation || row.jobLocation
          const salaryMin = position?.requisitionSalaryMin || position?.salaryMin || 0
          const salaryMax = position?.requisitionSalaryMax || position?.salaryMax || 0
          const currency = position?.requisitionCurrency || position?.currency || 'INR'
          const advertisedSalary = position && formatPublicJobSalary({ salaryMin, salaryMax, currency, summary: position.jobDescriptionText })
          const annualCtc = advertisedSalary && advertisedSalary !== 'Not disclosed' ? advertisedSalary.replace(/\bINR (?=\d)/i, '₹') : undefined
          const totalVacancies = position?.numberOfPositions || position?.requisitionNumberOfOpenings || 0
          const skills = [...new Set((position?.requiredSkills || '').split(/[,;\n]+/).map(skill => skill.trim()).filter(Boolean))].slice(0, 4)
          const candidateCount = position?.candidateCount ?? row.applicationCount
          const missingFact = jobDetails === 'loading' ? 'Loading…' : jobDetails === 'unavailable' ? 'Unavailable' : 'Not specified'
          const published = row.status === 'Published'
          const live = status === 'Live'
          const openings = live && jobDetails === 'ready' ? openingProgress(position) : null
          const badge = postingBadges[status]
          const candidateLink = canViewCandidates && <Button size="small" icon={<TeamOutlined />} onClick={() => onOpenCandidates(row.positionId, row.id)}>View job candidates</Button>
          const vacancyDetails = position && <div className="recruitment-q-hiring-popover">
            <dl><dt>Approved</dt><dd>{position.approvedPositions ?? position.numberOfPositions ?? '—'}</dd>
              <dt>Filled</dt><dd>{position.filledPositions ?? '—'}</dd>
              <dt>Open</dt><dd>{position.remainingPositions ?? '—'}</dd>
              {position.onHoldPositions != null && <><dt>On hold</dt><dd>{position.onHoldPositions}</dd></>}
              {position.cancelledPositions != null && <><dt>Cancelled</dt><dd>{position.cancelledPositions}</dd></>}
              {position.targetJoiningDate && <><dt>Target joining</dt><dd>{factDate(position.targetJoiningDate)}</dd></>}
            </dl>{candidateLink}
          </div>
          const statusDetails = <div className="recruitment-q-hiring-popover">
            <dl><dt>Status</dt><dd>{statusLabel(status, view)}</dd>
              {row.opensAtUtc && <><dt>Opens</dt><dd>{postingDate(row.opensAtUtc)}</dd></>}
              {row.closesAtUtc && <><dt>Last day</dt><dd>{postingDate(row.closesAtUtc, true)}</dd></>}
              {row.publishedAtUtc && <><dt>Published</dt><dd>{factDate(row.publishedAtUtc)}</dd></>}
              {row.maximumApplications != null && <><dt>Application limit</dt><dd>{row.maximumApplications}</dd></>}
            </dl>
            <Space wrap>
              {published && status !== 'Ended' && url && <Button size="small" icon={<ExportOutlined />} href={url} target="_blank" rel="noopener noreferrer">See job page</Button>}
              {candidateLink}
            </Space>
          </div>
          return <article className="recruitment-q-card recruitment-q-glass recruitment-q-hiring-card recruitment-q-water-card" data-posting-status={status} key={row.id}>
            {live && <RecruitmentQProgressWater percent={openings?.percent ?? null} tone="green" direction="vertical" status={statusLabel(status, view)} />}
            {status === 'Ended' && <RecruitmentQProgressWater percent={100} tone="red" direction="vertical" status="Ended" />}
            {status === 'Closed' && <RecruitmentQProgressWater percent={100} tone="violet" direction="vertical" status={statusLabel(status, view)} />}
            <div className="recruitment-q-hiring-card-head recruitment-q-hiring-edit-head">
              <div>
                <h2>{row.publicTitle || row.positionTitle}</h2>
                <div className="recruitment-q-job-card-reference"><span className="recruitment-q-hiring-pill is-accent">ID: {row.positionCode || row.id}</span><p>{row.clientName || clientName}</p></div>
                {(row.opensAtUtc || row.closesAtUtc) && <p>{row.opensAtUtc && `Opens ${postingDate(row.opensAtUtc)}`}
                  {row.opensAtUtc && row.closesAtUtc && ' · '}{row.closesAtUtc && `Last day ${postingDate(row.closesAtUtc, true)}`}</p>}
              </div>
              {canPublish && row.id > 0 && <Button className="recruitment-q-record-edit" size="small" icon={<SettingOutlined />} disabled={Boolean(action)} onClick={() => setFocusedJob(row)}
                aria-label={`Posting settings for ${row.publicTitle || row.positionTitle}`}>Posting settings</Button>}
            </div>
            <div className="recruitment-q-hiring-pills">
              <HiringPillDetails label={<>{badge?.icon} {statusLabel(status, view)}</>} title="Posting status" tone={badge?.tone || 'is-muted'} detail={statusDetails} />
              {live && (openings ? <HiringPillDetails label={`${openings.filled} of ${openings.required} positions filled`} title="Filled openings" tone="is-success" detail={vacancyDetails} />
                : <span className="recruitment-q-hiring-pill is-muted">{jobDetails === 'loading' ? 'Opening progress loading…' : 'Opening progress unavailable'}</span>)}
              {canViewCandidates ? <button type="button" className="recruitment-q-hiring-pill recruitment-q-press is-accent" onClick={() => onOpenCandidates(row.positionId, row.id)}>
                <TeamOutlined /> Total candidates: {candidateCount}
              </button> : <span className="recruitment-q-hiring-pill">Total candidates: {candidateCount}</span>}
              {position ? <>
                <HiringPillDetails label={`Required: ${position.requiredCandidateCount ?? position.numberOfPositions ?? '—'}`} title="Required openings" detail={vacancyDetails} />
                <HiringPillDetails label={`In panel: ${position.inPanelCount ?? '—'}`} title="Candidates in panel" tone="is-accent"
                  detail={<div className="recruitment-q-hiring-popover"><p>{position.inPanelCount ?? '—'} candidates with a scheduled or rescheduled latest interview.</p>{candidateLink}</div>} />
                <HiringPillDetails label={`Selected: ${position.selectedCandidateCount ?? '—'}`} title="Selected candidates" tone="is-success"
                  detail={<div className="recruitment-q-hiring-popover"><p>{position.selectedCandidateCount ?? '—'} candidates selected after completing the required interview rounds.</p>{candidateLink}</div>} />
                {position.pipelineStageName && <HiringPillDetails label={<><BranchesOutlined /> {position.pipelineStageName}</>} title="Current pipeline stage" tone="is-accent"
                  detail={<div className="recruitment-q-hiring-popover"><p>{position.pipelineStageName}{position.pipelineStatus && ` · ${position.pipelineStatus}`}</p><RecruitmentHiringProgress progress={position.hiringProgress} />{candidateLink}</div>} />}
              </> : <><span className="recruitment-q-hiring-pill">Required: —</span><span className="recruitment-q-hiring-pill">In panel: —</span><span className="recruitment-q-hiring-pill">Selected: —</span></>}
              {skills.map(skill => <span className="recruitment-q-hiring-pill" key={skill}>{skill}</span>)}
            </div>
            {position?.hiringProgress?.pendingReason && <p className="recruitment-q-job-readiness">{position.hiringProgress.pendingReason}</p>}
            <dl className="recruitment-q-hiring-facts">
              <CardFact label="Annual CTC">
                {annualCtc ? <Popover title="Annual CTC" trigger="click" content={<div className="recruitment-q-hiring-popover">
                  <strong>{annualCtc}</strong>
                  {(salaryMin > 0 || salaryMax > 0) && <dl><dt>Minimum annual CTC</dt><dd>{salaryMin > 0 ? money(salaryMin, currency) : '—'}</dd>
                    <dt>Maximum annual CTC</dt><dd>{salaryMax > 0 ? money(salaryMax, currency) : '—'}</dd></dl>}
                </div>}>
                  <button type="button" className="recruitment-q-job-ctc-trigger" aria-label={`Annual CTC details · ${annualCtc}`}>
                    <RecruitmentCtcBadge>{annualCtc}</RecruitmentCtcBadge>
                  </button>
                </Popover> : <strong>{advertisedSalary || missingFact}</strong>}
              </CardFact>
              <CardFact label="Experience"><strong>{position ? experienceText : missingFact}</strong></CardFact>
              <CardFact label="Location"><strong>{location || missingFact}</strong></CardFact>
              <CardFact label="Vacancies" detail={vacancyDetails}><strong>{position ? `${position.remainingPositions ?? 0} open / ${totalVacancies} total` : missingFact}</strong></CardFact>
            </dl>
            <details className="recruitment-q-job-details">
              <summary>More details</summary>
              <dl className="recruitment-q-hiring-facts">
                <CardFact label="Employment type"><strong>{position?.employmentType || (position ? 'Not set' : missingFact)}</strong></CardFact>
                <CardFact label="Work mode"><strong>{position ? workModeLabel(position.requisitionWorkMode || position.workMode) : missingFact}</strong></CardFact>
                <CardFact label="Auto ATS"><strong>{row.autoRunAts ? <><RocketOutlined /> Enabled</> : 'Disabled'}</strong></CardFact>
                <CardFact label="Updated"><strong>{factDate(row.updatedAtUtc)}</strong></CardFact>
              </dl>
              <RecruitmentHiringProgress progress={position?.hiringProgress} />
            </details>
            <div className="recruitment-q-hiring-actions">
              {canImportCandidates && ['Published', 'Closed'].includes(row.status) && <Button size="small" icon={<FileExcelOutlined />}
                onClick={() => setBulkCandidateJob(row)}>Bulk candidates</Button>}
              {published && status !== 'Ended' && url && <>
                <Button type="primary" size="small" icon={<CopyOutlined />} disabled={Boolean(action) && action !== `copy:${row.id}`}
                  loading={action === `copy:${row.id}`} onClick={() => void copyJobLink(row)}>Copy job link</Button>
                <Button size="small" icon={<ExportOutlined />} href={url} target="_blank" rel="noopener noreferrer">See job page</Button>
              </>}
              {unpublishButton(row)}
              {canPublish && ['Draft', 'Closed'].includes(row.status) && <Button type="primary" size="small" icon={<RocketOutlined />}
                loading={action === `publish:${row.id}`} disabled={Boolean(action) && action !== `publish:${row.id}`} onClick={() => void publishPosting(row)}>{status === 'Closed' ? 'Republish' : 'Publish'}</Button>}
            </div>
          </article>
        })}
      </div>
      {!pilotOpen && !total && !loading && !error && <div className="recruitment-q-glass recruitment-q-hiring-empty">
        <span className="recruitment-q-hiring-empty-icon" aria-hidden="true">✦</span>
        <h2>{query || filter ? 'No matching records' : view === 'needs' ? 'No hiring needs yet' : 'No jobs yet'}</h2>
        {!(query || filter) && <p>{view === 'needs' ? 'Note down what your client is looking for.' : 'Create your first job. When you make it live, you get a link to share.'}</p>}
        {canAdd && !(query || filter) && <Button type="primary" onClick={() => setEditor('form')}>{addLabel}</Button>}
      </div>}
    </Spin>
    {total > pageSize && <Pagination size="small" current={current} total={total} pageSize={pageSize} showSizeChanger={false}
      showTotal={(count, bounds) => `${bounds[0]}–${bounds[1]} of ${count}`} onChange={setPage} />}
    {editor === 'form' && canAdd && <RecruitmentQRoleEditor key={clientId + view} clientId={clientId} clientName={clientName} view={view}
      onClose={closeEditor} onSaved={handlePublished} onPendingChange={onPendingChange} />}
    {bulkOpen && <RecruitmentQBulkHiring key={clientId} clientId={clientId} clientName={clientName} clients={clients}
      onClose={() => setBulkOpen(false)} onImported={() => refreshNeed()}
      onBusy={busy => onPendingChange?.({ dirty: false, busy })} />}
    {bulkCandidateJob?.clientId === clientId && <RecruitmentQBulkCandidates key={bulkCandidateJob.id} clientId={clientId}
      clientName={clientName} positionId={bulkCandidateJob.positionId} postingId={bulkCandidateJob.id} onClose={() => setBulkCandidateJob(undefined)}
      onImported={refreshNeed} onBusy={busy => onPendingChange?.({ dirty: false, busy })} />}
    {focusedNeed && <Suspense fallback={<Spin size="small" />}>
      <RecruitmentRequisitionEditor key={focusedNeed.id} focusedRequest={focusedNeed} initialClientId={clientId} clientScopeManaged embedded
        onFocusedClose={() => setFocusedNeed(undefined)} onFocusedPendingChange={onPendingChange} onChanged={refreshNeed} />
    </Suspense>}
    {unpublishTarget && <RecruitmentUnpublishDialog className="recruitment-q-modal recruitment-q-unpublish" posting={unpublishTarget}
      busy={Boolean(action)} onCancel={() => setUnpublishId(undefined)}
      onBusyChange={busy => {
        actionGuard.current = busy
        setAction(busy ? `close:${unpublishTarget.id}` : '')
        onPendingChange?.({ dirty: false, busy })
      }}
      onUnpublished={job => {
        setUnpublishId(undefined)
        refreshJob(job)
      }} />}
    {focusedJob && <Suspense fallback={<Spin size="small" />}>
      <RecruitmentJobEditor key={focusedJob.id} posting={focusedJob} displayStatus={statusLabel(postingStatus(focusedJob), 'jobs')}
        statusBadge={postingBadges[postingStatus(focusedJob)]} onClose={() => setFocusedJob(undefined)} onSaved={refreshJob} onPendingChange={onPendingChange} />
    </Suspense>}
    {needTransition && <HiringStatusDialog key={`${needTransition.mode}:${needTransition.row.id}`} {...needTransition}
      onClose={() => setNeedTransition(undefined)} onChanged={refreshNeed} onPendingChange={onPendingChange} />}
  </section>
}
