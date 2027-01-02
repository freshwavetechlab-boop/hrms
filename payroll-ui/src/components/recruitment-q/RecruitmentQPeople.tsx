import { Alert, Button, Dropdown, Form, Input, Modal, Pagination, Popover, Select, Spin, Tag, message } from 'antd'
import { ArrowLeftOutlined, CalendarOutlined, CheckCircleOutlined, ClockCircleOutlined, CloseCircleOutlined, DownloadOutlined, DownOutlined, EditOutlined, EllipsisOutlined,
  FileExcelOutlined, FileSearchOutlined, FileTextOutlined, InfoCircleOutlined, MailOutlined, MinusOutlined, PhoneOutlined, PlusOutlined, ReloadOutlined, SearchOutlined, StarOutlined, TeamOutlined, ThunderboltOutlined, UploadOutlined, VideoCameraOutlined } from '@ant-design/icons'
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import RecruitmentQProfileCheck from './RecruitmentQProfileCheck'
import { WorkspaceIcon } from '../../theme/WorkspaceTheme'
import RecruitmentQDraftResume from './RecruitmentQDraftResume'
import { profileScorePending, type ProfileResumeDraft } from '../../services/quickProfile'
import RecruitmentQResumeUpload from './RecruitmentQResumeUpload'
import { useRecruitmentApplicationsPage } from '../../hooks/useRecruitmentApplicationsPage'
import { useRecruitmentPipelineTimings } from '../../hooks/useRecruitmentPipelineTimings'
import { useSessionPreference } from '../../hooks/useRecruitmentPreferences'
import { getJsonResult } from '../../services/apiClient'
import { Link } from 'react-router-dom'
import { candidateRoundAction, interviewRoundAction } from '../../services/recruitmentInterviewEligibility'
import { interviewEmailLabel, isFrevoInterview, roomCountdown } from '../../services/interviewDelivery'
import { answerReviewFilters, answerReviewLabel, groupInterviewRecords, interviewProgress, type InterviewRecord } from '../../services/interviewRecords'
import { isWordResumeFile, openAttachmentWithTicket } from '../../services/attachmentService'
import { getApplicationDecisionOptions, recordApplicationDecision, type ApplicationDecisionOption } from '../../services/recruitmentApplicationDecisionService'
import { getRecruitmentOpenPositions } from '../../services/recruitmentService'
import { getLegacyRecruitmentPipelineLayout } from '../../services/recruitmentOrchestrationService'
import { getApplicationsPage, getCandidate, getInterviewsPage, scoreApplication, sendInterviewInvite, type RecruitmentApplicationsPage, type RecruitmentApplicationsPipelineLayout, type RecruitmentApplicationsPipelineStage, type RecruitmentInterviewsPage } from '../../services/recruitmentTalentService'
import type { RecruitmentApplicationListRow, RecruitmentCandidateDetail, RecruitmentInterview, RecruitmentOffer, RecruitmentOpenPosition } from '../../types/payroll'
import type { RecruitmentPipelineTransition } from '../../types/recruitmentOrchestration'
import { apiUtcDate } from '../../utils/apiDateTime'
import { allRecruitmentOffers } from '../../utils/recruitmentOfferLists'
import { recruitmentEligibility } from '../../utils/recruitmentEligibility'
import { recruitmentQLane, recruitmentQLanes } from '../../utils/recruitmentQMode'
import { hasRecruitmentPermission } from '../../utils/requisitionAccess'
import { useAuthSession } from '../AuthGate'
import RecruitmentEligibilityReviewButton from '../RecruitmentEligibilityReviewButton'
import RecruitmentInterviewEditor from '../RecruitmentInterviewEditor'
import { NativeOfferPreview } from '../OfferLetterPreview'
import { RecruitmentCtcBadge } from '../RecruitmentOfferCtc'
import RecruitmentQInterview from './RecruitmentQInterview'
import InterviewCandidateEmail from './InterviewCandidateEmail'
import TestMeetingScheduler from './TestMeetingScheduler'
import RecruitmentQBulkCandidates from './RecruitmentQBulkCandidates'
import QuickCandidateForm from './QuickCandidateForm'
import RecruitmentQEditorDrawer from './RecruitmentQEditorDrawer'
import RecruitmentQFilterLabel, { RecruitmentQMenuIcon, recruitmentQFilterOptions } from './RecruitmentQFilterLabel'
import RecruitmentQJobSelect from './RecruitmentQJobSelect'
import { PipelineSla } from './RecruitmentQPipelineSla'
import { RecruitmentQOffer, RecruitmentQOfferCard, RecruitmentQOfferRelease } from './RecruitmentQOffer'
import RecruitmentOfferDeleteAction from '../RecruitmentOfferDeleteAction'
import RecruitmentQProgressWater from './RecruitmentQProgressWater'
import './RecruitmentQPeople.css'

const ResumeIntake = lazy(() => import('../RecruitmentResumeIntake'))
const RecruitmentResumeDrawer = lazy(() => import('../RecruitmentResumeDrawer'))
const RecruitmentQAtsReview = lazy(() => import('./RecruitmentQAtsReview'))
const CandidateInterviewReview = lazy(() => import('../CandidateInterviewReview'))
const RecruitmentQCandidateEdit = lazy(() => import('./RecruitmentQCandidateEdit'))

export type RecruitmentQPeopleView = 'candidates' | 'pipeline' | 'interviews'
export type RecruitmentQPeoplePermissions = {
  canManageCandidates: boolean
  canScheduleInterview: boolean
  canManageOffers: boolean
  canIssueOffers: boolean
}
type Props = {
  clientId: number
  clientName?: string
  testMeetings?: boolean
  view: RecruitmentQPeopleView
  positionId: number
  initialApplicationId?: number
  onSelectPosition: (id: number) => void
  permissions: RecruitmentQPeoplePermissions
  refreshKey: number
  onChanged: () => void
  onPendingChange?: (state: { dirty: boolean; busy: boolean }) => void
}
export type RecruitmentQApplication = RecruitmentApplicationListRow & { quickPassScore?: number | null; quickRejectScore?: number | null }
type Candidate = RecruitmentQApplication
const lanes = recruitmentQLanes
type Lane = (typeof lanes)[number]
type QuickMove = ApplicationDecisionOption & { target?: Lane; targetStageId?: number; stageName?: string; pendingApproval?: boolean; isNextStep?: boolean }
type BoardLane = { key: number | Lane; title: string; tone: string; stage?: RecruitmentApplicationsPipelineStage; rows: Candidate[] }
type Move = { row: Candidate; options: QuickMove[]; selected?: QuickMove; loading: boolean; error?: string }
const InterviewStudio = lazy(() => import('./InterviewStudio'))
type PositionOption = { value: number; title: string; code: string; location?: string }
const positionCode = (id: number, code?: string) => code?.trim() || `Position #${id}`
const laneStyles: Record<Lane, string> = {
  New: 'new', Checking: 'checking', Shortlisted: 'shortlisted', Interview: 'interview',
  Offer: 'offer', Hired: 'hired', 'Not selected': 'rejected',
}
const stageFill: Record<Lane, number> = { New: 50, Checking: 62, Shortlisted: 76, Interview: 88, Offer: 100, Hired: 100, 'Not selected': 100 }
const pageSize = 25
const quiet = { loader: false, toast: false } as const
const dateFormat = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
const timeFormat = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
const moneyFormat = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 })
const formatCtc = (value?: number | null) => value == null ? '—' : `${moneyFormat.format(value)} / year`
const formatDate = (value?: string | null, withTime = false) => {
  if (!value) return '—'
  const date = apiUtcDate(value)
  return Number.isNaN(date.getTime()) ? '—' : (withTime ? timeFormat : dateFormat).format(date)
}

function transitionLane(code: string, fallback = '') {
  const stage = code.replaceAll('_', ' ')
  const direct = recruitmentQLane(stage)
  if (direct !== 'New' || /^(new|applied)$/i.test(stage)) return direct
  const alternative = recruitmentQLane(fallback)
  return alternative === 'New' ? undefined : alternative
}

// Only the active row ticks. Recompute from the deadline after a background tab wakes up.
function TimedInterview({ row, render }: { row: RecruitmentInterview; render: (item: RecruitmentInterview, remaining?: string) => React.ReactElement }) {
  const [now, setNow] = useState(Date.now)
  const remaining = roomCountdown(row.roomEndsAtUtc!, now)
  const running = row.roomStatus === 'Live'
  const expired = !remaining
  useEffect(() => {
    if (expired) return
    const tick = () => setNow(Date.now())
    const timer = window.setTimeout(tick, Math.min(running ? 1000 : 2_147_000_000, Math.max(0, Date.parse(row.roomEndsAtUtc!) - Date.now())))
    document.addEventListener('visibilitychange', tick)
    return () => { window.clearTimeout(timer); document.removeEventListener('visibilitychange', tick) }
  }, [expired, now, running, row.roomEndsAtUtc])
  return render(expired ? { ...row, roomClosed: true } : row, running ? remaining : '')
}

function availableStageMoves(row: Candidate): QuickMove[] | undefined {
  return row.stageMoves?.map(option => ({ value: `transition:${option.id}`, transitionId: option.id,
    label: option.actionLabel, stageName: option.stageName, target: transitionLane(option.stageName, option.actionLabel),
    requiresReason: option.requiresReason, pendingApproval: option.pendingApproval, isNextStep: option.isNextStep }))
}

function sensitiveMove(option: QuickMove) {
  return option.target === 'Offer' || option.target === 'Hired' || option.target === 'Not selected'
    || /offer|hire\b|reject|withdraw|not selected/i.test(option.label)
}

function PipelineMove({ row, disabled, loadOptions, onChoose }: {
  row: Candidate; disabled: boolean
  loadOptions: () => Promise<{ options: QuickMove[]; error?: string }>; onChoose: (choice: QuickMove) => void
}) {
  const [fallback, setFallback] = useState<QuickMove[]>()
  const [error, setError] = useState('')
  const loading = useRef(false)
  const options = availableStageMoves(row) ?? fallback
  async function onOpenChange(open: boolean) {
    if (!open || options || loading.current) return
    loading.current = true
    setError('')
    try {
      const result = await loadOptions()
      if (result.error) setError(result.error)
      else setFallback(result.options)
    } catch {
      setError('Could not load steps. Try again.')
    } finally { loading.current = false }
  }

  return <Dropdown trigger={['hover', 'click']} placement="bottomLeft" overlayClassName="recruitment-q-move-menu"
    mouseEnterDelay={0.08} mouseLeaveDelay={0.2} onOpenChange={onOpenChange} disabled={disabled}
    menu={{
      items: options?.length ? options.map(option => ({
        key: option.value, disabled: option.pendingApproval,
        label: (option.label || option.stageName) + (option.pendingApproval ? ' · Pending' : ''),
      })) : [{ key: 'empty', disabled: true, label: error || (options ? 'No moves available' : 'Loading steps…') }],
      onClick: ({ key }) => {
        const choice = options?.find(option => option.value === key)
        if (choice && !disabled) onChoose(choice)
      },
    }}>
    <Button className="recruitment-q-step-button recruitment-q-press" size="small" disabled={disabled}
      aria-label={`Move ${row.candidateName}, currently ${row.currentStage}`}><span>Move</span><DownOutlined /></Button>
  </Dropdown>
}

function CandidateStepBadges({ row, canMove, disabled, loadOptions, onChoose }: {
  row: Candidate; canMove: boolean; disabled: boolean
  loadOptions: () => Promise<{ options: QuickMove[]; error?: string }>; onChoose: (choice: QuickMove) => void
}) {
  const [fallback, setFallback] = useState<QuickMove[]>()
  const [loading, setLoading] = useState(false)
  const lane = recruitmentQLane(row.currentStage, row.currentStatus)
  const options = (availableStageMoves(row) ?? fallback)?.filter(option => {
    if (option.isNextStep === false || option.target === 'Not selected' || /reject|withdraw|not selected|on hold|return/i.test(option.label)) return false
    if (option.target === 'Offer' && lane !== 'Offer' && (lane !== 'Interview' || row.latestInterviewResult !== 'Selected')) return false
    if (option.target === 'Hired' && lane !== 'Offer') return false
    return option.isNextStep || (option.target && lanes.indexOf(option.target) === lanes.indexOf(lane) + 1)
  }).slice(0, 1)

  async function load() {
    setLoading(true)
    try {
      const result = await loadOptions()
      if (result.error) void message.error(result.error)
      else setFallback(result.options)
    } catch {
      void message.error('Available steps could not be loaded.')
    } finally { setLoading(false) }
  }

  return <div className="recruitment-q-step-badges">
    <span className={`recruitment-q-lane-chip ${laneStyles[lane]}`}>{row.currentStage || lane}</span>
    {lane === 'Interview' && row.interviewDecisionPending && <small>Final decision pending</small>}
    {lane === 'Interview' && row.latestInterviewResult === 'Rejected' && <small>Rejected</small>}
    {canMove && (options === undefined ? <Button type="link" size="small" disabled={disabled} loading={loading} onClick={() => void load()}>Show steps</Button>
      : options.length > 0 && <div className="recruitment-q-step-choices" aria-label={`Next steps for ${row.candidateName}`}>
        {options.map(option => {
          const label = option.stageName || option.label
          return <button key={option.value} type="button" className="recruitment-q-step-choice" disabled={disabled || option.pendingApproval}
            aria-label={`${option.label} for ${row.candidateName}${option.pendingApproval ? ', approval pending' : ''}`}
            title={option.pendingApproval ? 'Approval pending' : option.label} onClick={() => onChoose(option)}>
            {label}{option.pendingApproval && <small>Pending</small>}
          </button>
        })}
      </div>)}
  </div>
}

const interviewStatusLabels: Record<string, string> = { Scheduled: 'Scheduled', Rescheduled: 'Rescheduled', Completed: 'Completed', Cancelled: 'Cancelled', 'No Show': 'No show' }
const interviewResultLabels: Record<string, string> = { Pending: 'Result pending', Selected: 'Passed', Rejected: 'Did not pass', 'On Hold': 'On hold', 'No Show': 'No show', Reschedule: 'Reschedule requested' }
const interviewModeLabels: Record<string, string> = { Virtual: 'Video', Telephonic: 'Phone', 'Face-to-Face': 'In person' }

function interviewSchedule(interview: RecruitmentInterview) {
  const start = apiUtcDate(interview.scheduledStart)
  const end = apiUtcDate(interview.scheduledEnd)
  if (!interview.scheduledStart || Number.isNaN(start.getTime())) return 'Not scheduled'
  const timeZone = interview.timeZoneId || 'Asia/Kolkata'
  // Naive timestamps store the configured interview's wall-clock time.
  const storedWithOffset = /(Z|[+-]\d{2}:?\d{2})$/i.test(interview.scheduledStart)
  try {
    const zone = storedWithOffset ? timeZone : 'UTC'
    const date = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: zone })
    const time = new Intl.DateTimeFormat('en-IN', { timeStyle: 'short', timeZone: zone })
    const startDay = date.format(start)
    const endTime = interview.scheduledEnd && !Number.isNaN(end.getTime())
      ? ` – ${date.format(end) === startDay ? '' : `${date.format(end)}, `}${time.format(end)}` : ''
    return `${startDay}, ${time.format(start)}${endTime} (${timeZone})`
  } catch { return `${formatDate(interview.scheduledStart, true)} (${timeZone})` }
}

function interviewPanel(interview: RecruitmentInterview) {
  return interview.panelFeedbackStatus?.map(person => person.displayName).filter(Boolean).join(', ')
    || (interview.panelUserIds?.length ? 'Panel names unavailable' : 'No panel assigned')
}

function interviewScore(interview: RecruitmentInterview) {
  const score = interview.overallScore
  return Number.isFinite(score) && (score > 0 || interview.submittedPanelUserIds?.length || interview.panelFeedbackStatus?.some(person => person.submitted))
    ? score : null
}

function interviewStatusBadge(status: string) {
  if (status === 'Completed') return { icon: <CheckCircleOutlined />, tone: 'is-complete' }
  if (status === 'Cancelled' || status === 'No Show') return { icon: <CloseCircleOutlined />, tone: 'is-stopped' }
  if (status === 'Rescheduled') return { icon: <ClockCircleOutlined />, tone: 'is-waiting' }
  return { icon: <CalendarOutlined />, tone: 'is-scheduled' }
}

function interviewRoomLabel(row: RecruitmentInterview) {
  if (row.roomClosed && ['Scheduled', 'Rescheduled'].includes(row.status)) return 'Room closed'
  if (row.roomStatus === 'Waiting' && !row.roomClosed) return 'In lobby'
  return interviewStatusLabels[row.status] || row.status
}

const canMoveFrom = (lane: Lane) => lane !== 'Hired' && lane !== 'Not selected'
const canScore = (row: Candidate) => row.resumeId && row.resumeAvailable !== false && !['Queued', 'Processing', 'Running', 'Retry'].includes(row.atsJobStatus || '')
const hasResume = (row: Candidate) => Boolean(row.resumeAttachmentPublicId || row.resumeId && row.resumeAvailable !== false)
const resumeForApplication = (row: Candidate, resumes: RecruitmentCandidateDetail['resumes']) => {
  const available = resumes.filter(file => file.attachmentAvailable)
  return row.resumeId ? available.find(file => file.id === row.resumeId) : available.find(file => file.isPrimary) || available[0]
}

function candidateFacts(row: Candidate) {
  return [
    ['Application', row.applicationCode], ['Candidate code', row.candidateCode], ['Position', [row.positionTitle, row.positionCode].filter(Boolean).join(' · ')],
    ['Client', row.clientName], ['Application source', /public\s*job|career/i.test(row.sourceType || '') ? 'Published job link' : `Manual · ${row.sourceType || 'Direct'}`],
    ['Recruiter', row.recruiterName], ['Eligibility', recruitmentEligibility(row).label], ['Applied', formatDate(row.appliedAt, true)],
    ['Email', row.candidateEmail], ['Phone', row.candidatePhone], ['Current CTC (INR/year)', formatCtc(row.currentCtc)],
    ['Expected CTC (INR/year)', formatCtc(row.expectedCtc)], ['Notice period (days)', row.noticePeriodDays],
  ] as const
}

function CandidateFacts({ row }: { row: Candidate }) {
  return <dl>{candidateFacts(row).map(([label, detail]) => <div key={label}><dt>{label}</dt><dd>{detail === '' || detail == null ? '—' : detail}</dd></div>)}</dl>
}

function CandidateMoreDetails({ row }: { row: Candidate }) {
  const [expanded, setExpanded] = useState(false)
  return <details className="recruitment-q-candidate-details" onToggle={event => setExpanded(event.currentTarget.open)}><summary>More details</summary>
    {expanded && <CandidateFacts row={row} />}
  </details>
}

function PipelineBadges({ row }: { row: Candidate }) {
  return <div className="recruitment-q-pipeline-badges">
    {(row.currentCtc != null || row.expectedCtc != null) && <Popover trigger="click" placement="top" title="Annual CTC"
      content={<div className="recruitment-q-pipeline-popover">
        <span>Current <strong>{formatCtc(row.currentCtc) || '—'}</strong></span>
        <span>Expected <strong>{formatCtc(row.expectedCtc) || '—'}</strong></span>
      </div>}>
      <button type="button" aria-label={`Annual CTC for ${row.candidateName}`}><RecruitmentCtcBadge>CTC</RecruitmentCtcBadge></button>
    </Popover>}
    {(row.candidateEmail || row.candidatePhone) && <Popover trigger="click" placement="top" title={row.candidateName}
      content={<div className="recruitment-q-pipeline-popover">
        {row.candidateEmail && <a href={`mailto:${row.candidateEmail}`}><MailOutlined /> {row.candidateEmail}</a>}
        {row.candidatePhone && <a href={`tel:${row.candidatePhone}`}><PhoneOutlined /> {row.candidatePhone}</a>}
      </div>}>
      <button type="button" aria-label={`Contact ${row.candidateName}`}><Tag color="blue" icon={row.candidateEmail ? <MailOutlined /> : <PhoneOutlined />}>
        {row.candidateEmail ? 'Email' : 'Phone'}
      </Tag></button>
    </Popover>}
    <Popover trigger="click" placement="right" title={row.candidateName}
      content={<div className="recruitment-q-candidate-details recruitment-q-pipeline-facts"><CandidateFacts row={row} /></div>}>
      <button type="button" className="recruitment-q-pipeline-info" aria-label={`More details for ${row.candidateName}`} title="More details">
        <InfoCircleOutlined />
      </button>
    </Popover>
  </div>
}

function ScoreChip({ score, label, onClick }: { score?: number | null; label: string; onClick?: () => void }) {
  const tone = score == null ? 'muted' : score >= 70 ? 'success' : score >= 40 ? 'warning' : 'danger'
  if (onClick) return <button type="button" className={`recruitment-q-score-chip recruitment-q-action-badge ${tone}`}
    title={label} aria-label={label} onClick={onClick}>{score == null ? '–' : Math.round(score)}</button>
  return <span className={`recruitment-q-score-chip ${tone}`} title={label}>{score == null ? '–' : Math.round(score)}</span>
}

function ScoreRing({ score, label, onClick }: { score?: number | null; label: string; onClick?: () => void }) {
  const tone = score == null ? 'muted' : score >= 70 ? 'success' : score >= 40 ? 'warning' : 'danger'
  const content = <><span className={`recruitment-q-score-ring ${tone}`} style={{
    backgroundImage: `conic-gradient(currentColor ${Math.max(0, Math.min(100, score ?? 0))}%, var(--q-soft) 0)`,
  }}><span>{score == null ? '–' : Math.round(score)}</span></span><small>{label}</small></>
  return onClick ? <button type="button" className="recruitment-q-score-ring-wrap recruitment-q-action-badge" onClick={onClick}>{content}</button>
    : <div className="recruitment-q-score-ring-wrap">{content}</div>
}

function PeopleEmpty({ title, children }: { title: string; children?: string }) {
  return <div className="recruitment-q-glass recruitment-q-rise recruitment-q-people-empty">
    <span className="recruitment-q-people-empty-mark" aria-hidden="true">✦</span>
    <h3>{title}</h3>{children && <p>{children}</p>}
  </div>
}

function scoreLabel(row: Candidate) {
  if (row.profileAtsScore != null) return { text: profileScorePending(row) ? 'Scoring resume…' : 'Profile ATS', tone: 'gold' }
  if (row.atsScore == null) return null
  if (row.quickPassScore == null && /ineligible|noteligible/i.test(row.eligibilityStatus || '')) return { text: 'Ineligible', tone: 'red' }
  if (row.quickPassScore == null && row.eligibilityStatus === 'NeedsReview') return { text: 'Review', tone: 'gold' }
  const pass = row.quickPassScore ?? (row.atsShortlistThreshold || 60)
  const reject = row.quickRejectScore
  if (row.atsScore >= pass) return { text: 'Pass suggested', tone: 'green' }
  if (reject != null && row.atsScore <= reject) return { text: 'Reject suggested', tone: 'red' }
  return { text: 'Review', tone: 'gold' }
}

export default function RecruitmentQPeople({ clientId, clientName, testMeetings, view, positionId, initialApplicationId, onSelectPosition, permissions, refreshKey, onChanged, onPendingChange }: Props) {
  const user = useAuthSession()?.user
  const canManagePipeline = hasRecruitmentPermission(user, 'recruitment.manage')
  const canReadPositions = hasRecruitmentPermission(user, 'recruitment.interview.schedule', 'recruitment.offer.manage',
    'recruitment.proposal.manage', 'recruitment.position.view', 'recruitment.position.manage', 'recruitment.work-order.manage')
  const candidateView = view === 'candidates' || view === 'pipeline'
  const interviewView = view === 'interviews'
  const canReadInterviewQueue = hasRecruitmentPermission(user, 'recruitment.candidate.view', 'recruitment.interview.schedule', 'recruitment.offer.manage', 'recruitment.proposal.manage')
  const canPreviewResume = hasRecruitmentPermission(user, 'attachment.recruitment.view', 'security.manage')
  const [search, setSearch] = useState('')
  const [term, setTerm] = useState('')
  const [stage, setStage] = useState('')
  const [sort, setSort] = useState('newest')
  const [jobTitle, setJobTitle] = useState('')
  const [page, setPage] = useState(1)
  const [pipelineZoom, setPipelineZoom] = useSessionPreference(`recruitment.q:${user?.id}:${clientId}:pipeline-zoom`, 100)
  const [queuePage, setQueuePage] = useState(1)
  const [interviewTab, setInterviewTab] = useState<'waiting' | 'records' | 'selected'>('records')
  const [interviewStatus, setInterviewStatus] = useState('')
  const [reviewFilter, setReviewFilter] = useState<typeof answerReviewFilters[number]['value']>('')
  const [candidateFacets, setCandidateFacets] = useState<{ clientId: number; data: RecruitmentApplicationsPage }>()
  const [positions, setPositions] = useState<RecruitmentOpenPosition[]>([])
  const [interviewRecords, setInterviewRecords] = useState<{ scope: string; refreshKey: number; attempt: number; data: RecruitmentInterviewsPage | null; error: string }>()
  const [interviewAttempt, setInterviewAttempt] = useState(0)
  const [error, setError] = useState('')
  const [working, setBusy] = useState(false)
  const [loadedApplication, setLoadedApplication] = useState('')
  const [scoringId, setScoringId] = useState<number>()
  const [editorState, setEditorState] = useState({ dirty: false, busy: false })
  const [addOpen, setAddOpen] = useState(false)
  const [bulkCandidatesOpen, setBulkCandidatesOpen] = useState(false)
  const [intakeOpen, setIntakeOpen] = useState(false)
  const [intakeBusy, setIntakeBusy] = useState(false)
  const [intakePending, setIntakePending] = useState(false)
  const [uploadFor, setUploadFor] = useState<Candidate | null>(null)
  const [draftFor, setDraftFor] = useState<{ row: Candidate; saved?: { draft: ProfileResumeDraft; company?: string } } | null>(null)
  const [resume, setResume] = useState<{ row: Candidate; publicId?: string } | null>(null)
  const [profile, setProfile] = useState<{ row: Candidate; detail: RecruitmentCandidateDetail } | null>(null)
  const [profileTab, setProfileTab] = useState('overview')
  const [planning, setPlanning] = useState(false)
  const [studio, setStudio] = useState(false)
  const needsPositionOptions = candidateView || planning || studio
  const [dragging, setDragging] = useState<number | null>(null)
  const [dropLane, setDropLane] = useState<BoardLane['key'] | null>(null)
  const [legacyPipeline, setLegacyPipeline] = useState<{ scope: string; layout: RecruitmentApplicationsPipelineLayout | null }>()
  const [landed, setLanded] = useState<number | null>(null)
  const [move, setMove] = useState<Move | null>(null)
  const [reason, setReason] = useState('')
  const moveInFlight = useRef(false)
  const [schedule, setSchedule] = useState<{ row: Candidate; interview?: RecruitmentInterview; mode?: 'schedule' | 'decision' } | null>(null)
  const [feedbackInterview, setFeedbackInterview] = useState<RecruitmentInterview | null>(null)
  const [interviewDetails, setInterviewDetails] = useState<RecruitmentInterview | null>(null)
  const [interviewReview, setInterviewReview] = useState<{
    clientId: number; applicationId: number; candidateId: number; initialInterviewId?: number; initialRound?: RecruitmentInterview
  }>()
  const [atsReview, setAtsReview] = useState<{ row: Candidate; mode: 'score' | 'review' } | null>(null)
  const [candidateEdit, setCandidateEdit] = useState<Candidate | null>(null)
  const [makeOffer, setMakeOffer] = useState<{ row: Candidate; offer?: RecruitmentOffer } | null>(null)
  const [release, setRelease] = useState<RecruitmentOffer | null>(null)
  const includeFacets = page === 1 && !term && !stage && !jobTitle && sort === 'newest'
  // The initial read supplies filters. Paging and searching do not have to rebuild client-wide facets.
  const canReviewAts = Boolean(user?.permissions.some(permission => ['recruitment.manage', 'settings.manage'].includes(permission.toLowerCase())))
  const canUpload = (row: Candidate) => row.clientId === clientId && !row.isInGlobalTalentPool &&
    (canReviewAts || hasRecruitmentPermission(user, 'attachment.recruitment.upload'))
  const canReadDraft = (row: Candidate) => canReviewAts && !row.isInGlobalTalentPool && row.clientId === clientId
  const needsProfileCheck = (row: Candidate) => canReadDraft(row) && !row.resumeId && (row.atsScore == null || row.profileAtsScore != null)
  const includeStageMoves = (view === 'candidates' && canReviewAts) || (view === 'pipeline' && canManagePipeline)
  const canReviewRounds = permissions.canScheduleInterview || hasRecruitmentPermission(user, 'recruitment.interview.panel')
  // The applications endpoint includes interview history flags with stage moves.
  // Request them for schedulers without changing who can move an application.
  const includeHistory = includeStageMoves || permissions.canScheduleInterview
  const applicationKey = candidateView && initialApplicationId && clientId ? `${clientId}:${initialApplicationId}:${includeStageMoves}` : ''
  const busy = working || (!!applicationKey && loadedApplication !== applicationKey)
  const query = useMemo(() => candidateView && clientId > 0 ? { clientId, page, pageSize, positionId: positionId || undefined, includeFacets, includeStageMoves: includeHistory || undefined,
    includePipelineLayout: view === 'pipeline' || undefined,
    search: term || undefined, stage: stage || undefined, sort: view === 'candidates' ? sort : undefined,
    columnFilters: jobTitle && !positionId ? JSON.stringify({ positionTitle: [jobTitle] }) : undefined }
    : null, [candidateView, clientId, page, positionId, stage, term, sort, jobTitle, view, includeFacets, includeHistory])
  const applications = useRecruitmentApplicationsPage(query)
  const timings = useRecruitmentPipelineTimings(view === 'pipeline' && canManagePipeline && applications.facets?.total ? clientId : 0, positionId, applications.revision)
  const pipelineScope = `${clientId}:${positionId}`
  const savedLegacyPipeline = legacyPipeline?.scope === pipelineScope ? legacyPipeline : undefined
  const needsLegacyLayout = view === 'pipeline' && !!applications.data && !applications.data.pipelineLayout && !applications.loading
  const loadingLegacyLayout = needsLegacyLayout && !savedLegacyPipeline
  useEffect(() => {
    if (!loadingLegacyLayout) return
    const controller = new AbortController()
    void getLegacyRecruitmentPipelineLayout(clientId, positionId, user, controller.signal)
      .then(layout => { if (!controller.signal.aborted) setLegacyPipeline({ scope: pipelineScope, layout }) })
      .catch(() => { if (!controller.signal.aborted) setLegacyPipeline({ scope: pipelineScope, layout: null }) })
    return () => controller.abort()
  }, [clientId, loadingLegacyLayout, pipelineScope, positionId, user])
  const showInterviewQueue = interviewView && canReadInterviewQueue && interviewTab !== 'records'
  const showSelectedInterviews = showInterviewQueue && interviewTab === 'selected'
  const showInterviewRecords = interviewView && !showInterviewQueue
  const interviewScope = JSON.stringify([clientId, page, interviewStatus, term, reviewFilter])
  const currentInterviews = interviewRecords?.scope === interviewScope ? interviewRecords : undefined
  const listLoading = showInterviewRecords && (!currentInterviews || currentInterviews.refreshKey !== refreshKey || currentInterviews.attempt !== interviewAttempt)
  const interviewListError = !listLoading ? currentInterviews?.error : ''
  const interviewQueue = useMemo(() => showInterviewQueue && clientId > 0
    ? { clientId, page: queuePage, pageSize, search: term || undefined, quickFilter: showSelectedInterviews ? 'interview-skipped' : 'interview-queue', includeFacets: false }
    : null, [showInterviewQueue, showSelectedInterviews, clientId, queuePage, term])
  const shortlist = useRecruitmentApplicationsPage(interviewQueue)
  const reload = applications.reload
  const reloadShortlist = shortlist.reload
  // Refresh only when a queued replacement finishes, without blanking the candidate list on each poll.
  const pendingId = [profile?.row, ...applications.data?.rows ?? [], ...shortlist.data?.rows ?? []]
    .find(row => row && row.clientId === clientId && profileScorePending(row))?.id
  const openProfileId = profile?.row.id
  useEffect(() => {
    if (!pendingId) return
    const controller = new AbortController()
    let timer: number
    let attempts = 0
    let failures = 0
    async function check() {
      if (controller.signal.aborted || !pendingId) return
      const result = await getApplicationsPage({ clientId, applicationId: pendingId, pageSize: 1, includeFacets: false,
        includeStageMoves: includeStageMoves || undefined }, { signal: controller.signal }).catch(() => null)
      if (controller.signal.aborted) return
      const latest = result?.data?.rows.find(row => row.id === pendingId && row.clientId === clientId)
      if (!latest && (result?.ok || ++failures >= 3)) return
      if (latest) failures = 0
      if (!latest || profileScorePending(latest)) {
        timer = window.setTimeout(check, Math.min(15000, 3000 + 1000 * ++attempts))
        return
      }
      setDraftFor(current => current?.row.id === pendingId ? { ...current, row: latest } : current)
      reload()
      reloadShortlist()
      if (openProfileId === pendingId) {
        const detail = await getCandidate(latest.candidateId).catch(() => null)
        if (!controller.signal.aborted) setProfile(current => current?.row.id === pendingId
          ? { row: latest, detail: detail ?? current.detail } : current)
      }
    }
    timer = window.setTimeout(check, 2500)
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [pendingId, clientId, includeStageMoves, reload, reloadShortlist, openProfileId])
  const previousRefresh = useRef(refreshKey)
  const facets = applications.data?.filterOptions?.currentStage ? applications.data : candidateFacets?.clientId === clientId ? candidateFacets.data : null
  const intakeClientName = clientName || applications.data?.rows[0]?.clientName || 'Current client'
  const intakeClients = useMemo(() => [{ id: clientId, name: intakeClientName, code: '', contactPerson: '', email: '', phone: '', address: '', logoDataUrl: '', payScheduleJson: '', isActive: true }], [clientId, intakeClientName])

  if (applications.data?.filterOptions?.currentStage && candidateFacets?.data !== applications.data)
    setCandidateFacets({ clientId, data: applications.data })

  useEffect(() => {
    if (search.trim() === term) return
    const timer = window.setTimeout(() => { setTerm(search.trim()); setPage(1); setQueuePage(1) }, 200)
    return () => window.clearTimeout(timer)
  }, [search, term])

  useEffect(() => {
    if (previousRefresh.current === refreshKey) return
    previousRefresh.current = refreshKey
    if (clientId > 0 && candidateView) reload()
    if (clientId > 0 && showInterviewQueue) reloadShortlist()
  }, [clientId, candidateView, showInterviewQueue, refreshKey, reload, reloadShortlist])

  useEffect(() => {
    if (!candidateView || !initialApplicationId || !clientId) return
    const controller = new AbortController()
    const options = { ...quiet, signal: controller.signal }
    async function read() {
      const result = await getApplicationsPage({ clientId, applicationId: initialApplicationId, pageSize: 1, includeFacets: false, includeStageMoves: includeStageMoves || undefined }, options)
      const row = result.data?.rows.find(item => item.id === initialApplicationId && item.clientId === clientId)
      if (controller.signal.aborted) return
      if (!row) { setError('Candidate application could not be found.'); return }
      const detail = await getCandidate(row.candidateId)
      if (controller.signal.aborted) return
      if (detail) { setError(''); setProfile({ row, detail }); setProfileTab('overview') }
      else setError('Candidate details could not be loaded.')
    }
    void read().catch(() => { if (!controller.signal.aborted) setError('Candidate details could not be loaded.') })
      .finally(() => { if (!controller.signal.aborted) setLoadedApplication(applicationKey) })
    return () => controller.abort()
  }, [candidateView, clientId, initialApplicationId, includeStageMoves, applicationKey])

  useEffect(() => {
    if (!clientId || !needsPositionOptions || !canReadPositions) return
    const controller = new AbortController()
    void getRecruitmentOpenPositions(clientId, { ...quiet, optionsOnly: true, signal: controller.signal })
      .then(rows => { if (!controller.signal.aborted) setPositions(rows) })
    return () => controller.abort()
  }, [clientId, needsPositionOptions, canReadPositions])

  useEffect(() => {
    if (!clientId || !showInterviewRecords) return
    const controller = new AbortController()
    const finish = (data: RecruitmentInterviewsPage | null, error = '') => {
      if (!controller.signal.aborted) setInterviewRecords({ scope: interviewScope, refreshKey, attempt: interviewAttempt, data, error })
    }
    let timer: number | undefined
    let watchRooms = false
    let loading = false
    const load = async () => {
      if (loading || controller.signal.aborted) return
      loading = true
      window.clearTimeout(timer)
      try {
        const result = await getInterviewsPage({ clientId, groupByApplication: true, page, pageSize, search: term || undefined,
          status: interviewStatus || undefined, review: reviewFilter || undefined }, { signal: controller.signal })
        if (result.ok && Array.isArray(result.data?.rows)) {
          finish(result.data)
          watchRooms = result.data.rows.some(r => r.answerReview?.pending || (!r.roomClosed && isFrevoInterview(r.mode, r.locationOrLink)))
        } else if (!watchRooms) finish(null, result.error || 'Interviews could not be loaded.')
      } catch {
        if (!watchRooms) finish(null, 'Interviews could not be loaded.')
      } finally {
        loading = false
        if (watchRooms && !controller.signal.aborted && !document.hidden) timer = window.setTimeout(load, 15000)
      }
    }
    const visibility = () => {
      if (document.hidden) window.clearTimeout(timer)
      else if (watchRooms) void load()
    }
    void load()
    document.addEventListener('visibilitychange', visibility)
    return () => { controller.abort(); window.clearTimeout(timer); document.removeEventListener('visibilitychange', visibility) }
  }, [clientId, interviewAttempt, interviewScope, interviewStatus, page, refreshKey, reviewFilter, showInterviewRecords, term])

  useEffect(() => {
    onPendingChange?.({ dirty: editorState.dirty || intakePending || Boolean(reason.trim()), busy: editorState.busy || intakeBusy || busy })
  }, [editorState, intakePending, intakeBusy, busy, onPendingChange, reason])

  const changed = onChanged
  const closeEditor = () => { setEditorState({ dirty: false, busy: false }); setSchedule(null); setMakeOffer(null); setRelease(null) }
  const closeAtsReview = () => { setEditorState({ dirty: false, busy: false }); setAtsReview(null) }
  const closeCandidateEdit = () => { setEditorState({ dirty: false, busy: false }); setCandidateEdit(null) }
  const pickJob = (value: number | string | undefined) => {
    setStage(''); setPage(1); setJobTitle(typeof value === 'string' ? value : '')
    if (typeof value === 'number' && value !== positionId) onSelectPosition(value)
    else if (typeof value !== 'number' && positionId) onSelectPosition(0)
  }

  async function loadOptions(row: Candidate): Promise<{ options: QuickMove[]; error?: string }> {
    if (!row.pipelineInstanceId) {
      const result = await getApplicationDecisionOptions(row)
      return { options: result.data.map(option => ({ ...option, target: transitionLane(option.stage || '', option.label) })),
        error: result.ok ? undefined : result.error || 'Could not load available moves.' }
    }
    const result = await getJsonResult<RecruitmentPipelineTransition[]>(`/api/recruitment-orchestration/applications/${row.id}/transitions`, [], quiet)
    return { options: result.data.map(option => ({
      value: `transition:${option.id}`, transitionId: option.id, label: option.actionLabel, requiresReason: option.requiresReason,
      target: transitionLane(option.toStageCode, option.actionLabel), targetStageId: option.toStageId,
    })), error: result.ok ? undefined : result.error || 'Could not load available moves.' }
  }

  async function openMove(row: Candidate, target?: Lane | RecruitmentApplicationsPipelineStage) {
    setReason(''); setMove({ row, options: [], loading: true })
    try {
      const { options, error: moveError } = await loadOptions(row)
      const allowedTargets = target ? options.filter(option => typeof target === 'string' ? option.target === target : option.targetStageId === target.id) : options
      if (target && allowedTargets.length === 1 && !allowedTargets[0].requiresReason && !sensitiveMove(allowedTargets[0]) && !moveError) {
        const result = await recordApplicationDecision(row.id, allowedTargets[0], '', true)
        if (result.ok) {
          setMove(null); setLanded(row.id); changed()
          const reply = result.data && ('message' in result.data ? result.data.message : '')
          void message.success(reply || 'Candidate moved.')
          return
        }
        setMove({ row, options: allowedTargets, selected: allowedTargets[0], loading: false, error: result.error || 'Could not move this candidate.' })
        return
      }
      const dropError = target && !allowedTargets.length && !moveError ? `This candidate cannot move directly to ${typeof target === 'string' ? target : target.stageName}. Choose an available step.` : undefined
      setMove(current => current?.row.id === row.id ? { ...current, options: allowedTargets.length ? allowedTargets : options,
        selected: target && allowedTargets.length === 1 ? allowedTargets[0] : undefined, loading: false, error: moveError || dropError } : current)
    } catch {
      setMove(current => current?.row.id === row.id ? { ...current, loading: false, error: 'Could not load available moves.' } : current)
    }
  }

  async function applyMove(row: Candidate, option: QuickMove, note: string) {
    if (busy || moveInFlight.current) return
    moveInFlight.current = true
    setBusy(true)
    try {
      const result = await recordApplicationDecision(row.id, option, note, true)
      if (!result.ok) { showMoveError(result.error || 'Could not move this candidate.'); return }
      const reply = result.data && ('message' in result.data ? result.data.message : '')
      void message.success(reply || 'Candidate moved.')
      setLanded(row.id)
      setMove(null); setReason(''); changed()
      if (profile?.row.id === row.id || atsReview?.row.id === row.id) await refreshCandidate(row)
    } catch {
      showMoveError('Could not move this candidate. Refresh the current step before retrying.')
    } finally { moveInFlight.current = false; setBusy(false) }

    function showMoveError(error: string) {
      if (move?.row.id === row.id) setMove({ ...move, error })
      else void message.error(error)
    }
  }

  function saveMove() {
    if (!move?.selected || move.selected.requiresReason && !reason.trim()) return
    void applyMove(move.row, move.selected, reason.trim())
  }

  function chooseInlineMove(row: Candidate, option: QuickMove) {
    if (busy || move || applications.loading || option.pendingApproval) return
    if (option.requiresReason || sensitiveMove(option)) {
      setReason('')
      setMove({ row, options: [option], selected: option, loading: false })
    } else void applyMove(row, option, '')
  }

  async function viewCandidate(row: Candidate) {
    setBusy(true); setError('')
    try {
      const { data: detail } = await getJsonResult<RecruitmentCandidateDetail | null>(`/api/recruitment/candidates/${row.candidateId}`, null, quiet)
      if (!detail) { setError('Candidate details could not be loaded.'); return }
      setProfile({ row, detail }); setProfileTab('overview')
    } finally { setBusy(false) }
  }

  function showResume(row: Candidate) {
    const file = profile?.row.id === row.id ? resumeForApplication(row, profile.detail.resumes) : undefined
    setResume({ row, publicId: file?.attachmentPublicId })
  }

  async function applicationFor(id: number) {
    const result = await getApplicationsPage({ clientId, applicationId: id, pageSize: 1, includeFacets: false, includeStageMoves: includeStageMoves || undefined })
    return result.ok ? result.data?.rows.find(row => row.id === id && row.clientId === clientId) : undefined
  }

  async function refreshCandidate(row: Candidate) {
    const [latest, detail] = await Promise.all([applicationFor(row.id), profile?.row.id === row.id ? getCandidate(row.candidateId) : null])
    if (!latest) return
    setAtsReview(current => current?.row.id === row.id ? { ...current, row: latest } : current)
    setProfile(current => current?.row.id === row.id ? { row: latest, detail: detail || current.detail } : current)
  }

  async function refreshInterview(item: RecruitmentInterview) {
    changed()
    if (profile?.row.id === item.applicationId) await refreshCandidate(profile.row)
  }

  async function openInterview(item: RecruitmentInterview, mode?: 'schedule' | 'decision' | 'next') {
    setBusy(true); setError('')
    try {
      const row = await applicationFor(item.applicationId)
      if (row) { setInterviewDetails(null); setSchedule(mode === 'next' ? { row } : { row, interview: item, mode }) }
      else setError('The interview application is outside this view.')
    } finally { setBusy(false) }
  }

  async function openInterviewResume(item: RecruitmentInterview) {
    setBusy(true); setError('')
    try {
      const row = await applicationFor(item.applicationId)
      if (row && hasResume(row)) showResume(row)
      else if (row && canUpload(row)) setUploadFor(row)
      else setError('No resume is available for this interview application.')
    } finally { setBusy(false) }
  }

  async function openOffer(row: Candidate, offer?: RecruitmentOffer) {
    setBusy(true); setError('')
    try {
      const detail = offer ? null : await getCandidate(row.candidateId)
      if (!offer && !detail) { setError('The candidate’s existing offers could not be checked.'); return }
      const existing = offer ?? detail?.offers.find(item => item.applicationId === row.id && !['Rejected', 'Withdrawn', 'Expired'].includes(item.status))
      if (!existing || existing.status === 'Draft') { setMakeOffer({ row, offer: existing }); return }
      if (permissions.canIssueOffers && ['Approved', 'Pending Candidate'].includes(existing.status) && canSend(existing)) setRelease(existing)
      else if (detail && (existing.offerLetterAttachmentPublicId || existing.lastSentOfferDocumentPublicId)) {
        setProfile({ row, detail }); setProfileTab('offers')
      }
      else setError(`This candidate’s existing offer is ${existing.status.toLowerCase()}.`)
    } finally { setBusy(false) }
  }

  async function editOffer(offer: RecruitmentOffer) {
    setBusy(true); setError('')
    try {
      const row = await applicationFor(offer.applicationId)
      if (row) setMakeOffer({ row, offer })
      else setError('The offer application is outside this view.')
    } finally { setBusy(false) }
  }

  async function runScore(row: Candidate) {
    if (scoringId != null) return
    setScoringId(row.id)
    try {
      if ((await scoreApplication(row.id)).ok) {
        changed()
        if (profile?.row.id === row.id || atsReview?.row.id === row.id) await refreshCandidate(row)
      }
    } finally { setScoringId(undefined) }
  }

  const positionOptions = useMemo(() => [...new Map(positions.filter(row => row.clientId === clientId).map(row => [row.id, {
    value: row.id, title: row.positionTitle, code: positionCode(row.id, row.positionCode), location: row.jobLocation,
  }])).values()], [positions, clientId])
  const selectedApplicationJob = positionId > 0 && !positionOptions.some(option => option.value === positionId)
    ? applications.data?.rows.find(row => row.positionId === positionId) : undefined
  const jobOptions = [{ value: '', title: 'All jobs' }, ...positionOptions,
    ...(selectedApplicationJob ? [{ value: positionId, title: selectedApplicationJob.positionTitle, code: positionCode(positionId, selectedApplicationJob.positionCode) }] : []),
    ...(positionOptions.length ? [] : (facets?.filterOptions?.positionTitle ?? []).map(title => ({ value: title, title, location: 'All positions with this title' }))),
  ]

  function stepButton(row: Candidate) {
    const lane = recruitmentQLane(row.currentStage, row.currentStatus)
    const name = row.currentStage || lane
    if (view === 'candidates') return <CandidateStepBadges key={`${row.id}:${row.currentStage}:${row.lastStageChangedAt}`} row={row}
      canMove={includeStageMoves && canMoveFrom(lane)} disabled={busy || Boolean(move) || applications.loading}
      loadOptions={() => loadOptions(row)} onChoose={choice => chooseInlineMove(row, choice)} />
    return canManagePipeline && canMoveFrom(lane)
      ? <Button className="recruitment-q-step-button recruitment-q-press" aria-label={`Move ${row.candidateName}, currently ${name}`}
        onClick={() => void openMove(row)} disabled={busy || Boolean(move)}><span>{name}</span><DownOutlined /></Button>
      : <span className={`recruitment-q-lane-chip ${laneStyles[lane]}`}>{name}</span>
  }

  function candidateActions(row: Candidate) {
    const lane = recruitmentQLane(row.currentStage, row.currentStatus)
    const interviewAction = row.activeInterviewId && row.activeInternalRoom
      ? { key: 'room', label: <Link to={`/recruitment/interview-session/${row.activeInterviewId}`}>Open room</Link> }
      : { key: 'interview', label: candidateRoundAction(row), onClick: () => setSchedule({ row }) }
    const actions = [
      { key: 'profile', label: 'View candidate', onClick: () => void viewCandidate(row) },
      ...(view === 'candidates' && includeStageMoves && canMoveFrom(lane) ? [{ key: 'decisions', label: 'Other decisions', onClick: () => void openMove(row) }] : []),
      ...(row.hasProfileDraft && canReadDraft(row) ? [{ key: 'draft', label: 'View resume draft', onClick: () => setDraftFor({ row }) }] : []),
      ...(canPreviewResume && hasResume(row) ? [{ key: 'resume', label: 'View resume', onClick: () => showResume(row) }] : []),
      ...((!hasResume(row) || row.hasProfileDraft) && canUpload(row) && !profileScorePending(row)
        ? [{ key: 'upload', label: row.resumeId ? 'Replace resume' : 'Upload resume', onClick: () => setUploadFor(row) }] : []),
      ...(permissions.canScheduleInterview && candidateRoundAction(row) && (row.isInterviewReady || lane === 'Interview') ? [interviewAction] : []),
      ...(permissions.canManageOffers && lane === 'Offer' ? [{ key: 'offer', label: 'Make offer letter', onClick: () => void openOffer(row) }] : []),
      ...(canManagePipeline && canScore(row) && canMoveFrom(lane) ? [{ key: 'score', label: 'Score resume', disabled: scoringId != null, onClick: () => void runScore(row) }] : []),
    ]
    return <Dropdown trigger={['click']} menu={{ items: actions }} placement="bottomRight"><Button type="text"
      size="small" className="recruitment-q-press" icon={<EllipsisOutlined />} aria-label={`Actions for ${row.candidateName}`} disabled={busy} /></Dropdown>
  }

  function resumeButton(row: Candidate, iconOnly = false) {
    if (!hasResume(row) && row.hasProfileDraft && canReadDraft(row)) return <Button size="small" type={iconOnly ? 'text' : 'default'}
      aria-label={`View resume draft for ${row.candidateName}`} title="View FrevOne resume draft" icon={<FileTextOutlined />}
      onClick={() => setDraftFor({ row })}>{!iconOnly && 'View resume draft'}</Button>
    if (!hasResume(row)) return canUpload(row) ? <Button className="q-resume-missing" size="small" icon={<UploadOutlined />}
      aria-label={`Upload resume for ${row.candidateName}`} title="No resume · Upload resume" onClick={() => setUploadFor(row)}>{!iconOnly && 'Upload resume'}</Button> : null
    return canPreviewResume && hasResume(row) ? <Button type={iconOnly ? 'text' : 'default'} size="small" icon={<FileSearchOutlined />}
      aria-label={`View resume for ${row.candidateName}`} title={iconOnly ? 'View resume' : undefined} onClick={() => showResume(row)}>{!iconOnly && 'View resume'}</Button> : null
  }

  function candidateEditButton(row: Candidate, iconOnly = false) {
    return canReviewAts && !row.isInGlobalTalentPool && row.clientId === clientId ? <Button size="small" className="recruitment-q-record-edit"
      icon={<EditOutlined />} title={iconOnly ? 'Edit candidate' : undefined} disabled={busy} aria-label={`Edit candidate ${row.candidateName}`} onClick={() => setCandidateEdit(row)}>{!iconOnly && 'Edit'}</Button> : null
  }

  function reviewRoundsButton(row: Candidate, current?: RecruitmentInterview) {
    if (!canReviewRounds || row.clientId !== clientId || row.id <= 0 || row.candidateId <= 0 ||
      !(current || row.hasPriorInterview || row.activeInterviewId)) return null
    return <Button size="small" className="recruitment-q-review-rounds" icon={<FileSearchOutlined />} disabled={busy}
      aria-label={`Review interviews for ${row.candidateName} · ${row.positionTitle}`}
      onClick={() => setInterviewReview({ clientId, applicationId: row.id, candidateId: row.candidateId,
        initialInterviewId: current?.id ?? row.activeInterviewId ?? undefined, initialRound: current })}>{current ? 'Interview review' : 'Interviews'}</Button>
  }

  function atsScoreBadge(row: Candidate) {
    if (row.profileAtsScore != null) return <ScoreChip score={row.profileAtsScore}
      label={`Profile ATS score ${Math.round(row.profileAtsScore)} for ${row.candidateName}`}
      onClick={canReadDraft(row) ? () => setDraftFor({ row }) : undefined} />
    const imported = row.importedAtsScore != null && row.atsScore === row.importedAtsScore && !row.atsOverridden
    if (view !== 'pipeline' && imported)
      return <Tag title="Score supplied in the bulk candidate workbook">{row.importedAtsScore} · Imported</Tag>
    const label = row.atsScore == null ? `View ATS assessment for ${row.candidateName}` : `${imported ? 'Imported ' : ''}ATS score ${Math.round(row.atsScore)} for ${row.candidateName}`
    return <ScoreChip score={row.atsScore} label={label} onClick={() => setAtsReview({ row, mode: 'score' })} />
  }

  function atsSuggestionBadge(row: Candidate, compact = false) {
    if (row.profileAtsScore != null || (row.hasProfileDraft && row.atsScore == null)) {
      const label = profileScorePending(row) ? 'Scoring resume…' : row.profileAtsScore != null ? 'Profile ATS' : 'Resume draft'
      return canReadDraft(row) ? <button type="button" className="recruitment-q-score-suggestion recruitment-q-action-badge q-profile-action"
        onClick={() => setDraftFor({ row })}>{label}</button> : <span>{label}</span>
    }
    if (needsProfileCheck(row)) return <button type="button" className="recruitment-q-score-suggestion recruitment-q-action-badge q-profile-action"
      onClick={() => setAtsReview({ row, mode: 'review' })}>Check profile</button>
    const suggestion = scoreLabel(row)
    return suggestion ? <button type="button" className={`recruitment-q-score-suggestion recruitment-q-action-badge ${suggestion.tone}`}
      title={suggestion.text} aria-label={`${suggestion.text} ATS assessment for ${row.candidateName}`} onClick={() => setAtsReview({ row, mode: 'review' })}>
      {compact && suggestion.text.endsWith(' suggested') ? <>{suggestion.text.split(' ')[0]}<span> suggested</span></> : suggestion.text}
    </button> : '—'
  }

  function candidateRow(row: Candidate) {
    const experience = row.candidateExperienceMonths && ` · ${Number((row.candidateExperienceMonths / 12).toFixed(1))} yrs`
    const lane = recruitmentQLane(row.currentStage, row.currentStatus)
    return <li key={row.id} className="recruitment-q-candidate-row recruitment-q-glass recruitment-q-water-card" data-candidate-outcome={lane === 'Not selected' ? 'not-selected' : undefined}>
      <RecruitmentQProgressWater percent={stageFill[lane]} tone={lane === 'Not selected' ? 'red' : 'aqua'} status={row.currentStage || lane} />
      <button className="recruitment-q-person-name recruitment-q-candidate-identity" type="button" onClick={() => void viewCandidate(row)} disabled={busy}>
        <strong>{row.candidateName}</strong><span>{row.candidateEmail || row.candidateCode}{experience || ''}</span>
      </button>
      <span className="recruitment-q-candidate-job recruitment-q-row-truncate" title={row.positionTitle}>{row.positionTitle}</span>
      <span className="recruitment-q-candidate-score" data-caption="ATS score">{atsScoreBadge(row)}</span>
      <span className="recruitment-q-candidate-suggestion" data-caption="Suggestion">{atsSuggestionBadge(row)}</span>
      <div className="recruitment-q-candidate-step" data-caption="Step">{stepButton(row)}</div>
      <time className="recruitment-q-candidate-applied recruitment-q-person-subtitle" dateTime={row.appliedAt || undefined} data-caption="Applied">{formatDate(row.appliedAt)}</time>
      <span className="recruitment-q-candidate-actions">{candidateEditButton(row)}{resumeButton(row, true)}{candidateActions(row)}
        {reviewRoundsButton(row)}
        {!hasResume(row) && <small className="q-no-resume">{row.hasProfileDraft ? 'Draft resume' : 'No resume'}</small>}</span>
      <CandidateMoreDetails row={row} />
    </li>
  }

  function canDropOn(row: Candidate | undefined, lane: BoardLane) {
    if (!row || !canManagePipeline || move || busy || lane.rows.some(item => item.id === row.id)) return false
    return lane.stage ? lane.stage.cardScope === 'Application' && row.pipelineVersionId === lane.stage.pipelineVersionId
      : canMoveFrom(recruitmentQLane(row.currentStage, row.currentStatus))
  }

  function dropOn(event: DragEvent, lane: BoardLane, rows: Candidate[]) {
    event.preventDefault()
    const id = Number(event.dataTransfer.getData('text/plain')) || dragging
    setDropLane(null); setDragging(null)
    const row = rows.find(item => item.id === id)
    if (row && canDropOn(row, lane)) void openMove(row, lane.stage ?? (typeof lane.key === 'string' ? lane.key : undefined))
  }

  function pipelineCard(row: Candidate, stage?: RecruitmentApplicationsPipelineStage, allowDrag = true) {
    const terminal = stage?.isTerminal ?? !canMoveFrom(recruitmentQLane(row.currentStage, row.currentStatus))
    const canDrag = allowDrag && canManagePipeline && !terminal && !busy && !move
    const identity = positionId || jobTitle ? row.applicationCode : row.positionTitle
    return <article key={row.id} className={`recruitment-q-glass-strong recruitment-q-pipeline-card ${dragging === row.id ? 'dragging' : ''} ${landed === row.id ? 'landed' : ''}`}
      draggable={canDrag} onDragStart={event => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', String(row.id)); setDragging(row.id) }}
      onDragEnd={() => { setDragging(null); setDropLane(null) }}>
      <div className="recruitment-q-pipeline-card-title">
        <button className="recruitment-q-person-name" type="button" disabled={busy} title={row.candidateName} onClick={() => void viewCandidate(row)}>
          <strong>{row.candidateName}</strong>
        </button>
        {candidateActions(row)}
      </div>
      <div className="recruitment-q-pipeline-job" title={identity}>{identity || row.applicationCode}</div>
      <div className="recruitment-q-pipeline-score">
        <span>ATS {atsScoreBadge(row)}</span>
        {row.atsScore != null && atsSuggestionBadge(row, true)}
      </div>
      <PipelineSla row={row} timing={timings?.get(row.id)} terminal={terminal} />
      <PipelineBadges row={row} />
      <div className="recruitment-q-candidate-actions">
        {!allowDrag && <span className="recruitment-q-pipeline-current">{row.currentStage}</span>}
        {!terminal && canManagePipeline && <PipelineMove key={`${row.id}:${row.currentStage}:${row.lastStageChangedAt}:${applications.revision}`}
          row={row} disabled={busy || Boolean(move) || applications.loading || Boolean(dragging)}
          loadOptions={() => loadOptions(row)} onChoose={choice => chooseInlineMove(row, choice)} />}
        {candidateEditButton(row, true)}{resumeButton(row, true)}
      </div>
    </article>
  }

  if (!clientId) return <PeopleEmpty title="Choose a client" />
  const rows = applications.data?.rows ?? []
  const interviewRows = groupInterviewRecords(currentInterviews?.data?.rows.filter(row => row.clientId === clientId) ?? [])
  const interviewStatuses = currentInterviews?.data?.statuses ?? Object.keys(interviewStatusLabels)
  const waitingRows = shortlist.data?.rows.filter(row => row.clientId === clientId) ?? []
  const waitingLoading = shortlist.loading
  const total = candidateView ? applications.data?.total ?? 0 : showInterviewRecords ? currentInterviews?.data?.total ?? 0 : 0
  const currentPage = (candidateView ? applications.data?.page : currentInterviews?.data?.page) ?? page
  const titles = { candidates: 'Candidates', pipeline: 'Pipeline', interviews: 'Interviews' }
  const canDragPipelineCards = canManagePipeline && (applications.data?.pipelineLayout || savedLegacyPipeline?.layout?.hasConfiguredPipeline === false)
  const subtitles = { candidates: 'Everyone who applied, with their scores and current step.', pipeline: canDragPipelineCards ? 'Drag a card or hover over Move.' : '',
    interviews: '' }
  const busyList = candidateView ? applications.loading : listLoading
  const resultsError = error || (candidateView ? applications.error : '')

  function renderPipelineBoard() {
    const exactLayout = applications.data?.pipelineLayout
    const layout = exactLayout ?? savedLegacyPipeline?.layout
    const draggingRow = rows.find(row => row.id === dragging)
    if (!layout) return busyList || resultsError || loadingLegacyLayout ? null : <>
      <Alert type="warning" showIcon message="Pipeline configuration is unavailable." description="You can still review the candidates and their current stages." />
      {!!rows.length && <div className="recruitment-q-pipeline-unassigned">{rows.map(row => pipelineCard(row, undefined, false))}</div>}
    </>
    if (!layout.hasConfiguredPipeline) return renderBoard('Default pipeline', lanes.map(lane => ({
      key: lane, title: lane, tone: laneStyles[lane], rows: rows.filter(row => recruitmentQLane(row.currentStage, row.currentStatus) === lane),
    })))

    const stages = layout.pipelines.flatMap(pipeline => pipeline.stages)
    const stageByCandidate = new Map(rows.map(row => {
      const candidatesStage = row.currentPipelineStageId
      if (candidatesStage) return [row.id, candidatesStage]
      if (exactLayout || !row.pipelineInstanceId || !row.currentStage) return [row.id, undefined]
      const name = row.currentStage.trim().toLowerCase()
      const matches = stages.filter(stage => stage.cardScope === 'Application' && stage.stageName.trim().toLowerCase() === name)
      return [row.id, matches.length === 1 ? matches[0].id : undefined]
    }))
    const assigned = new Set(stages.map(stage => stage.id))
    const unassigned = rows.filter(row => !assigned.has(stageByCandidate.get(row.id) ?? 0))
    return <>
      {layout.pipelines.map(pipeline => {
        const positions = pipeline.stages.filter(stage => stage.cardScope === 'Position' && !rows.some(row => stageByCandidate.get(row.id) === stage.id))
        const candidateStages = pipeline.stages.filter(stage => !positions.includes(stage))
        return <section className="recruitment-q-pipeline-section" key={pipeline.versionId}>
          <header>
            <h2>{pipeline.pipelineName}</h2>
            {pipeline.status === 'Draft' && <Tag>Draft</Tag>}{pipeline.status === 'Retired' && <Tag>Earlier version</Tag>}
            {!!positions.length && <div className="recruitment-q-position-stages">Position stages
              {positions.map(stage => <span key={stage.id}>{stage.stageName}</span>)}
            </div>}
          </header>
          {renderBoard(pipeline.pipelineName, candidateStages.map(stage => ({
            key: stage.id, title: stage.stageName, tone: laneStyles[recruitmentQLane(stage.stageName, stage.stageType)], stage,
            rows: rows.filter(row => stageByCandidate.get(row.id) === stage.id),
          })))}
        </section>
      })}
      {!layout.pipelines.length && <PeopleEmpty title="No pipeline stages available" />}
      {!!unassigned.length && <section className="recruitment-q-pipeline-section">
        <h2>{unassigned.every(row => !row.pipelineInstanceId) ? 'Unassigned candidates' : 'Other candidates'}</h2>
        <div className="recruitment-q-pipeline-unassigned">{unassigned.map(row => pipelineCard(row, undefined, false))}</div>
      </section>}
    </>

    function renderBoard(name: string, boardLanes: BoardLane[]) {
      if (!boardLanes.length) return null
      return <div className="recruitment-q-pipeline-board" role="region" aria-label={name} tabIndex={0}>
        {boardLanes.map(lane => <section key={lane.key} aria-label={lane.title} data-tone={lane.tone}
          className={`recruitment-q-pipeline-lane recruitment-q-glass ${dropLane === lane.key ? 'drop-target' : ''}`}
          onDragOver={event => {
            if (!canDropOn(draggingRow, lane)) return
            event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setDropLane(lane.key)
          }} onDragLeave={event => {
            if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget))
              setDropLane(current => current === lane.key ? null : current)
          }} onDrop={event => dropOn(event, lane, rows)}>
          <header><h3>{lane.title}</h3>
            {lane.stage?.cardScope === 'Position' ? <small>Position stage</small> : <strong title="Candidates on this page">{lane.rows.length}</strong>}
          </header>
          <div className="recruitment-q-lane-cards">{lane.rows.length ? lane.rows.map(row => pipelineCard(row, lane.stage, Boolean(exactLayout) || !lane.stage))
            : lane.stage?.cardScope !== 'Position' && <p>{dropLane === lane.key ? 'Drop here' : 'No candidates'}</p>}</div>
        </section>)}
      </div>
    }
  }

  function profileDetail() {
    if (!profile) return null
    const { detail, row } = profile
    const person = detail.candidate
    const profileInterviews = groupInterviewRecords(detail.interviews.filter(item => item.clientId === clientId && item.applicationId === row.id))
    const profileOffers = detail.offers.filter(item => item.clientId === clientId && item.applicationId === row.id)
    const documents = detail.checklist.filter(item => item.applicationId === row.id)
    const applicationResume = resumeForApplication(row, detail.resumes)
    const recent = detail.activity.filter(item => item.clientId === clientId).slice(0, 12)
    const score = detail.scores.find(item => item.applicationId === row.id && item.isCurrent)
    const facts = [
      ['Current job', [person.currentTitle, person.currentCompany].filter(Boolean).join(' at ')],
      ['Years of work', Number((person.totalExperienceMonths / 12).toFixed(1))],
      ['City', person.currentLocation],
      ...candidateFacts(row).filter(([label]) => label !== 'Email' && label !== 'Phone'),
    ]
    const matched = (score?.skillMatches ?? []).filter(item => /^match/i.test(item.matchStatus))
    const missing = (score?.skillMatches ?? []).filter(item => /missing|not.?match/i.test(item.matchStatus))
    const suggestion = scoreLabel(row)
    const resumeVisible = canPreviewResume && (applicationResume || hasResume(row))
    const wordResume = isWordResumeFile(applicationResume?.originalFileName || '')
    const resumeActionLabel = wordResume ? 'Download Word file' : 'View resume'
    const importedProfile = row.sourceType === 'Q bulk candidate' && !resumeVisible
    const tabs = [['overview', 'Overview'], ['interviews', `Interviews (${profileInterviews.length})`], ['documents', `Documents (${documents.length + Number(Boolean(resumeVisible))})`],
      ['offers', `Offer letter (${profileOffers.length})`], ['history', 'History']]
    return <div className="recruitment-q-candidate-profile recruitment-q-rise">
      <header className="recruitment-q-view-header"><div><h1>{person.candidateName || row.candidateName}</h1>
        <p>{[row.positionTitle, row.clientName].filter(Boolean).join(' · ')}</p></div>
        <div className="recruitment-q-people-actions">{reviewRoundsButton(row, profileInterviews[0]?.current)}{candidateEditButton(row)}<Button icon={<ArrowLeftOutlined />} className="recruitment-q-press" onClick={() => setProfile(null)}>
          {view === 'pipeline' ? 'Back to pipeline' : view === 'interviews' ? 'Back to interviews' : 'All candidates'}</Button></div>
      </header>
      <section className="recruitment-q-glass recruitment-q-profile-summary">
        <div className="recruitment-q-profile-contact">
          <div>{person.email && <a href={`mailto:${person.email}`}><MailOutlined />{person.email}</a>}
            {person.phone && <a href={`tel:${person.phone}`}><PhoneOutlined />{person.phone}</a>}</div>
          <div><strong>Step</strong>{stepButton(row)}
            {resumeVisible && <Button icon={wordResume ? <DownloadOutlined /> : <FileSearchOutlined />} disabled={busy} onClick={() => showResume(row)}>{resumeActionLabel}</Button>}
            {!resumeVisible && !hasResume(row) && resumeButton(row)}
            {canManagePipeline && canScore(row) && <Button type="primary" icon={<ThunderboltOutlined />} loading={scoringId === row.id}
              disabled={scoringId != null && scoringId !== row.id} onClick={() => void runScore(row)}>{row.atsScore == null ? 'Score resume' : 'Rescore resume'}</Button>}</div>
        </div>
        <div className="recruitment-q-profile-rings"><ScoreRing label={row.profileAtsScore != null ? 'Profile ATS' : importedProfile && row.importedAtsScore != null ? 'Imported ATS score' : 'ATS score'}
          score={row.atsScore} onClick={row.profileAtsScore != null ? (canReadDraft(row) ? () => setDraftFor({ row }) : undefined)
            : importedProfile && row.importedAtsScore != null ? undefined : () => setAtsReview({ row, mode: 'score' })} />
          <ScoreRing label="AI score" score={score?.aiScore} onClick={score?.aiScore != null ? () => setAtsReview({ row, mode: 'review' }) : undefined} /></div>
      </section>
      <div className="recruitment-q-profile-tabs recruitment-q-glass" aria-label="Candidate profile sections">
        {tabs.map(([value, label]) => <button key={value} type="button" className="recruitment-q-press" aria-pressed={profileTab === value}
          onClick={() => setProfileTab(value)}>{label}</button>)}
      </div>
      {profileTab === 'overview' && <div className="recruitment-q-profile-detail">
        <section className="recruitment-q-glass recruitment-q-profile-panel"><h3>{importedProfile ? 'Imported profile summary' : 'Details'}</h3><dl>{facts.map(([label, value]) =>
          <div key={label}><dt>{label}</dt><dd>{value === '' || value == null ? '—' : value}</dd></div>)}</dl></section>
        <div className="recruitment-q-profile-extra">
          <section className="recruitment-q-glass recruitment-q-profile-panel"><h3>Skill match</h3>
            {score ? <><h4>Found</h4><div className="recruitment-q-profile-skills">{matched.length ? matched.map(item =>
              <span key={item.id} className="recruitment-q-lane-chip offer">{item.skillName}</span>) : <small>None recorded</small>}</div>
              <h4>Not found</h4><div className="recruitment-q-profile-skills">{missing.length ? missing.map(item =>
                <span key={item.id} className="recruitment-q-lane-chip rejected">{item.skillName}</span>) : <small>None recorded</small>}</div></>
              : <p>The skill breakdown appears after the resume is scored.</p>}
          </section>
          <section className="recruitment-q-glass recruitment-q-profile-panel"><h3>ATS suggestion</h3>
            <p>{suggestion || needsProfileCheck(row) ? atsSuggestionBadge(row) : 'Waiting for an ATS score'}</p>
            {score?.explanationText && <p>{score.explanationText}</p>}
          </section>
        </div>
      </div>}
      {profileTab === 'interviews' && <>
        {permissions.canScheduleInterview && !row.hasPriorInterview && (row.isInterviewReady || recruitmentQLane(row.currentStage, row.currentStatus) === 'Interview') &&
          <Button type="primary" className="recruitment-q-profile-tab-action" icon={<PlusOutlined />} onClick={() => setSchedule({ row })}>Plan interview</Button>}
        {profileInterviews.length ? <ul className="recruitment-q-people-list">{profileInterviews.map(interviewRow)}</ul>
          : <PeopleEmpty title="No interviews yet" />}
      </>}
      {profileTab === 'documents' && (documents.length || resumeVisible || (row.hasProfileDraft && canReadDraft(row)) ? <ul className="recruitment-q-people-list">
        {row.hasProfileDraft && canReadDraft(row) && <li className="recruitment-q-glass recruitment-q-interview-row"><strong>FrevOne resume draft</strong>
          <Button icon={<FileTextOutlined />} onClick={() => setDraftFor({ row })}>View draft</Button></li>}
        {resumeVisible && <li className="recruitment-q-glass recruitment-q-interview-row"><div><strong>{applicationResume?.id === row.resumeId ? 'Application resume' : 'Candidate resume'}</strong>
          {applicationResume?.originalFileName && <p className="recruitment-q-person-subtitle">{applicationResume.originalFileName}</p>}</div>
          <Button size="small" icon={wordResume ? <DownloadOutlined /> : <FileSearchOutlined />} onClick={() => showResume(row)}>{resumeActionLabel}</Button></li>}
        {documents.map(item =>
        <li key={item.id} className="recruitment-q-glass recruitment-q-interview-row"><div><strong>{item.checklistName}</strong>
          <p className="recruitment-q-person-subtitle">{item.status}</p></div>
          {item.attachmentPublicId && <Button icon={<FileTextOutlined />} onClick={() => void openAttachmentWithTicket(item.attachmentPublicId!, 'Preview')}>Open file</Button>}</li>)}
        </ul> : <PeopleEmpty title="No documents yet" />)}
      {profileTab === 'offers' && <>
        {permissions.canManageOffers && recruitmentQLane(row.currentStage, row.currentStatus) === 'Offer' && <Button type="primary"
          className="recruitment-q-profile-tab-action" icon={<PlusOutlined />} onClick={() => void openOffer(row)}>Make offer letter</Button>}
        {profileOffers.length ? <div className="recruitment-q-offer-list">{allRecruitmentOffers(profileOffers, [], clientId).map(item => {
          const native = item.nativeOffer
          const canReviewSend = native && permissions.canIssueOffers && canSend(native)
          return <RecruitmentQOfferCard key={item.id} row={item}
            deleteAction={<RecruitmentOfferDeleteAction target={item} name={item.candidateName} reference={item.offerNumber}
              disabled={working} onBusyChange={setBusy} onDeleted={async () => {
                setProfile(current => current && ({ ...current, detail: { ...current.detail, offers: current.detail.offers.filter(o => o.id !== item.sourceId) } }))
                changed()
              }} />}
            editAction={native && permissions.canManageOffers && native.status === 'Draft' ? { label: 'Edit draft', run: () => void editOffer(native) } : undefined}
            deliveryAction={canReviewSend ? { label: 'Review & send', run: () => setRelease(native) } : undefined}>
            {native && <NativeOfferPreview row={native} />}
            {canReviewSend && <Button type="primary" size="small" onClick={() => setRelease(native)}>Review &amp; send</Button>}
          </RecruitmentQOfferCard>
        })}</div> : <PeopleEmpty title="No offer letters yet" />}
      </>}
      {profileTab === 'history' && (recent.length ? <ul className="recruitment-q-people-list">{recent.map(item =>
        <li key={item.id} className="recruitment-q-glass recruitment-q-interview-row"><div><strong>{item.eventTitle}</strong>
          <p className="recruitment-q-person-subtitle">{formatDate(item.occurredAt, true)}</p></div></li>)}</ul>
        : <PeopleEmpty title="No activity yet" />)}
    </div>
  }

  const canEditInterview = (row: RecruitmentInterview) => permissions.canScheduleInterview && row.applicationId > 0 && !row.roomClosed
    && !['Completed', 'Cancelled', 'No Show'].includes(row.status)
  const canReviewInterviewFeedback = (row: RecruitmentInterview) => permissions.canScheduleInterview || row.isCurrentUserAssignedPanel || row.canRecordDecision

  function roundReviewButton(round: RecruitmentInterview) {
    if (!canReviewRounds || round.clientId !== clientId || !round.applicationId || !(permissions.canScheduleInterview || round.isCurrentUserAssignedPanel)) return null
    return <Button size="small" disabled={busy} aria-label={`Review ${round.roundCode} for ${round.candidateName}`}
      onClick={() => setInterviewReview({ clientId, applicationId: round.applicationId, candidateId: round.candidateId || 0,
        initialInterviewId: round.id, initialRound: round })}>Review round</Button>
  }

  function interviewRow({ key, current: row, history }: InterviewRecord) {
    const render = (item: RecruitmentInterview, remaining?: string) => interviewCard(key, item, history, remaining)
    if (!row.roomClosed && row.roomEndsAtUtc && Number.isFinite(Date.parse(row.roomEndsAtUtc)) && isFrevoInterview(row.mode, row.locationOrLink))
      return <TimedInterview key={key} row={row} render={render} />
    return render(row)
  }

  function historyRow(round: RecruitmentInterview) {
    const score = interviewScore(round)
    const result = round.result && round.result !== 'Pending' ? interviewResultLabels[round.result] || round.result : interviewRoomLabel(round)
    const room = isFrevoInterview(round.mode, round.locationOrLink) && (permissions.canScheduleInterview || round.isCurrentUserAssignedPanel)
    return <li key={round.id}>
      <div><strong>{round.roundCode}</strong>{round.attemptNumber > 1 && <small>Attempt {round.attemptNumber}</small>}</div>
      <div><span>{interviewSchedule(round)}</span><small>{interviewPanel(round)}</small>
        {room && round.answerReview && <small>{answerReviewLabel(round.answerReview)}</small>}</div>
      <div><strong>{result}</strong>{score != null && <small>Score {Math.round(score)}%</small>}</div>
      <div className="recruitment-q-interview-actions">
        <Button size="small" onClick={() => setInterviewDetails(round)}>Details</Button>
        {roundReviewButton(round)}
        {canReviewInterviewFeedback(round) && <Button size="small" onClick={() => setFeedbackInterview(round)}>Panel feedback</Button>}
        {room && <Link className="recruitment-q-room-link" to={`/recruitment/interview-session/${round.id}`}>
          {round.roomClosed ? <><FileSearchOutlined /> Report</> : <><VideoCameraOutlined /> Room</>}</Link>}
      </div>
    </li>
  }

  function interviewCard(key: string, row: RecruitmentInterview, history: RecruitmentInterview[], remaining?: string) {
    const internalRoom = isFrevoInterview(row.mode, row.locationOrLink)
    const result = row.result || 'Pending'
    const progress = interviewProgress(row, history)
    const badge = interviewStatusBadge(row.status)
    const canReviewFeedback = canReviewInterviewFeedback(row)
    const canEdit = canEditInterview(row) && !remaining
    const canDecide = row.canRecordDecision && row.applicationId > 0
    const roundAction = row.reachedOffer ? '' : interviewRoundAction(row)
    const awaitingDecision = result === 'Pending' && (row.hasPanelFeedback || canDecide)
    const status = row.reachedOffer ? 'Offer' : remaining ? 'Running' : awaitingDecision ? 'Final decision pending'
      : result !== 'Pending' ? interviewResultLabels[result] || result : interviewRoomLabel(row)
    const decisionLabel = canDecide ? 'Record final decision' : 'Final decision pending'
    const score = interviewScore(row)
    const stars = Math.max(0, Math.min(5, Math.round((score ?? 0) / 20)))
    const resultTone = result === 'Selected' ? 'is-complete' : ['Rejected', 'No Show'].includes(result) ? 'is-stopped' : 'is-waiting'
    const actions = [
      ...(canReviewFeedback
        ? [{ key: 'feedback', label: 'Panel feedback', onClick: () => setFeedbackInterview(row) }] : []),
      ...(permissions.canScheduleInterview && ['Scheduled', 'Rescheduled'].includes(row.status) && !row.roomClosed && !remaining && row.locationOrLink
        ? [{ key: 'invite', label: 'Send invite', onClick: async () => { setBusy(true); try { await sendInterviewInvite(row.id) } finally { setBusy(false) } } }] : []),
    ]
    return <li key={key} className="recruitment-q-interview-row recruitment-q-interview-record recruitment-q-glass recruitment-q-water-card" data-interview-tone={progress.tone}>
      <RecruitmentQProgressWater percent={progress.percent} tone={progress.tone} status={status} />
      <button type="button" className="recruitment-q-person-name recruitment-q-interview-person" aria-label={`Interview details for ${row.candidateName}`}
        aria-description={interviewEmailLabel(row)} onClick={() => setInterviewDetails(row)}><strong>{row.candidateName}</strong>
        <InterviewCandidateEmail row={row} /><span>{[row.positionTitle, row.roundCode].filter(Boolean).join(' · ')}</span></button>
      <dl className="recruitment-q-interview-facts"><div><dt><CalendarOutlined /> Schedule</dt><dd>{interviewSchedule(row)}</dd></div>
        <div><dt><TeamOutlined /> Panel</dt><dd>{interviewPanel(row)}</dd></div>
        {awaitingDecision && row.decisionApproverName && <div><dt>Decision approver</dt><dd>{row.decisionApproverName}</dd></div>}
        {row.mode && <div><dt><VideoCameraOutlined /> Mode</dt><dd>{internalRoom ? 'FrevMeet' : interviewModeLabels[row.mode] || row.mode}</dd></div>}
        {internalRoom && row.answerReview && (permissions.canScheduleInterview || row.isCurrentUserAssignedPanel) &&
          <div><dt><WorkspaceIcon icon="pilot"><ThunderboltOutlined /></WorkspaceIcon> FrevoPilot</dt>
            <dd><Link to={`/recruitment/interview-session/${row.id}`}>{answerReviewLabel(row.answerReview)}</Link></dd></div>}</dl>
      <div className="recruitment-q-interview-status">
        {remaining ? <span className="recruitment-q-running">Running <span role="timer" aria-label="Time remaining">{remaining} left</span></span>
          : <button type="button" className={`recruitment-q-lane-chip recruitment-q-action-badge recruitment-q-interview-badge ${badge.tone}`} disabled={busy}
          aria-label={`${canEdit ? 'Change' : 'View'} interview status for ${row.candidateName}`}
          onClick={() => canEdit ? void openInterview(row, 'schedule') : setInterviewDetails(row)}>{badge.icon} {interviewRoomLabel(row)}</button>}
        {(result !== 'Pending' || row.status === 'Completed' || awaitingDecision) && <button type="button" className={`recruitment-q-lane-chip recruitment-q-action-badge recruitment-q-interview-badge ${resultTone}`} disabled={busy}
          title={row.decisionApproverName ? 'Decision approver · ' + row.decisionApproverName : undefined}
          aria-label={`${canDecide ? 'Record' : 'View'} interview result for ${row.candidateName}`}
          onClick={() => canDecide ? void openInterview(row, 'decision') : setInterviewDetails(row)}>{awaitingDecision ? decisionLabel : interviewResultLabels[result] || result}</button>}
        {score != null && <button type="button" className="recruitment-q-lane-chip checking recruitment-q-interview-stars recruitment-q-action-badge"
          aria-label={`View interview score ${Math.round(score)}% for ${row.candidateName}`} onClick={() => canReviewFeedback ? setFeedbackInterview(row) : setInterviewDetails(row)}>
          <span aria-hidden="true">{'★'.repeat(stars)}{'☆'.repeat(5 - stars)} </span>{Math.round(score)}%</button>}
        {score == null && row.isCurrentUserFeedbackPending && canReviewFeedback && <button type="button" className="recruitment-q-lane-chip checking recruitment-q-action-badge"
          onClick={() => setFeedbackInterview(row)}>Give feedback</button>}
      </div>
      <div className="recruitment-q-interview-actions">
        {roundReviewButton(row)}
        {internalRoom && (permissions.canScheduleInterview || row.isCurrentUserAssignedPanel) &&
          <Link className="recruitment-q-room-link" to={`/recruitment/interview-session/${row.id}`}
            aria-label={`${row.roomClosed ? 'View interview report and room history' : 'Open interview room'} for ${row.candidateName}`}>
            {row.roomClosed ? <><FileSearchOutlined /> Interview report</> : <><VideoCameraOutlined /> Room</>}</Link>}
        {canPreviewResume && row.applicationId > 0 && <Button size="small" type="text" icon={<FileSearchOutlined />} className="recruitment-q-press"
          aria-label={`View resume for ${row.candidateName}`} title="View resume" disabled={busy} onClick={() => void openInterviewResume(row)} />}
        {permissions.canScheduleInterview && roundAction &&
          <Button size="small" icon={<CalendarOutlined />} disabled={busy} onClick={() => void openInterview(row, 'next')}>{roundAction}</Button>}
        {canEdit && <Button size="small" icon={<EditOutlined />} className="recruitment-q-record-edit" aria-label={`Edit interview for ${row.candidateName}`}
          disabled={busy} onClick={() => void openInterview(row, 'schedule')}>Edit</Button>}
        {actions.length > 0 && <Dropdown trigger={['click']} menu={{ items: actions }} placement="bottomRight">
          <Button type="text" icon={<EllipsisOutlined />} aria-label={`Interview actions for ${row.candidateName}`} disabled={busy} />
        </Dropdown>}
      </div>
      {history.length > 0 ? <details className="recruitment-q-round-history"
        open={reviewFilter && history.some(item => item.answerReview?.[reviewFilter]) ? true : undefined}>
        <summary><DownOutlined /> Round history <span>{history.length} earlier</span>
          <strong>{progress.label}</strong></summary>
        <ol aria-label={`Earlier interviews for ${row.candidateName}`}>{history.map(historyRow)}</ol>
      </details> : (row.reachedOffer || Boolean(row.plannedRoundCount)) && <span className="recruitment-q-round-progress">{progress.label}</span>}
    </li>
  }

  function interviewQueueRow(row: Candidate) {
    const ready = row.isInterviewReady
    const stage = row.currentStage || 'Shortlisted'
    const canMove = canReviewAts && canMoveFrom(recruitmentQLane(row.currentStage, row.currentStatus))
    return <li key={row.id} className="recruitment-q-interview-row recruitment-q-interview-waiting recruitment-q-glass recruitment-q-water-card">
      <RecruitmentQProgressWater percent={ready ? 50 : 35} tone={ready ? 'aqua' : 'violet'} status={showSelectedInterviews ? 'Interview skipped' : ready ? 'Ready to schedule' : stage} />
      <button type="button" className="recruitment-q-person-name" disabled={busy} onClick={() => void viewCandidate(row)}>
        <strong>{row.candidateName}</strong><InterviewCandidateEmail row={row} /><span>{row.positionTitle}</span>
      </button>
      <div className="recruitment-q-interview-status">
        {canMove ? <button type="button" className="recruitment-q-lane-chip shortlisted recruitment-q-action-badge" disabled={busy || Boolean(move)}
          aria-label={`Change application stage for ${row.candidateName}`} onClick={() => void openMove(row)}><StarOutlined /> {stage}</button>
          : <span className="recruitment-q-lane-chip shortlisted"><StarOutlined /> {stage}</span>}
        <span className={`recruitment-q-lane-chip recruitment-q-interview-badge ${ready ? 'is-scheduled' : 'is-waiting'}`}>
          {showSelectedInterviews ? <CheckCircleOutlined /> : ready ? <CalendarOutlined /> : <ClockCircleOutlined />}
          {showSelectedInterviews ? 'Interview skipped' : ready ? 'Ready to schedule' : 'Awaiting interview stage'}</span>
        {row.atsScore != null && atsScoreBadge(row)}
      </div>
      <div className="recruitment-q-interview-actions">
        {resumeButton(row, true)}
        {permissions.canScheduleInterview && ready && <Button size="small" type="primary" icon={<CalendarOutlined />}
          disabled={busy} onClick={() => setSchedule({ row })}>Schedule</Button>}
        {permissions.canScheduleInterview && canManagePipeline && !ready && recruitmentQLane(row.currentStage, row.currentStatus) === 'Shortlisted' &&
          <Button size="small" disabled={busy || Boolean(move)} onClick={() => void openMove(row, 'Interview')}>Move to interview</Button>}
      </div>
    </li>
  }

  return <section className={`recruitment-q-view recruitment-q-people-view${!profile && view === 'pipeline' ? ' recruitment-q-pipeline-view' : ''}`}>
    {!profile && <header className="recruitment-q-view-header recruitment-q-rise">
      <div><h1>{titles[view]}</h1>{subtitles[view] && <p>{subtitles[view]}</p>}</div>
      {view === 'candidates' && permissions.canManageCandidates && <div className="recruitment-q-people-actions">
        <Button icon={<UploadOutlined />} onClick={() => setIntakeOpen(true)}>Resume intake</Button>
        {canManagePipeline && <Button icon={<FileExcelOutlined />} onClick={() => setBulkCandidatesOpen(true)}>Bulk candidates</Button>}
        <Button type="primary" className="recruitment-q-pop" icon={<PlusOutlined />} onClick={() => setAddOpen(true)}>New application</Button>
      </div>}
      {view === 'interviews' && permissions.canScheduleInterview && <div className="recruitment-q-people-actions">
        <Button icon={<WorkspaceIcon icon="pilot"><ThunderboltOutlined /></WorkspaceIcon>} onClick={() => setStudio(true)}>FrevoPilot Interview Studio</Button>
        {testMeetings && <TestMeetingScheduler key={clientId} clientId={clientId} />}
        <Button type="primary" className="recruitment-q-pop" icon={<PlusOutlined />} onClick={() => setPlanning(true)}>Plan interview</Button>
      </div>}
      {view === 'pipeline' && <div className="recruitment-q-pipeline-filter">
        <label htmlFor="recruitment-q-pipeline-job"><RecruitmentQFilterLabel kind="job">Job</RecruitmentQFilterLabel></label>
        <RecruitmentQJobSelect<number | string> id="recruitment-q-pipeline-job" value={positionId || jobTitle} options={jobOptions} showSearch onChange={pickJob} />
        <span>{total} {total === 1 ? 'candidate' : 'candidates'}</span>
        <div className="recruitment-q-pipeline-zoom" role="group" aria-label="Pipeline zoom">
          <Button size="small" aria-label="Zoom out pipeline" icon={<MinusOutlined />} disabled={pipelineZoom <= 70}
            onClick={() => setPipelineZoom(value => value - 10)} />
          <button type="button" title="Reset zoom" aria-label="Reset pipeline zoom" onClick={() => setPipelineZoom(100)}>{pipelineZoom}%</button>
          <Button size="small" aria-label="Zoom in pipeline" icon={<PlusOutlined />} disabled={pipelineZoom >= 150}
            onClick={() => setPipelineZoom(value => value + 10)} />
        </div>
        <Button className="recruitment-q-glass recruitment-q-press recruitment-q-pipeline-refresh" size="small" icon={<ReloadOutlined />}
          loading={applications.loading || loadingLegacyLayout} onClick={() => { setLegacyPipeline(undefined); reload() }}>Refresh</Button>
      </div>}
    </header>}
    {!profile && view === 'pipeline' && <Input className="recruitment-q-pipeline-search" prefix={<SearchOutlined />} allowClear
      aria-label="Search candidates across all pipeline stages" placeholder="Search by name, email, phone, job or code"
      value={search} onChange={event => setSearch(event.target.value)} maxLength={200} />}
    {!profile && view === 'candidates' && <div className="recruitment-q-glass recruitment-q-people-filter">
      <input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search by name or email" aria-label="Search candidates" />
      <RecruitmentQJobSelect<number | string> aria-label="Job" value={positionId || jobTitle} options={jobOptions} showSearch onChange={pickJob}
        selectedIcon={<RecruitmentQMenuIcon name="jobs" />} />
      <Select<string> aria-label="Step" size="large" value={stage} onChange={value => { setStage(value); setPage(1) }}
        options={recruitmentQFilterOptions('steps', [{ value: '', label: 'All steps' }, ...(facets?.stages ?? []).map(value => ({ value, label: value }))])} />
      <Select<string> aria-label="Order" size="large" value={sort} onChange={value => { setSort(value); setPage(1) }}
        options={recruitmentQFilterOptions('order', [{ value: 'newest', label: 'Newest first' }, { value: 'score', label: 'Best ATS score first' }, { value: 'oldest', label: 'Oldest first' }])} />
    </div>}
    {!profile && interviewView && <div className="recruitment-q-glass recruitment-q-people-filter recruitment-q-interview-filter">
      {canReadInterviewQueue && <div className="recruitment-q-interview-tabs" role="group" aria-label="Interview view">
        <Button icon={<CalendarOutlined />} type={!showInterviewQueue ? 'primary' : 'text'} aria-pressed={!showInterviewQueue}
          onClick={() => setInterviewTab('records')}>Interview records</Button>
        <Button icon={<ClockCircleOutlined />} type={interviewTab === 'waiting' ? 'primary' : 'text'} aria-pressed={interviewTab === 'waiting'}
          onClick={() => { setInterviewTab('waiting'); setQueuePage(1) }}>Waiting to schedule</Button>
        <Button icon={<StarOutlined />} type={showSelectedInterviews ? 'primary' : 'text'} aria-pressed={showSelectedInterviews}
          onClick={() => { setInterviewTab('selected'); setQueuePage(1) }}>Selected</Button>
      </div>}
      <input value={search} onChange={event => setSearch(event.target.value)}
        placeholder={showInterviewQueue ? 'Search by candidate or job' : 'Search candidate, job or interviewer'} aria-label="Search interviews" />
      {!showInterviewQueue && <Select<string> aria-label="Interview status" size="large" value={interviewStatus}
        onChange={value => { setInterviewStatus(value); setPage(1) }}
        options={recruitmentQFilterOptions('status', [{ value: '', label: 'All statuses' }, ...interviewStatuses.map(value => ({ value, label: interviewStatusLabels[value] || value }))])} />}
      {!showInterviewQueue && <Select<typeof reviewFilter> aria-label="Answer review" className="recruitment-q-review-filter"
        size="large" value={reviewFilter} onChange={value => { setReviewFilter(value); setPage(1) }}
        options={recruitmentQFilterOptions('document', answerReviewFilters)} />}
    </div>}
    {resultsError && <Alert type="error" showIcon message={resultsError} />}
    {profile && profileDetail()}
    {!profile && showInterviewQueue && <section className="recruitment-q-interview-section" aria-labelledby="recruitment-q-waiting-heading">
      <h2 id="recruitment-q-waiting-heading">{showSelectedInterviews ? 'Selected · Interview skipped' : 'Waiting to schedule'}
        {shortlist.data && !waitingLoading ? ` (${shortlist.data.total})` : ''}</h2>
      {shortlist.error && <Alert type="error" showIcon message={shortlist.error} action={<Button size="small" onClick={reloadShortlist}>Retry</Button>} />}
      {waitingLoading && <Spin size="small" aria-label="Loading interview queue" />}
      {!waitingLoading && waitingRows.length > 0 && <ul className="recruitment-q-people-list" aria-label="Waiting to schedule">{waitingRows.map(interviewQueueRow)}</ul>}
      {!waitingLoading && !shortlist.error && !waitingRows.length && <p className="recruitment-q-person-subtitle">
        {term ? 'No candidates match this search.' : showSelectedInterviews ? 'No candidates have skipped the interview.' : 'No candidates are waiting to schedule an interview.'}</p>}
      {shortlist.data && shortlist.data.total > pageSize && <Pagination size="small" current={shortlist.data.page} total={shortlist.data.total}
        pageSize={pageSize} showSizeChanger={false} onChange={setQueuePage} />}
    </section>}
    {!profile && !showInterviewQueue && <Spin spinning={busyList || loadingLegacyLayout}>
      {view === 'pipeline' && <div className="recruitment-q-pipeline-results" style={{ zoom: pipelineZoom / 100 }}>{renderPipelineBoard()}</div>}
      {view === 'candidates' && (rows.length ? <ul className="recruitment-q-people-list" aria-label="Candidates">
        <li className="recruitment-q-candidate-columns" aria-hidden="true">
          <span>Name</span><span>Job</span><span>ATS score</span><span>Suggestion</span><span>Step</span><span>Applied</span><span>Actions</span>
        </li>{rows.map(candidateRow)}
      </ul> : !busyList && <PeopleEmpty title={search || positionId || stage ? 'Nobody matches' : 'No candidates yet'}>
        {search || positionId || stage ? 'Try changing the search or filters above.' : 'Share a live job link and resumes will show up here with a score.'}
      </PeopleEmpty>)}
      {showInterviewRecords && <section className="recruitment-q-interview-section" aria-labelledby="recruitment-q-interviews-heading">
        <h2 id="recruitment-q-interviews-heading">Interview records{!listLoading && !interviewListError ? ` (${total})` : ''}</h2>
        {interviewListError && <Alert type="error" showIcon message={interviewListError}
          action={<Button size="small" onClick={() => setInterviewAttempt(value => value + 1)}>Retry</Button>} />}
        {interviewRows.length ? <ul className="recruitment-q-people-list" aria-label="Interviews">
          {interviewRows.map(interviewRow)}
        </ul> : !listLoading && !interviewListError && <p className="recruitment-q-person-subtitle">{term || interviewStatus || reviewFilter ? 'No interviews match these filters.' : 'No interviews scheduled yet.'}</p>}
      </section>}
    </Spin>}
    {!profile && total > pageSize && <Pagination size="small" current={currentPage} total={total} pageSize={pageSize}
      showSizeChanger={false} showTotal={(count, bounds) => `${bounds[0]}–${bounds[1]} of ${count}`} onChange={setPage} />}

    <Modal className="recruitment-q-modal" title={move ? `Move ${move.row.candidateName}` : 'Move candidate'} open={Boolean(move)} onCancel={() => { if (!busy) { setMove(null); setReason('') } }}
      onOk={() => void saveMove()} okText="Move" confirmLoading={busy} okButtonProps={{ disabled: !move?.selected || move.selected.requiresReason && !reason.trim() }}>
      {move?.error && <Alert type="error" showIcon message={move.error} />}
      {move?.loading ? <Spin /> : move?.options.length ? <Form layout="vertical">
        {move.options.length === 1 && move.selected ? <p>{move.selected.stageName || move.selected.label}</p>
          : <Form.Item label={<RecruitmentQFilterLabel kind="steps">Move to</RecruitmentQFilterLabel>} required><Select value={move.selected?.value} options={move.options} onChange={value => setMove({ ...move, selected: move.options.find(option => option.value === value) })} /></Form.Item>}
        {move.selected?.requiresReason && <Form.Item label="Reason" htmlFor="recruitment-q-move-reason" required>
          <Input.TextArea id="recruitment-q-move-reason" value={reason} onChange={event => setReason(event.target.value)} rows={2} maxLength={1000} />
        </Form.Item>}
      </Form> : <p>No moves are available for this stage.</p>}
      {permissions.canManageCandidates && move?.row.resumeId && <RecruitmentEligibilityReviewButton applicationId={move.row.id} onChanged={async () => { changed(); await openMove(move.row) }} />}
    </Modal>

    {interviewReview && interviewReview.clientId === clientId && canReviewRounds && !atsReview &&
      <Suspense fallback={<Spin aria-label="Loading interview review" />}>
        <CandidateInterviewReview {...interviewReview} onClose={() => setInterviewReview(undefined)}
          detail={profile?.row.id === interviewReview.applicationId && profile.row.clientId === clientId ? profile.detail : undefined} />
      </Suspense>}
    {draftFor && canReadDraft(draftFor.row) && <RecruitmentQDraftResume key={draftFor.row.id} row={draftFor.row} saved={draftFor.saved}
      onClose={() => setDraftFor(null)}
      onEdit={needsProfileCheck(draftFor.row) ? () => { setDraftFor(null); setAtsReview({ row: draftFor.row, mode: 'review' }) } : undefined}
      onUpload={canUpload(draftFor.row) && !profileScorePending(draftFor.row) ? () => { setDraftFor(null); setUploadFor(draftFor.row) } : undefined} />}
    {uploadFor && <RecruitmentQResumeUpload row={uploadFor} onPendingChange={setEditorState}
      onClose={() => { setUploadFor(null); setEditorState({ dirty: false, busy: false }) }}
      onSaved={() => { setUploadFor(null); setEditorState({ dirty: false, busy: false }); changed(); void refreshCandidate(uploadFor) }} />}
    {atsReview && (needsProfileCheck(atsReview.row)
      ? <RecruitmentQProfileCheck key={atsReview.row.id} row={atsReview.row} onClose={closeAtsReview} onPendingChange={setEditorState}
          onUpload={canUpload(atsReview.row) ? () => { closeAtsReview(); setUploadFor(atsReview.row) } : undefined}
          onSaved={(draft, company) => {
            const row = { ...atsReview.row, hasProfileDraft: true, profileAtsScore: draft.score, atsScore: draft.score }
            closeAtsReview(); setDraftFor({ row, saved: { draft, company } }); changed(); void refreshCandidate(row)
          }} />
      : <Suspense fallback={<Spin aria-label="Loading ATS review" />}><RecruitmentQAtsReview key={`${atsReview.row.id}:${atsReview.mode}`}
      row={atsReview.row} mode={atsReview.mode} canReviewRounds={canReviewRounds} canOverride={canReviewAts} canPreviewResume={canPreviewResume} onPendingChange={setEditorState} onClose={closeAtsReview}
      onChanged={async () => { changed(); await refreshCandidate(atsReview.row) }}>
      {atsReview.mode === 'review' && <CandidateStepBadges key={`${atsReview.row.id}:${atsReview.row.currentStage}:${atsReview.row.lastStageChangedAt}`} row={atsReview.row}
        canMove={canReviewAts && canMoveFrom(recruitmentQLane(atsReview.row.currentStage, atsReview.row.currentStatus))}
        disabled={busy || Boolean(move) || editorState.dirty || editorState.busy}
        loadOptions={() => loadOptions(atsReview.row)} onChoose={choice => chooseInlineMove(atsReview.row, choice)} />}
    </RecruitmentQAtsReview></Suspense>)}
    {candidateEdit && <Suspense fallback={<Spin aria-label="Loading candidate editor" />}><RecruitmentQCandidateEdit row={candidateEdit}
      onPendingChange={setEditorState} onClose={closeCandidateEdit}
      onSaved={async () => { closeCandidateEdit(); changed(); await refreshCandidate(candidateEdit) }} /></Suspense>}
    {addOpen && <QuickCandidateForm key={clientId} clientId={clientId} positionId={positionId} jobs={positionOptions}
      onPending={setEditorState} onClose={() => { setAddOpen(false); setEditorState({ dirty: false, busy: false }) }}
      onSaved={() => { setAddOpen(false); setEditorState({ dirty: false, busy: false }); changed() }} />}
    {bulkCandidatesOpen && <RecruitmentQBulkCandidates key={clientId} clientId={clientId} clientName={clientName} positionId={positionId}
      onClose={() => setBulkCandidatesOpen(false)} onImported={changed} onBusy={busy => setEditorState({ dirty: false, busy })} />}
    {intakeOpen && <Suspense fallback={<Spin aria-label="Loading resume intake" />}><ResumeIntake open title="Resume intake" initialMode="bulk" initialClientId={clientId} quickJobSelect
      initialPositionId={positionId} contextClients={intakeClients} contextPositions={positions} onPendingChange={setIntakePending} onBusyChange={setIntakeBusy}
      onCompleted={changed} onClose={() => { setIntakeOpen(false); setIntakePending(false); setIntakeBusy(false) }} /></Suspense>}
    {resume && <Suspense fallback={<Spin aria-label="Loading resume preview" />}><RecruitmentResumeDrawer {...resume} className="recruitment-q-resume-drawer" onClose={() => setResume(null)} /></Suspense>}
    {studio && interviewView && <Suspense fallback={<Spin aria-label="Loading interview studio" />}>
      <InterviewStudio key={clientId} clientId={clientId} jobs={positionOptions} initialPositionId={positionId}
        onPendingChange={setEditorState} onClose={() => { setStudio(false); setEditorState({ dirty: false, busy: false }) }} />
    </Suspense>}
    {planning && <InterviewCandidatePicker clientId={clientId} jobs={positionOptions} onClose={() => setPlanning(false)} onPick={row => {
      setPlanning(false); setSchedule({ row })
    }} />}
    {schedule && <RecruitmentQInterview row={schedule.row} interview={schedule.interview} initialMode={schedule.mode} canSchedule={permissions.canScheduleInterview}
      onClose={closeEditor} onChanged={() => { const item = schedule.interview; if (item) void refreshInterview(item); else changed() }} onPendingChange={setEditorState} />}
    {interviewDetails && <RecruitmentQEditorDrawer open width="min(630px, 100vw)" title={`${interviewDetails.candidateName} · ${interviewDetails.roundCode}`}
      eyebrow="Interview details" description={<>{interviewDetails.positionTitle}<InterviewCandidateEmail row={interviewDetails} /></>} onClose={() => { if (!busy) setInterviewDetails(null) }}
      footer={<div className="recruitment-q-editor-footer">
        {canEditInterview(interviewDetails) && <Button icon={<EditOutlined />} className="recruitment-q-record-edit" loading={busy}
          onClick={() => void openInterview(interviewDetails)}>Edit</Button>}
        {interviewDetails.canRecordDecision && interviewDetails.applicationId > 0 && <Button type="primary" loading={busy}
          onClick={() => void openInterview(interviewDetails, 'decision')}>Record final decision</Button>}
        {canReviewInterviewFeedback(interviewDetails) && <Button disabled={busy} onClick={() => {
          setInterviewDetails(null); setFeedbackInterview(interviewDetails)
        }}>Panel feedback</Button>}
      </div>}>
      <section className="recruitment-q-editor-section"><h3>Schedule and panel</h3><dl className="recruitment-q-interview-summary">
        <div><dt>Schedule</dt><dd>{interviewSchedule(interviewDetails)}</dd></div>
        <div><dt>Panel</dt><dd>{interviewPanel(interviewDetails)}</dd></div>
        {interviewDetails.mode && <div><dt>Mode</dt><dd>{interviewModeLabels[interviewDetails.mode] || interviewDetails.mode}</dd></div>}
        {interviewDetails.locationOrLink && <div><dt>Venue or meeting link</dt><dd>{isFrevoInterview(interviewDetails.mode, interviewDetails.locationOrLink)
          ? 'FrevMeet room' : interviewDetails.locationOrLink}</dd></div>}
        {interviewDetails.decisionApproverName && <div><dt>Decision approver</dt><dd>{interviewDetails.decisionApproverName}</dd></div>}
        {interviewDetails.panelFeedbackStatus?.length ? <div><dt>Feedback</dt><dd>
          {interviewDetails.panelFeedbackStatus.filter(person => person.submitted).length} of {interviewDetails.panelFeedbackStatus.length} submitted</dd></div> : null}
      </dl></section>
      <section className="recruitment-q-editor-section"><h3>Interview outcome</h3><dl className="recruitment-q-interview-summary">
        <div><dt>Status</dt><dd>{interviewStatusLabels[interviewDetails.status] || interviewDetails.status}</dd></div>
        <div><dt>Result</dt><dd>{interviewResultLabels[interviewDetails.result || 'Pending'] || interviewDetails.result}</dd></div>
        <div><dt>Panel score</dt><dd>{interviewScore(interviewDetails) != null ? `${interviewScore(interviewDetails)} / 100` : 'Pending'}</dd></div>
        {interviewDetails.overallFeedback && <div><dt>Summary</dt><dd>{interviewDetails.overallFeedback}</dd></div>}
      </dl></section>
    </RecruitmentQEditorDrawer>}
    {feedbackInterview && <RecruitmentInterviewEditor mode="feedback" presentation="q" open applications={[]} interview={feedbackInterview}
      panelUsers={(feedbackInterview.panelFeedbackStatus ?? []).map(user => ({ id: user.userId, displayName: user.displayName, email: '', clientName: '' }))}
      readOnly={feedbackInterview.status === 'Completed'} onPendingChange={setEditorState}
      onClose={() => { setEditorState({ dirty: false, busy: false }); setFeedbackInterview(null) }} onSaved={async () => {
        setEditorState({ dirty: false, busy: false }); setFeedbackInterview(null); await refreshInterview(feedbackInterview)
      }} />}
    {makeOffer && <RecruitmentQOffer row={makeOffer.row} offer={makeOffer.offer} canIssue={permissions.canIssueOffers}
      onClose={closeEditor} onChanged={changed} onPendingChange={setEditorState} onReview={offer => { closeEditor(); setRelease(offer) }} />}
    {release && <RecruitmentQOfferRelease offer={release} onClose={closeEditor} onChanged={changed} onPendingChange={setEditorState} />}
  </section>
}

const canSend = (row: RecruitmentOffer) => ['Draft', 'Approved', 'Pending Candidate'].includes(row.status)
  && !['Email missing', 'Invalid email', 'Queued', 'Sent', 'Bounced'].includes(row.offerMailState || '')

function InterviewCandidatePicker({ clientId, jobs, onClose, onPick }: { clientId: number; jobs: PositionOption[]; onClose: () => void; onPick: (row: Candidate) => void }) {
  const [search, setSearch] = useState('')
  const [term, setTerm] = useState('')
  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(search.trim()), 240)
    return () => window.clearTimeout(timer)
  }, [search])
  const query = useMemo(() => ({ clientId, pageSize, search: term || undefined, quickFilter: 'quick-interview-plan', includeFacets: false }), [clientId, term])
  const result = useRecruitmentApplicationsPage(query)
  const candidates = (result.data?.rows ?? []).filter(row => row.clientId === clientId && candidateRoundAction(row))
  const positionLocations = new Map(jobs.map(job => [job.value, job.location]))
  const options = candidates.map(row => ({ value: row.id, title: row.candidateName, subtitle: interviewEmailLabel(row), code: positionCode(row.positionId, row.positionCode),
    location: [row.positionTitle, positionLocations.get(row.positionId), row.activeInterviewId ? 'Already scheduled' : row.hasPriorInterview ? candidateRoundAction(row) : ''].filter(Boolean).join(' · ') }))
  return <Modal open centered title="Plan interview" width={672} className="recruitment-q-modal recruitment-q-person-modal" footer={null} onCancel={onClose}>
    {result.error && <Alert showIcon type="error" message={result.error} />}
    <Form layout="vertical" className="recruitment-q-interview-picker">
      <Form.Item label={<RecruitmentQFilterLabel kind="candidate">Candidate</RecruitmentQFilterLabel>} htmlFor="recruitment-q-interview-candidate"><RecruitmentQJobSelect<number> id="recruitment-q-interview-candidate" showSearch autoFocus remoteSearch onSearch={setSearch} loading={result.loading}
        placeholder="Search candidate by name or email" options={options} virtual={false} popupClassName="recruitment-q-interview-options"
        notFoundContent={result.loading ? <Spin size="small" /> : 'No candidates ready for interview'}
        onChange={id => { const row = candidates.find(item => item.id === id); if (row) onPick(row) }} /></Form.Item>
    </Form>
  </Modal>
}
