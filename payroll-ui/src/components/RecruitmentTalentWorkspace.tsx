import RecruitmentEligibilityBadge, { RecruitmentEligibilityReasons } from './RecruitmentEligibilityBadge'
import { useRecruitmentRefresh } from '../hooks/useRecruitmentRefresh'
import { useRecruitmentApplicationsPage } from '../hooks/useRecruitmentApplicationsPage'
import RecruitmentEligibilityReviewButton from './RecruitmentEligibilityReviewButton'
import RecruitmentApplicationDecisionAction from './RecruitmentApplicationDecisionAction'
import { recruitmentEligibility, isRecruitmentPipelineCandidate } from '../utils/recruitmentEligibility'
import RecruitmentPanelMomAction from './RecruitmentPanelMomAction'
import { useRecruitmentPreference, useRecruitmentView } from '../hooks/useRecruitmentPreferences'
import { PageHeaderPortal } from './layout/AppPageHeader'
import PageFooterPortal from './layout/PageFooterPortal'
import RecruitmentDocumentRosterLauncher, { RecruitmentRosterOfferEditor } from './RecruitmentDocumentRoster'
import { getDocumentRoster, type DocumentRosterRow } from '../services/recruitmentDocumentService'
import { postJson } from '../services/apiClient'
import RecruitmentNegotiationAction from './RecruitmentNegotiationAction'
import CandidateEditorDrawer from './RecruitmentCandidateEditorDrawer'
import RecruitmentCandidateTerms, { CandidateTermBadge } from './RecruitmentCandidateTerms'
import { candidateTermText } from '../utils/recruitmentCandidateTerms'
import CandidateProfileFields from './RecruitmentCandidateProfileFields'
import CandidateTrackingPreview from './CandidateTrackingPreview'
import { interviewReady } from '../services/recruitmentInterviewEligibility'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { RecruitmentResumeReference } from './RecruitmentResumeDrawer'
import { useLocation, useNavigate } from 'react-router-dom'
import { Alert, Avatar, Button, Card, Checkbox, Drawer, Dropdown, Empty, Form, Input, InputNumber, Modal, Pagination, Popconfirm, Select, Space, Spin, Tabs, Tag, Tooltip } from 'antd'
import { BranchesOutlined, CalendarOutlined, DeleteOutlined, EditOutlined, FileAddOutlined, FileSearchOutlined, MailOutlined, PhoneOutlined, RobotOutlined, SearchOutlined, UploadOutlined, UserAddOutlined } from '@ant-design/icons'
import DataTable, { type RemoteTableState } from './DataTable'
import RecruitmentRecordList, { RecruitmentQuickFilters, RecruitmentFilterPanel } from './RecruitmentRecordList'
import OfferLetterPreview, { NativeOfferPreview, RosterOfferPreview } from './OfferLetterPreview'
import FinalOfferActions from './FinalOfferActions'
import FinalOfferSettings from './FinalOfferSettings'
import OfferDocumentRequestFields from './OfferDocumentRequestFields'
import { useOfferDocumentRequests } from '../hooks/useOfferDocumentRequests'
import { useRecruitmentMailComposer } from '../hooks/useRecruitmentMailComposer'
import { getOfferReleaseIntent, reviseFinalOffer, sendFinalOffer, type OfferReleaseIntent } from '../services/recruitmentTalentService'
import { getApplicationsPage, type RecruitmentApplicationsPageQuery } from '../services/recruitmentTalentService'
import RecruitmentMailComposerFields from './RecruitmentMailComposerFields'
import RecruitmentMailConversation from './RecruitmentMailConversation'
import EntityAttachmentPanel, { type EntityAttachmentDraft } from './EntityAttachmentPanel'
import RecruitmentAtsScoreDetails from './RecruitmentAtsScoreDetails'
import RecruitmentInterviewEditor from './RecruitmentInterviewEditor'
import { getInternalInterviewCapabilities } from '../services/internalInterviewService'
import InternalInterviewDashboard from './InternalInterviewDashboard'
import RecruitmentBatchInterviewEditor from './RecruitmentBatchInterviewEditor'
import RecruitmentInterviewRounds from './RecruitmentInterviewRounds'
import RecruitmentEditorDrawer from './RecruitmentEditorDrawer'
import RecruitmentGlobalTalentPool from './RecruitmentGlobalTalentPool'
import RecruitmentOfferJoiningWorkspace from './RecruitmentOfferJoiningWorkspace'
import RecruitmentImportedJourneys from './RecruitmentImportedJourneys'
import RecruitmentOfferDeleteAction from './RecruitmentOfferDeleteAction'
import { allRecruitmentOffers, type OfferListRecord } from '../utils/recruitmentOfferLists'
import { wasRosterOfferSent } from '../utils/recruitmentRosterMail'
import RecruitmentOfferMail, { OfferMailProgress } from './RecruitmentOfferMail'
import { useRecruitmentOfferMail } from '../hooks/useRecruitmentOfferMail'
import RecruitmentOfferEmailStatus, { offerEmailRowClass, offerEmailState } from './RecruitmentOfferEmailStatus'
import { approvedCtcColumn } from './RecruitmentOfferCtc'
import { RecruitmentOfferResumeActions } from './RecruitmentOfferResumeActions'
import { hasRecruitmentPermission } from '../utils/requisitionAccess'
import type { JoiningRecord } from '../utils/recruitmentJoiningSelection'
import RecruitmentInternalCandidateForm from './RecruitmentInternalCandidateForm'
import RecruitmentResumeIntake, { type RecruitmentResumeIntakeMode } from './RecruitmentResumeIntake'
import SearchSelect, { selectOptions } from './SearchSelect'
import { getEntityAttachments, openAttachmentWithTicket, uploadEntityAttachment } from '../services/attachmentService'
import { getClients } from '../services/payrollService'
import { getRecruitmentOpenPositions } from '../services/recruitmentService'
import { getEmployeeManagerUsers, getWorkLocations } from '../services/settingsService'
import { completeCandidateChecklistItem, convertCandidateToEmployee, previewEmployeeConversion, type EmployeeConversionPreview, createApplication, deleteApplication, deleteCandidate, deleteInterview, generateOfferLetter, getApplications, getCandidate, getCandidates, getInterviews, getOffers, moveApplicationCandidateToGlobalTalentPool, moveApplicationsToGlobalTalentPool, overrideApplicationScore, saveCandidate, saveCandidateProfileSections, saveOffer, scoreApplication, sendInterviewInvite, updateOfferStatus, uploadCandidateResume } from '../services/recruitmentTalentService'
import { useAuthSession } from './AuthGate'
import type { AttachmentFieldConfiguration, Client, ConvertCandidateToEmployeeRequest, EntityAttachment, RecruitmentApplicationScore, RecruitmentCandidate, RecruitmentCandidateApplication, RecruitmentCandidateCertification, RecruitmentCandidateDetail, RecruitmentCandidateEducation, RecruitmentCandidateExperience, RecruitmentCandidateChecklistItem, RecruitmentInterview, RecruitmentOffer, RecruitmentOpenPosition, SaveRecruitmentCandidate, WorkLocation, WorkflowApprover } from '../types/payroll'
import type { RecruitmentApplicationListRow } from '../types/payroll'
import { useToast } from './ToastProvider'
import { formatApiDateTime } from '../utils/apiDateTime'
import { useRecruitmentAgenticTask, type RecruitmentAgenticContext } from './agentic/RecruitmentAgenticContext'
import { agenticApplicationContext, agenticContextRow, agenticResumeReceiptContext } from '../utils/agenticTalentContext'
import './RecruitmentTalentWorkspace.css'

type Mode = 'candidates' | 'applications' | 'interviewQueue' | 'interviews' | 'offers'
const candidate0: SaveRecruitmentCandidate = { id: 0, clientId: 0, firstName: '', lastName: '', email: '', phone: '', currentCompany: '', currentTitle: '', totalExperienceMonths: 0, currentLocation: '', preferredLocationsJson: '[]', noticePeriodDays: null, currentCtc: null, expectedCtc: null, highestQualification: '', sourceType: 'Direct', sourceReferenceId: null, profileStatus: 'Active', consentStatus: 'Pending', consentCapturedAt: null, retentionUntil: null }
const conversion0: ConvertCandidateToEmployeeRequest = { employeeCode: '', dateOfJoining: '', workEmail: '', gender: '', department: '', designation: '', grade: '', workLocationId: 0, reportingManagerId: 0, reportingManagerUserId: null, portalAccess: true, salaryStructureId: '', annualCtc: 0 }
const canApplyCandidate = (row: RecruitmentCandidate) => row.profileStatus === 'Active' && row.consentStatus !== 'Revoked' && (!row.retentionUntil || new Date(row.retentionUntil).getTime() >= Date.now())
const canMoveApplication = (row: RecruitmentCandidateApplication) => !['Rejected', 'Withdrawn', 'Joined'].includes(row.currentStage) && !row.currentStage.startsWith('Offer')
type ApplicationQuickFilter = 'all' | 'new' | 'needs-score' | 'scored' | 'review' | 'ineligible' | 'pipeline' | 'rejected'
const rejectedApplication = (row: RecruitmentCandidateApplication) => /reject|withdraw/i.test(`${row.currentStage} ${row.currentStatus}`)
const publicJobApplication = (row: RecruitmentCandidateApplication) => /public\s*job|career/i.test(row.sourceType || '')
const canOverrideAts = (row: RecruitmentCandidateApplication) => row.atsScore != null
  && !row.atsOverridden
  && (row.atsScore < (row.atsShortlistThreshold || 60) || /ineligible|needsreview/i.test(row.scoreStatus || ''))
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]?.toUpperCase()).join('') || 'C'
const experienceLabel = (months: number) => months > 0 ? `${Math.floor(months / 12)}y ${months % 12}m` : 'Not specified'
const sentNativeOfferDocument = (row: RecruitmentOffer) => row.lastSentFinalOfferDocumentPublicId || row.lastSentOfferDocumentPublicId
const offerStage = (row: OfferListRecord) => {
  if (['Released', 'Pending Candidate'].includes(row.status)) return 'Awaiting acceptance'
  if (row.status === 'Pending Approval') return 'Awaiting approval'
  if (row.status === 'Approved') return 'Ready to release'
  return row.status
}
const offerStageFilters = [
  { key: 'draft', label: 'Draft', tone: 'orange', matches: (row: OfferListRecord) => row.status === 'Draft' },
  { key: 'approval', label: 'Awaiting approval', tone: 'purple', matches: (row: OfferListRecord) => row.status === 'Pending Approval' },
  { key: 'ready', label: 'Ready to release', tone: 'green', matches: (row: OfferListRecord) => row.status === 'Approved' },
  { key: 'pending', label: 'Awaiting acceptance', tone: 'blue', matches: (row: OfferListRecord) => offerStage(row) === 'Awaiting acceptance' },
  { key: 'negotiation', label: 'Negotiation', tone: 'purple', matches: (row: OfferListRecord) => row.status === 'Negotiation' },
  { key: 'accepted', label: 'Accepted', tone: 'green', matches: (row: OfferListRecord) => row.status === 'Accepted' },
  { key: 'closed', label: 'Closed', tone: 'red', matches: (row: OfferListRecord) => ['Rejected', 'Withdrawn', 'Expired'].includes(row.status) },
]
const sentDeliveryState = (row: OfferListRecord) => {
  const latest = offerEmailState(row)
  if (['Bounced', 'Send failed', 'Failed'].includes(latest)) return 'Delivery issue'
  if (latest === 'Queued') return 'Resend queued'
  return 'Sent'
}
const sentOfferFilters = [
  { key: 'sent', label: 'Sent', tone: 'green' },
  { key: 'resend', label: 'Resend queued', tone: 'blue' },
  { key: 'failed', label: 'Delivery issue', tone: 'red' },
].map(group => ({ ...group, matches: (row: OfferListRecord) => sentDeliveryState(row) === group.label }))
const finalOfferMailText = { subject: 'Final signed offer - {{positionTitle}}', body: 'Dear {{candidateName}},\n\nPlease find your final signed offer letter attached.\n\nRegards,\nHR Team' }
const currentCandidateResume = (detail?: RecruitmentCandidateDetail | null) =>
  detail?.resumes.find(row => row.isPrimary && row.attachmentAvailable !== false && row.attachmentPublicId)
  ?? detail?.resumes.find(row => row.attachmentAvailable !== false && row.attachmentPublicId)
const RecruitmentResumeDrawer = lazy(() => import('./RecruitmentResumeDrawer'))
const CandidateInterviewReview = lazy(() => import('./CandidateInterviewReview'))

function NewInterviewMenu({ onSelect }: { onSelect: (startNow: boolean) => void }) {
  return <Dropdown menu={{ items: [
    { key: 'later', label: 'Create a meeting for later', icon: <CalendarOutlined /> },
    { key: 'now', label: 'Start an instant meeting', icon: <CalendarOutlined /> },
  ], onClick: ({ key }) => onSelect(key === 'now') }}>
    <Button type="primary" icon={<CalendarOutlined />}>New interview</Button>
  </Dropdown>
}

function AddCandidateMenu({ onSelect }: { onSelect: (target: 'talentPool' | 'job') => void }) {
  return <Dropdown trigger={['hover']} menu={{ items: [
    { key: 'talentPool', label: 'Add to Talent Pool', icon: <UserAddOutlined /> },
    { key: 'job', label: 'Add candidate to job', icon: <UploadOutlined /> },
  ], onClick: ({ key }) => onSelect(key as 'talentPool' | 'job') }}>
    <Button icon={<UserAddOutlined />}>Add candidate</Button>
  </Dropdown>
}

export default function RecruitmentTalentWorkspace({ mode, initialClientId = 0, negotiationMode = false }: { mode: Mode; initialClientId?: number; negotiationMode?: boolean }) {
  const recordView = useRecruitmentView()
  const navigate = useNavigate()
  const location = useLocation()
  const notify = useToast()
  const session = useAuthSession()
  const canDeleteRecruitmentData = Boolean(session?.user.permissions.includes('settings.manage'))
  const canManageOffers = hasRecruitmentPermission(session?.user, 'recruitment.offer.manage', 'recruitment.proposal.manage')
  const canIssueOffers = hasRecruitmentPermission(session?.user, 'recruitment.offer.issue')
  const mailLink = new URLSearchParams(location.search)
  const mailJobId = mode === 'offers' && !negotiationMode && canIssueOffers && initialClientId > 0
    && Number(mailLink.get('clientId')) === initialClientId ? mailLink.get('mailJobId') || '' : ''
  const offerMailScope = JSON.stringify([session?.user.id, session?.user.clientAccessMode, session?.user.assignedClientIds, session?.user.recruitmentScopeMode, session?.user.recruitmentLocationIds])
  const offerMail = useRecruitmentOfferMail(initialClientId, !!mailJobId, offerMailScope)
  const closeOfferMailProgress = () => {
    mailLink.delete('mailJobId')
    navigate({ pathname: location.pathname, search: mailLink.toString(), hash: location.hash }, { replace: true })
  }
  const canCloseOffers = hasRecruitmentPermission(session?.user, 'recruitment.offer.manage')
  const canOpenEmployeeLists = hasRecruitmentPermission(session?.user, 'recruitment.candidate.manage', 'recruitment.offer.manage', 'recruitment.offer.issue')
  const canScheduleInterviews = !!session?.user.permissions.some(permission => ['recruitment.interview.schedule', 'recruitment.manage', 'settings.manage'].includes(permission))
  const canReviewRounds = hasRecruitmentPermission(session?.user, 'recruitment.interview.schedule', 'recruitment.interview.panel')
  const canManageCandidates = hasRecruitmentPermission(session?.user, 'recruitment.candidate.manage')
  const canUploadOfferResume = canManageCandidates
    && Boolean(session?.user.permissions.some(permission => ['recruitment.manage', 'settings.manage', 'attachment.recruitment.upload'].includes(permission)))
  const canRunAts = !!session?.user.permissions.some(permission => ['recruitment.manage', 'settings.manage'].includes(permission))
  const canConvertEmployees = !!session?.user.permissions.some(permission => ['employees.manage', 'settings.manage'].includes(permission))
  const [agenticDataReady, setAgenticDataReady] = useState(false)
  const [agenticResumePositionId, setAgenticResumePositionId] = useState(0)
  const [agenticResumePostingId, setAgenticResumePostingId] = useState<number | null>(null)
  const [agenticReview, setAgenticReview] = useState<{ kind: 'screening' | 'documents'; candidateId: number; applicationId: number } | null>(null)
  const [agenticNegotiationApplicationId, setAgenticNegotiationApplicationId] = useState(0)
  const [agenticFinalOffer, setAgenticFinalOffer] = useState<RecruitmentOffer | null>(null)
  const [agenticBatchPositionId, setAgenticBatchPositionId] = useState(0)
  const [agenticReturnOpen, setAgenticReturnOpen] = useState(false)
  const [bulkReturning, setBulkReturning] = useState(false)
  const [bulkReturnError, setBulkReturnError] = useState('')
  const [clients, setClients] = useState<Client[]>([])
  const [workLocations, setWorkLocations] = useState<WorkLocation[]>([])
  const [panelUsers, setPanelUsers] = useState<WorkflowApprover[]>([])
  const [positions, setPositions] = useState<RecruitmentOpenPosition[]>([])
  const [candidates, setCandidates] = useState<RecruitmentCandidate[]>([])
  const [workspaceApplications, setApplications] = useState<RecruitmentCandidateApplication[]>([])
  const [interviews, setInterviews] = useState<RecruitmentInterview[]>([])
  const [internalInterviewsEnabled, setInternalInterviewsEnabled] = useState(false)
  useEffect(() => { if (mode === 'interviews') void getInternalInterviewCapabilities().then(value => setInternalInterviewsEnabled(value.enabled)) }, [mode])
  const [offers, setOffers] = useState<RecruitmentOffer[]>([])
  const [recordsLoading, setRecordsLoading] = useState(true)
  const [offerRoster, setOfferRoster] = useState<{ clientId: number; rows: DocumentRosterRow[] }>({ clientId: 0, rows: [] })
  const [rosterMailRequest, setRosterMailRequest] = useState<{ clientId: number; ids: number[]; resend?: boolean } | null>(null)
  useEffect(() => { setRosterMailRequest(null) }, [initialClientId, offerMailScope])
  const [rosterOfferEdit, setRosterOfferEdit] = useState<DocumentRosterRow | null>(null)
  const [rosterOpenRequest, setRosterOpenRequest] = useState(0)
  const [candidateDraft, setCandidateDraft] = useState<SaveRecruitmentCandidate | null>(null)
  const [detail, setDetail] = useState<RecruitmentCandidateDetail | null>(null)
  const [interviewReview, setInterviewReview] = useState<{
    clientId: number; candidateId: number; applicationId: number; initialInterviewId?: number; initialRound?: RecruitmentInterview
  }>()
  const [resumePreview, setResumePreview] = useState<RecruitmentResumeReference | null>(null)
  const [resumeApplicationId, setResumeApplicationId] = useState<number | null>(null)
  const [candidateAttachments, setCandidateAttachments] = useState<EntityAttachment[]>([])
  const [applicationDraft, setApplicationDraft] = useState({ candidateId: 0, positionId: 0, sourceType: 'Direct' })
  const [interviewDraft, setInterviewDraft] = useState<{ applicationId: number; interview?: RecruitmentInterview; standalone?: boolean; startNow?: boolean; initialDecision?: 'Selected' | 'Rejected' } | null>(null)
  const [feedbackInterview, setFeedbackInterview] = useState<RecruitmentInterview | null>(null)
  useEffect(() => {
    if (mode !== 'interviews') return
    const query = new URLSearchParams(location.search)
    const feedbackId = Number(query.get('feedbackInterviewId') || 0)
    const decisionId = Number(query.get('decisionInterviewId') || 0)
    const interview = interviews.find(row => row.id === (feedbackId || decisionId))
    if (!interview) return // Only the existing server-authorized interview list can open the drawer.
    if (feedbackId) setFeedbackInterview(interview)
    else if (decisionId) setInterviewDraft({ applicationId: interview.applicationId, interview })
    query.delete('feedbackInterviewId'); query.delete('decisionInterviewId')
    navigate(`${location.pathname}${query.size ? `?${query}` : ''}`, { replace: true })
  }, [mode, interviews, location.pathname, location.search, navigate])
  const [offerDraft, setOfferDraft] = useState<Partial<RecruitmentOffer> & { applicationId: number } | null>(null)
  const [offerDraftSaving, setOfferDraftSaving] = useState(false)
  const offerDraftCanReview = !!offerDraft?.id && !negotiationMode && canIssueOffers
  const [offerStatusDraft, setOfferStatusDraft] = useState<{ row: RecruitmentOffer; status: 'Rejected' | 'Negotiation' | 'Withdrawn'; reason: string } | null>(null)
  const [offerRelease, setOfferRelease] = useState<({ row: RecruitmentOffer } & ({ finalSigned?: false } | { finalSigned: true; resend: boolean; requestId: string })) | null>(null)
  const [finalOfferRevision, setFinalOfferRevision] = useState<{ row: RecruitmentOffer; candidateName: string; note: string } | null>(null)
  const [finalOfferRevisionBusy, setFinalOfferRevisionBusy] = useState(false)
  const [finalOfferRevisionError, setFinalOfferRevisionError] = useState('')
  const offerDocumentRelease = offerRelease?.row
  const finalSigned = !!offerRelease?.finalSigned
  const releaseDocumentPublicId = finalSigned ? offerDocumentRelease?.finalOfferLetterAttachmentPublicId : offerDocumentRelease?.offerLetterAttachmentPublicId
  const [offerDocumentBusy, setOfferDocumentBusy] = useState(false)
  const [offerDocumentAttempted, setOfferDocumentAttempted] = useState(false)
  const [offerDocumentError, setOfferDocumentError] = useState('')
  const [offerConversation, setOfferConversation] = useState<{ clientId: number; sourceId: number; sourceType: 'Offer' | 'Roster'; candidateName: string } | null>(null)
  const [offerReleaseIntent, setOfferReleaseIntent] = useState<{ documentPublicId?: string | null; value: OfferReleaseIntent | null; error: string }>({ value: null, error: '' })
  const [offerReleaseIntentRevision, setOfferReleaseIntentRevision] = useState(0)
  useEffect(() => {
    const offerId = offerDocumentRelease?.id || 0
    let active = true
    setOfferReleaseIntent({ documentPublicId: releaseDocumentPublicId, value: null, error: '' })
    if (offerId) void getOfferReleaseIntent(offerId, finalSigned).then(result => {
      if (active) setOfferReleaseIntent({ documentPublicId: releaseDocumentPublicId, value: result.ok ? result.data : null, error: result.ok ? '' : result.error || 'Unable to check offer approval requirements.' })
    }).catch(() => { if (active) setOfferReleaseIntent({ documentPublicId: releaseDocumentPublicId, value: null, error: 'Unable to check offer approval requirements. Retry before submitting.' }) })
    return () => { active = false }
  }, [offerDocumentRelease?.id, releaseDocumentPublicId, finalSigned, offerReleaseIntentRevision])
  const releaseIntent = offerReleaseIntent.documentPublicId === releaseDocumentPublicId ? offerReleaseIntent.value : null
  const releaseSendsEmail = !!releaseIntent && !releaseIntent.requiresApproval
  const offerDocuments = useOfferDocumentRequests(offerDocumentRelease?.clientId || 0, !!offerDocumentRelease && !finalSigned)
  const offerComposer = useRecruitmentMailComposer(releaseSendsEmail ? offerDocumentRelease?.clientId || 0 : 0, `native:${offerDocumentRelease?.id || 0}:${finalSigned ? 'final' : 'initial'}`, finalSigned ? finalOfferMailText : undefined)
  const [checklistDraft, setChecklistDraft] = useState<{ item: RecruitmentCandidateChecklistItem; attachmentPublicId: string } | null>(null)
  const [conversionPreview, setConversionPreview] = useState<EmployeeConversionPreview | null>(null)
  const [conversionBusy, setConversionBusy] = useState(false)
  const [conversionDraft, setConversionDraft] = useState<{ applicationId: number; data: ConvertCandidateToEmployeeRequest } | null>(null)
  const [profileDraft, setProfileDraft] = useState<{ experience: RecruitmentCandidateExperience[]; education: RecruitmentCandidateEducation[]; certifications: RecruitmentCandidateCertification[] } | null>(null)
  const [scoreOverrideDraft, setScoreOverrideDraft] = useState<{ row: RecruitmentApplicationScore; score: number; reason: string } | null>(null)
  const [resumeIntakeMode, setResumeIntakeMode] = useState<RecruitmentResumeIntakeMode | null>(null)
  const [resumeIntakeTarget, setResumeIntakeTarget] = useState<RecruitmentCandidateApplication | null>(null)
  const [resumeIntakeTalentPoolOnly, setResumeIntakeTalentPoolOnly] = useState(false)
  const [candidateFormOpen, setCandidateFormOpen] = useState(() => new URLSearchParams(location.search).get('add') === '1')
  const [applicationQuickFilter, setApplicationQuickFilter] = useRecruitmentPreference<ApplicationQuickFilter>('applicationQuickFilter', 'all')
  const [applicationSearch, setApplicationSearch] = useRecruitmentPreference('applicationSearch', '')
  const [applicationPositionId, setApplicationPositionId] = useRecruitmentPreference('applicationPositionId', 0)
  const [applicationSource, setApplicationSource] = useRecruitmentPreference('applicationSource', '')
  const [applicationStage, setApplicationStage] = useRecruitmentPreference('applicationStage', '')
  const [applicationScoreBand, setApplicationScoreBand] = useRecruitmentPreference('applicationScoreBand', '')
  const [applicationEligibility, setApplicationEligibility] = useRecruitmentPreference('applicationEligibility', '')
  const [applicationSort, setApplicationSort] = useRecruitmentPreference('applicationSort', 'recent')
  const [applicationPageSize, setApplicationPageSize] = useRecruitmentPreference('applicationPageSize', 25)
  const [applicationPaging, setApplicationPaging] = useState({ scope: '', page: 1 })
  const [tableFilters, setTableFilters] = useRecruitmentPreference<RemoteTableState['filters']>('applicationTableFilters', {})
  const [tableSort, setTableSort] = useState<RemoteTableState['sort']>()
  const [applicationSearchTerm, setApplicationSearchTerm] = useState(applicationSearch.trim())
  useEffect(() => {
    const timer = window.setTimeout(() => setApplicationSearchTerm(applicationSearch.trim()), 250)
    return () => window.clearTimeout(timer)
  }, [applicationSearch])
  const applicationFilters = useMemo<RecruitmentApplicationsPageQuery>(() => ({
    includeStageMoves: canScheduleInterviews || undefined,
    clientId: initialClientId, positionId: applicationPositionId || undefined, search: applicationSearchTerm,
    sort: applicationSort, ...(recordView === 'Table'
      ? { columnFilters: JSON.stringify(tableFilters), columnSort: tableSort?.key, direction: tableSort?.direction }
      : { source: applicationSource, stage: applicationStage, eligibility: applicationEligibility, scoreBand: applicationScoreBand, quickFilter: applicationQuickFilter }),
  }), [initialClientId, applicationPositionId, applicationSearchTerm, applicationSort, recordView, tableFilters, tableSort, applicationSource, applicationStage, applicationEligibility, applicationScoreBand, applicationQuickFilter, canScheduleInterviews])
  const applicationPageScope = JSON.stringify(applicationFilters)
  const applicationPageNumber = applicationPaging.scope === applicationPageScope ? applicationPaging.page : 1
  const pagedApplications = mode === 'applications' && initialClientId > 0
  const applicationQuery = useMemo(() => pagedApplications ? { ...applicationFilters, page: applicationPageNumber, pageSize: applicationPageSize } : null,
    [pagedApplications, applicationFilters, applicationPageNumber, applicationPageSize])
  const applicationPage = useRecruitmentApplicationsPage(applicationQuery)
  const reloadApplicationPage = applicationPage.reload
  const visibleApplications = applicationPage.data?.rows ?? []
  const applications = mode === 'applications' ? visibleApplications : workspaceApplications
  const setApplicationPage = (page: number, pageSize: number) => {
    setApplicationPaging({ scope: applicationPageScope, page: pageSize === applicationPageSize ? page : 1 })
    setApplicationPageSize(pageSize)
  }
  const [bulkReturnPageNumber, setBulkReturnPageNumber] = useState(1)
  const bulkReturnQuery = useMemo(() => agenticReturnOpen && pagedApplications
    ? { clientId: initialClientId, quickFilter: 'rejected', excludeTalentPool: true, includeFacets: false, page: bulkReturnPageNumber, pageSize: 25 }
    : null, [agenticReturnOpen, pagedApplications, initialClientId, bulkReturnPageNumber])
  const bulkReturnPage = useRecruitmentApplicationsPage(bulkReturnQuery)
  const reloadBulkReturnPage = bulkReturnPage.reload
  const exportController = useRef<AbortController | null>(null)
  useEffect(() => () => exportController.current?.abort(), [initialClientId])
  const fetchApplicationExport = async () => {
    const controller = new AbortController()
    exportController.current?.abort(); exportController.current = controller
    const rows = new Map<number, RecruitmentApplicationListRow>()
    let total = 0
    for (let page = 1; page === 1 || (page - 1) * 100 < total; page++) {
      const result = await getApplicationsPage({ ...applicationFilters, page, pageSize: 100, includeFacets: false }, { signal: controller.signal })
      if (!result.ok || !result.data) throw new Error(result.error || 'Could not load the filtered applicants for export.')
      total = result.data.total
      if (result.data.page !== page || !result.data.rows.length) break
      for (const row of result.data.rows) rows.set(row.id, row)
    }
    return [...rows.values()]
  }
  const [batchInterviewOpen, setBatchInterviewOpen] = useState(false)
  const [batchInterviewApplicationIds, setBatchInterviewApplicationIds] = useRecruitmentPreference<number[]>('batchInterviewApplicationIds', [])
  const [talentPoolDraft, setTalentPoolDraft] = useState<RecruitmentCandidateApplication | null>(null)
  const [selectedRejectedApplicationIds, setSelectedRejectedApplicationIds] = useState<number[]>([])
  const routeQuery = new URLSearchParams(location.search)
  const requestedPostingId = Number(routeQuery.get('jobPostingId') || 0)
  const requestedPositionId = Number(routeQuery.get('positionId') || 0)
  const requestedUploadMode = routeQuery.get('upload')
  const closeCandidateForm = () => {
    setCandidateFormOpen(false)
    const params = new URLSearchParams(location.search)
    params.delete('add')
    params.delete('jobPostingId')
    const query = params.toString()
    navigate(`${location.pathname}${query ? `?${query}` : ''}`, { replace: true })
  }
  const closeResumeIntake = () => {
    setResumeIntakeMode(null)
    setResumeIntakeTarget(null)
    setResumeIntakeTalentPoolOnly(false)
    setAgenticResumePositionId(0); setAgenticResumePostingId(null)
    resumesAgent.cancel()
    const params = new URLSearchParams(location.search)
    if (!params.has('upload')) return
    params.delete('upload')
    const query = params.toString()
    navigate(`${location.pathname}${query ? `?${query}` : ''}`, { replace: true })
  }

  const clientProfiles = mode === 'candidates' && new URLSearchParams(location.search).get('pool') === 'client'
  const needsPositions = mode === 'applications' && initialClientId > 0 || clientProfiles || mode === 'interviewQueue'
    || mode === 'interviews' && canScheduleInterviews || mode === 'offers'

  const loadRecords = useCallback(async (stillSafe: () => boolean = () => true, signal?: AbortSignal) => {
    const current = () => !signal?.aborted && stillSafe()
    if (mode === 'applications') return current()
    const options = { loader: false, signal }
    const filters = { clientId: initialClientId || undefined, ...(negotiationMode ? { negotiationOnly: true } : {}) }
    const withinClient = <T extends { clientId: number },>(rows: T[]) => initialClientId ? rows.filter(row => row.clientId === initialClientId) : rows
    const readApplications = () => getApplications(filters, options).then(withinClient)
    const readInterviews = () => getInterviews(initialClientId, options).then(withinClient)
    const showRows = <T,>(read: Promise<T[]>, setRows: (rows: T[]) => void, primary = false) => read.then(rows => {
      if (current()) { setRows(rows); if (primary) setRecordsLoading(false) }
    })
    if (mode === 'candidates') {
      // Resume Bank owns its own queries; only the client profiles list uses these records.
      if (clientProfiles && initialClientId) await showRows(getCandidates('', '', initialClientId, options), setCandidates, true)
      return current()
    }
    if (mode === 'interviews') {
      // Panel users must not depend on (or request) HR-only candidates/offers endpoints.
      await Promise.all([
        showRows(readInterviews(), setInterviews, true),
        canScheduleInterviews ? showRows(readApplications(), setApplications) : Promise.resolve(),
      ])
      return current()
    }
    if (mode === 'interviewQueue') {
      const [rows, rounds] = await Promise.all([readApplications(), readInterviews()])
      if (!current()) return false
      setApplications(rows)
      setInterviews(rounds)
      setBatchInterviewApplicationIds(ids => ids.filter(id => rows.some(row => row.id === id && interviewReady(row, rounds))))
      setRecordsLoading(false)
      return true
    }
    await Promise.all([
      showRows(getCandidates('', '', initialClientId || undefined, options), setCandidates),
      showRows(readApplications(), setApplications),
      mode === 'offers' ? showRows(getOffers(initialClientId, options).then(withinClient), setOffers, true) : Promise.resolve(),
    ])
    return current()
  }, [initialClientId, mode, clientProfiles, canScheduleInterviews, negotiationMode])
  const load = useCallback(async () => {
    if (mode === 'applications') { reloadApplicationPage(); if (agenticReturnOpen) reloadBulkReturnPage() }
    else await loadRecords()
  }, [mode, agenticReturnOpen, reloadApplicationPage, reloadBulkReturnPage, loadRecords])
  useEffect(() => {
    if (mode !== 'offers' || negotiationMode || !initialClientId || !canOpenEmployeeLists) return
    let generation = 0
    const refresh = async () => {
      const request = ++generation
      const result = await getDocumentRoster(initialClientId)
      if (request === generation && result.ok) setOfferRoster({ clientId: initialClientId, rows: result.data })
    }
    const changed = () => { void refresh().catch(() => undefined) }
    changed()
    window.addEventListener('recruitment:roster-changed', changed)
    window.addEventListener('focus', changed)
    return () => {
      generation++
      window.removeEventListener('recruitment:roster-changed', changed)
      window.removeEventListener('focus', changed)
    }
  }, [mode, negotiationMode, initialClientId, canOpenEmployeeLists])
  useRecruitmentRefresh(initialClientId, async stillSafe => {
    const [, positionRows] = await Promise.all([loadRecords(stillSafe), needsPositions ? getRecruitmentOpenPositions(initialClientId, { loader: false, optionsOnly: mode === 'applications' }) : Promise.resolve(null)])
    if (!stillSafe()) return false
    if (positionRows) setPositions(positionRows)
    if (mode === 'applications') reloadApplicationPage()
  }, !candidateDraft && !detail && !interviewDraft && !feedbackInterview && !offerDraft && !conversionDraft && !profileDraft && !checklistDraft && !offerDocumentRelease && !offerDocumentBusy && resumeIntakeMode === null && !batchInterviewOpen && !candidateFormOpen)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setAgenticDataReady(false)
    setRecordsLoading(true)
    void Promise.all([
      loadRecords(undefined, signal).finally(() => { if (!signal.aborted) setRecordsLoading(false) }),
      needsPositions ? getRecruitmentOpenPositions(initialClientId, { signal, loader: false, optionsOnly: mode === 'applications' }).then(rows => { if (!signal.aborted) setPositions(rows) }) : Promise.resolve(),
      mode === 'offers' ? getClients(true, false, { loader: false }).then(rows => { if (!signal.aborted) setClients(rows) }) : Promise.resolve(),
      (mode === 'interviews' || mode === 'interviewQueue') && canScheduleInterviews
        ? getEmployeeManagerUsers({ signal, loader: false }).then(rows => { if (!signal.aborted) setPanelUsers(rows) }) : Promise.resolve(),
    ]).finally(() => { if (!signal.aborted) setAgenticDataReady(true) })
    return () => controller.abort()
  }, [initialClientId, loadRecords, mode, canScheduleInterviews, needsPositions])
  useEffect(() => {
    if (!conversionDraft) return
    const controller = new AbortController()
    void getWorkLocations({ signal: controller.signal, loader: false }).then(rows => { if (!controller.signal.aborted) setWorkLocations(rows) })
    return () => controller.abort()
  }, [conversionDraft?.applicationId])
  useEffect(() => {
    if (String(mode) !== 'applications' || !['single', 'bulk'].includes(requestedUploadMode || '')) return
    setResumeIntakeMode(requestedUploadMode as RecruitmentResumeIntakeMode)
  }, [mode, requestedUploadMode])

  const openCandidate = async (id: number, applicationId?: number | null) => {
    const [candidateDetail, documents] = await Promise.all([getCandidate(id), getEntityAttachments('CANDIDATE', id)])
    setDetail(candidateDetail); setCandidateAttachments(documents)
    setResumeApplicationId(applicationId ?? null)
    return candidateDetail
  }
  const viewApplicationResume = async (applicationId: number) => {
    const application = applications.find(row => row.id === applicationId) ?? detail?.applications.find(row => row.id === applicationId)
    const candidateId = application?.candidateId ?? interviews.find(row => row.applicationId === applicationId)?.candidateId
    if (!candidateId) return void notify('No candidate resume is linked to this interview.', 'warning')
    const candidateDetail = detail?.candidate.id === candidateId ? detail : await getCandidate(candidateId)
    if (!candidateDetail) return void notify('Unable to locate the resume. Refresh and try again.', 'error')
    const linkedApplication = application ?? candidateDetail.applications.find(row => row.id === applicationId)
    const resume = applicationId > 0
      ? candidateDetail.resumes.find(row => row.id === linkedApplication?.resumeId && row.attachmentAvailable !== false)
      : currentCandidateResume(candidateDetail)
    if (!resume?.attachmentPublicId) return void notify(applicationId > 0 ? 'The resume linked to this application is unavailable.' : 'No resume is attached to this candidate.', 'warning')
    setResumePreview({ candidateId, candidateName: candidateDetail.candidate.candidateName,
      clientId: linkedApplication?.clientId ?? candidateDetail.candidate.clientId, resumeAttachmentPublicId: resume.attachmentPublicId })
  }
  const openResumeReplacement = (application: RecruitmentCandidateApplication) => {
    setResumeIntakeTalentPoolOnly(false)
    setResumeIntakeTarget(application)
    setResumeIntakeMode('single')
  }
  const refreshDetail = async () => { if (detail?.candidate.id) await openCandidate(detail.candidate.id, resumeApplicationId) }
  const saveCandidateDraft = async () => {
    if (!candidateDraft) return
    const response = await saveCandidate(candidateDraft)
    if (!response.ok || !response.data) return
    setCandidateDraft(null); await load(); await openCandidate(response.data.id, resumeApplicationId)
  }
  const addApplication = async () => {
    const candidateId = applicationDraft.candidateId || detail?.candidate.id || 0
    const response = await createApplication({ ...applicationDraft, candidateId })
    if (!response.ok) return
    if (response.data?.pipelineWarning) notify(response.data.pipelineWarning, 'warning')
    setApplicationDraft({ candidateId: 0, positionId: 0, sourceType: 'Direct' }); await load(); await refreshDetail()
    if (response.data) applicationAgent.complete('Candidate application saved.', agenticApplicationContext(response.data))
  }
  const createStandaloneInterviewApplication = async (input: { fullName: string; email: string; phone: string; positionId: number }) => {
    const response = await postJson('/api/recruitment/interviews/direct-application', input, null as RecruitmentCandidateApplication | null)
    return response.ok ? response.data : null
  }
  const refreshInterviewData = async () => { await load(); await refreshDetail() }
  const selectApplicationAction = async (row: RecruitmentCandidateApplication, action: 'override' | 'pool') => {
    if (action === 'pool') return setTalentPoolDraft(row)
    const candidateDetail = detail?.candidate.id === row.candidateId ? detail : await getCandidate(row.candidateId)
    const score = candidateDetail?.scores.find(item => item.applicationId === row.id && item.isCurrent)
    if (!score) return void notify('Run ATS before overriding its score.', 'warning')
    setScoreOverrideDraft({ row: score, score: score.overrideScore ?? score.totalScore, reason: score.overrideReason || '' })
  }
  const moveToGlobalTalentPool = async () => {
    if (!talentPoolDraft) return
    const response = await moveApplicationCandidateToGlobalTalentPool(talentPoolDraft.id)
    if (!response.ok) return
    setTalentPoolDraft(null)
    await load()
  }
  const moveSelectedRejectedToGlobalTalentPool = async () => {
    if (bulkReturning || !selectedRejectedApplicationIds.length) return
    setBulkReturning(true); setBulkReturnError('')
    try {
      const response = await moveApplicationsToGlobalTalentPool(selectedRejectedApplicationIds)
      if (!response.ok) { setBulkReturnError(response.error || 'The selected candidates could not be moved.'); return }
      setSelectedRejectedApplicationIds([])
      await load()
      if (response.data?.failed) { setBulkReturnError(response.data.errors.join(' ') || `${response.data.failed} candidate(s) need review.`); return }
      if (response.data && response.data.moved > 0) { setAgenticReturnOpen(false); bulkReturnAgent.complete(`${response.data.moved} selected candidate(s) returned to the Global Talent Pool. Their application history is retained.`, { candidateId: 0, applicationId: 0, interviewId: 0, offerId: 0, rosterId: 0 }, { suggestNext: false }) }
    } finally { setBulkReturning(false) }
  }
  const saveOfferDraft = async (review = false) => {
    if (!offerDraft || offerDraftSaving) return
    setOfferDraftSaving(true)
    try {
      const response = await saveOffer({ ...offerDraft, pipelineNegotiation: negotiationMode })
      if (!response.ok) return
      setOfferDraft(null); await load(); await refreshDetail()
      if (response.data) {
        if (review) await openNativeOfferMail(response.data)
        offersAgent.complete('Offer saved. Review the current letter and the next approval or email action.', { applicationId: response.data.applicationId, candidateId: applications.find(row => row.id === response.data?.applicationId)?.candidateId, offerId: response.data.id })
      }
    } finally { setOfferDraftSaving(false) }
  }
  const closeOfferDraft = () => {
    if (offerDraftSaving) return
    setOfferDraft(null)
    if (!detail) setCandidateAttachments([])
    offersAgent.cancel()
  }
  const saveOfferStatusDraft = async () => {
    if (!offerStatusDraft?.reason.trim()) return
    const response = await updateOfferStatus(offerStatusDraft.row.id, offerStatusDraft.status, offerStatusDraft.reason)
    if (!response.ok) return
    setOfferStatusDraft(null); await load(); await refreshDetail()
  }
  const releaseOfferWithDocuments = async () => {
    if (!offerDocumentRelease || !releaseDocumentPublicId || !releaseIntent || (!finalSigned && !offerDocuments.ready) || offerDocumentBusy) return
    const compose = releaseSendsEmail ? offerComposer.capture() : null
    if ((releaseSendsEmail || finalSigned) && !compose) return
    setOfferDocumentBusy(true); setOfferDocumentAttempted(true); setOfferDocumentError('')
    try {
      const response = offerRelease?.finalSigned && compose
        ? await sendFinalOffer(offerDocumentRelease, releaseDocumentPublicId, compose, offerRelease.requestId, offerRelease.resend)
        : await updateOfferStatus(offerDocumentRelease.id, 'Pending Candidate', '', offerDocuments.documentRequests, compose, releaseIntent.requiresApproval)
      if (!response.ok) { setOfferDocumentError(response.error || (finalSigned ? 'Unable to queue the final signed offer email.' : 'Unable to release the offer. Retry with the same requested documents.')); return }
      if (response.data?.status === 'Pending Approval') notify(releaseSendsEmail
        ? 'Approval requirements changed. No email was sent. After approval, reopen Release and choose the email recipients and message.'
        : 'Offer submitted for approval. After approval, choose Send offer email to review recipients and requested documents.', 'info', { duration: 12 })
      setOfferRelease(null); await load(); await refreshDetail()
      if (finalSigned) notify('Final signed offer email queued.', 'success')
      else releaseAgent.complete(response.data?.status === 'Pending Approval' ? 'Offer submitted for approval; candidate email is pending approval.' : 'Offer release saved.', { offerId: response.data?.id || offerDocumentRelease.id, applicationId: offerDocumentRelease.applicationId }, { suggestNext: response.data?.status !== 'Pending Approval' })
    } catch {
      setOfferDocumentError(finalSigned ? 'Email could not be confirmed. Check this offer’s email status before retrying.' : 'The release could not be confirmed. Retry with the same requested documents.')
    } finally { setOfferDocumentBusy(false) }
  }
  const loadOfferDocuments = async (applicationId: number) => {
    const application = applications.find(row => row.id === applicationId)
    setCandidateAttachments(application ? await getEntityAttachments('CANDIDATE', application.candidateId) : [])
  }
  const completeChecklist = async () => {
    if (!checklistDraft) return
    const response = await completeCandidateChecklistItem(checklistDraft.item.applicationId, checklistDraft.item.id, checklistDraft.attachmentPublicId || null)
    if (!response.ok) return
    setChecklistDraft(null); await load(); await refreshDetail()
  }
  const startConversion = (application: RecruitmentCandidateApplication, snapshot = detail) => {
    const position = positions.find(row => row.id === application.positionId)
    const offer = snapshot?.offers.find(row => row.applicationId === application.id && row.status === 'Accepted')
    setConversionPreview(null)
    setConversionDraft({ applicationId: application.id, data: { ...conversion0, dateOfJoining: offer?.proposedJoiningDate?.slice(0, 10) || '', workEmail: snapshot?.candidate.email || application.candidateEmail || '', department: position?.department || '', designation: position?.positionTitle || application.positionTitle, annualCtc: offer?.offeredCtc || 0 } })
  }
  const saveConversion = async () => {
    if (!conversionDraft || conversionBusy) return
    if (!conversionPreview) {
      setConversionBusy(true)
      try { const response = await previewEmployeeConversion(conversionDraft.applicationId, conversionDraft.data); if (response.ok) setConversionPreview(response.data) }
      finally { setConversionBusy(false) }
      return
    }
    if (conversionPreview.identity.blockingReasons.length || (conversionPreview.identity.matchedEmployeeId && conversionDraft.data.existingEmployeeId !== conversionPreview.identity.matchedEmployeeId)) return
    setConversionBusy(true)
    let response
    try { response = await convertCandidateToEmployee(conversionDraft.applicationId, conversionDraft.data) } finally { setConversionBusy(false) }
    if (!response.ok || !response.data) return
    notify(`${response.data.employeeCode} employee profile created.`, 'success')
    setConversionDraft(null); await load(); await refreshDetail()
    onboardingAgent.complete(`${response.data.employeeCode} saved in Employee Master.`, { applicationId: conversionDraft.applicationId })
  }
  const patchConversion = (patch: Partial<ConvertCandidateToEmployeeRequest>) => { setConversionPreview(null); setConversionDraft(current => current ? ({ ...current, data: { ...current.data, ...patch } }) : current) }
  const saveProfileSections = async () => {
    if (!profileDraft || !detail?.candidate.id) return
    const response = await saveCandidateProfileSections(detail.candidate.id, profileDraft)
    if (!response.ok || !response.data) return
    setProfileDraft(null); setDetail(response.data); await load()
  }
  const saveScoreOverride = async () => {
    if (!scoreOverrideDraft) return
    const response = await overrideApplicationScore(scoreOverrideDraft.row.id, scoreOverrideDraft.score, scoreOverrideDraft.reason)
    if (!response.ok) return
    setScoreOverrideDraft(null); await load(); await refreshDetail()
  }
  const currentScoreFor = (applicationId: number) => detail?.scores.find(row => row.applicationId === applicationId && row.isCurrent)
  const candidateFromDetail = detail?.candidate
  const candidateById = useMemo(() => new Map(candidates.map(row => [row.id, row])), [candidates])
  const editCandidate = async (candidateId: number) => {
    const candidate = candidateById.get(candidateId) ?? (await getCandidate(candidateId))?.candidate
    if (!candidate) return void notify('Candidate profile could not be loaded.', 'warning')
    setCandidateDraft({ ...candidate })
  }
  const applicationStages = applicationPage.facets?.stages ?? []
  const applicationCounts = applicationPage.facets?.counts ?? {}
  const applicationMetrics: Array<{ key: ApplicationQuickFilter; label: string; count?: number; tone: string }> = [
    { key: 'all', label: 'All', count: applicationCounts.all, tone: 'blue' },
    { key: 'new', label: 'New applications', count: applicationCounts.new, tone: 'green' },
    { key: 'needs-score', label: 'Needs ATS', count: applicationCounts['needs-score'], tone: 'orange' },
    { key: 'scored', label: 'ATS scored', count: applicationCounts.scored, tone: 'purple' },
    { key: 'review', label: 'Needs review', count: applicationCounts.review, tone: 'orange' },
    { key: 'ineligible', label: 'Not eligible', count: applicationCounts.ineligible, tone: 'red' },
    { key: 'pipeline', label: 'In pipeline', count: applicationCounts.pipeline, tone: 'cyan' },
    { key: 'rejected', label: 'Rejected', count: applicationCounts.rejected, tone: 'red' },
  ]
  const interviewReadyApplications = useMemo(() => applications.filter(row => interviewReady(row, interviews)), [applications, interviews])
  const selectedBatchApplications = useMemo(() => interviewReadyApplications.filter(row => batchInterviewApplicationIds.includes(row.id)), [batchInterviewApplicationIds, interviewReadyApplications])
  const selectedBatchPositionId = selectedBatchApplications[0]?.positionId || 0
  const candidateOptions = selectOptions(candidates.map(row => ({ value: row.id, label: `${row.candidateCode} - ${row.candidateName}` })), 'Select candidate', 0)
  const offerCandidate = candidates.find(candidate => candidate.id === applications.find(application => application.id === offerDraft?.applicationId)?.candidateId)
  const releaseApplication = applications.find(application => application.id === offerDocumentRelease?.applicationId)
  const releaseCandidate = candidates.find(candidate => candidate.id === releaseApplication?.candidateId)
  // Negotiation mode receives only pipeline-qualified applications from the API.
  const offerApplicationOptions = selectOptions(applications.map(row => ({ value: row.id, label: `${row.applicationCode} - ${row.candidateName} / ${row.positionTitle}` })), 'Select application', 0)
  const applicationOptions = selectOptions(applications.map(row => ({ value: row.id, label: `${row.applicationCode} - ${row.candidateName} / ${row.positionTitle}` })), 'Select application', 0)
  const positionOptions = selectOptions(positions.filter(row => !['Closed', 'Cancelled', 'Filled'].includes(row.status)).map(row => ({ value: row.id, label: `${row.positionCode} - ${row.positionTitle}` })), 'Select position', 0)
  const checklistDocumentOptions = checklistDraft ? candidateAttachments
    .filter(file => !checklistDraft.item.attachmentAttributeId || file.attachmentAttributeId === checklistDraft.item.attachmentAttributeId)
    .filter(file => !checklistDraft.item.requiresVerification || file.verificationStatus === 'Verified')
    .map(file => ({ value: file.publicId, label: `${file.originalFileName} · ${file.verificationStatus}` })) : []
  const offerDocumentOptions = candidateAttachments.filter(file => file.attributeCode === 'OFFER_LETTER').map(file => ({ value: file.publicId, label: `${file.originalFileName} · v${file.versionNumber}` }))

  // The agent only opens the native tools below. Their parser, validation, approval,
  // mail and save handlers remain the authority for every operation.
  const scopedApplications = applications.filter(row => row.clientId === initialClientId && row.applicationType === 'Application')
  const scopedPositions = positions.filter(row => row.clientId === initialClientId && !['Closed', 'Cancelled', 'Filled'].includes(row.status))
  const pickApplication = async (agent: Pick<ReturnType<typeof useRecruitmentAgenticTask>, 'choose'>, context: RecruitmentAgenticContext, rows: RecruitmentCandidateApplication[], title: string) => {
    const carried = agenticContextRow(rows, context.applicationId, context.clientId)
    if (carried) return carried
    if (!rows.length) throw new Error('No eligible candidate applications are available for this step. Review the preceding step or choose another candidate.')
    const chosen = await agent.choose({ title, choices: rows.map(row => ({ value: row.id, label: `${row.candidateName} · ${row.applicationCode}`, description: `${row.positionTitle} · ${row.currentStage}` })) })
    return chosen == null ? undefined : rows.find(row => row.id === Number(chosen))
  }
  const resumesAgent = useRecruitmentAgenticTask({ id: 'resumes', clientId: initialClientId, enabled: mode === 'applications' && canManageCandidates, ready: agenticDataReady,
    run: async (context: RecruitmentAgenticContext): Promise<void> => {
      let position = agenticContextRow(scopedPositions, context.positionId, context.clientId)
      if (!position) {
        if (!scopedPositions.length) throw new Error('Create or approve an open position before uploading job applications.')
        const chosen = await resumesAgent.choose({ title: 'Which job are these resumes for?', choices: scopedPositions.map(row => ({ value: row.id, label: `${row.positionCode} · ${row.positionTitle}` })) })
        position = scopedPositions.find(row => row.id === Number(chosen))
      }
      if (!position) return
      const uploadMode = await resumesAgent.choose({ title: 'How many resumes would you like to review?', description: 'The existing parser and AI settings will prefill drafts. Review them before Final upload.', choices: [{ value: 'single', label: 'One resume' }, { value: 'bulk', label: 'Bulk resumes' }], initialValue: 'single' })
      if (uploadMode !== 'single' && uploadMode !== 'bulk') return
      setResumeIntakeTarget(null); setResumeIntakeTalentPoolOnly(false)
      setAgenticResumePositionId(position.id); setAgenticResumePostingId(position.id === context.positionId ? context.jobPostingId || null : null)
      setResumeIntakeMode(uploadMode)
    } })
  const applicationAgent = useRecruitmentAgenticTask({ id: 'application', clientId: initialClientId, enabled: mode === 'applications' && canManageCandidates, ready: agenticDataReady,
    run: async (context: RecruitmentAgenticContext): Promise<void> => {
      const profile = context.clientId === initialClientId && context.candidateId ? (await getCandidate(context.candidateId))?.candidate : undefined
      let candidate = profile?.clientId === initialClientId && canApplyCandidate(profile) ? profile : undefined
      const eligible = candidate ? [candidate] : (await getCandidates('', 'Active', initialClientId, { loader: false }))
        .filter(row => row.clientId === initialClientId && canApplyCandidate(row))
      if (!candidate) {
        if (!eligible.length) throw new Error('No active candidate profile is available. Upload and review a resume first.')
        const chosen = await applicationAgent.choose({ title: 'Which candidate should be linked to a job?', choices: eligible.map(row => ({ value: row.id, label: `${row.candidateName} · ${row.candidateCode}` })) })
        candidate = eligible.find(row => row.id === Number(chosen))
      }
      if (!candidate) return
      setCandidates(eligible)
      setApplicationDraft({ candidateId: candidate.id, positionId: agenticContextRow(scopedPositions, context.positionId, context.clientId)?.id || 0, sourceType: 'Direct' })
    } })
  const screeningAgent = useRecruitmentAgenticTask({ id: 'screening', clientId: initialClientId, enabled: mode === 'applications' && canManageCandidates, ready: agenticDataReady,
    run: async (context: RecruitmentAgenticContext): Promise<void> => {
      const sameScope = context.clientId === initialClientId
      const positionId = sameScope ? context.positionId || undefined : undefined
      const selectedApplication = sameScope && context.applicationId ? agenticContextRow(scopedApplications, context.applicationId, initialClientId) : undefined
      let choices = selectedApplication ? [selectedApplication] : scopedApplications.filter(row => !positionId || row.positionId === positionId)
      if (!selectedApplication && (!choices.length || sameScope && (context.applicationId || context.candidateId))) {
        const result = await getApplicationsPage({ clientId: initialClientId, positionId,
          applicationId: sameScope ? context.applicationId || undefined : undefined,
          candidateId: sameScope ? context.candidateId || undefined : undefined, includeFacets: false })
        if (!result.ok) throw new Error(result.error || 'Could not load the application for screening.')
        choices = result.data?.rows ?? []
      }
      const row = await pickApplication(screeningAgent, context, choices, 'Which application should we screen?')
      if (!row) return
      const action = await screeningAgent.choose({ title: `Screen ${row.candidateName}`, description: 'Review the native ATS evidence and eligibility. Existing scoring and review rules apply.', choices: [
        ...(canRunAts && canMoveApplication(row) && row.resumeId && row.resumeAvailable !== false ? [{ value: 'score', label: row.atsScore == null ? 'Run ATS, then review' : 'Re-run ATS, then review' }] : []),
        { value: 'review', label: 'Review current evidence', description: row.atsScore == null ? 'No ATS score is saved yet.' : `Saved ATS score: ${row.atsScore}` },
      ] })
      if (action == null) return
      if (action === 'score') { const response = await scoreApplication(row.id); if (!response.ok) throw new Error(response.error || 'ATS could not be confirmed. Review the application before retrying.'); await load() }
      const next = await openCandidate(row.candidateId, row.id)
      if (!next) throw new Error('Candidate evidence could not be loaded. Retry the review.')
      setAgenticReview({ kind: 'screening', candidateId: row.candidateId, applicationId: row.id })
    } })
  const interviewAgent = useRecruitmentAgenticTask({ id: 'interview', clientId: initialClientId, enabled: ['interviews', 'interviewQueue'].includes(mode) && canScheduleInterviews, ready: agenticDataReady,
    run: async (context: RecruitmentAgenticContext): Promise<void> => {
      const existing = agenticContextRow(interviews, context.interviewId, context.clientId)
      if (existing && !['Completed', 'Cancelled', 'No Show'].includes(existing.status)) { setInterviewDraft({ applicationId: existing.applicationId, interview: existing }); return }
      const row = await pickApplication(interviewAgent, context, scopedApplications.filter(item => interviewReady(item, interviews)), 'Which ATS-qualified candidate should we schedule?')
      if (row) setInterviewDraft({ applicationId: row.id })
    } })
  const bulkInterviewAgent = useRecruitmentAgenticTask({ id: 'bulk-interviews', clientId: initialClientId, enabled: ['interviews', 'interviewQueue'].includes(mode) && canScheduleInterviews, ready: agenticDataReady,
    run: async context => {
      const eligible = scopedApplications.filter(row => interviewReady(row, interviews))
      const jobIds = [...new Set(eligible.map(row => row.positionId))]
      let target = jobIds.includes(context.positionId || 0) ? context.positionId : undefined
      if (!target) {
        if (!jobIds.length) throw new Error('No applications are ready for batch interview scheduling. Review ATS and the current interview stage first.')
        const selected = await bulkInterviewAgent.choose({ title: 'Which job needs batch interviews?', description: 'Choose the candidates in the existing selection grid, then review their slots and panel before scheduling.', choices: jobIds.map(id => ({ value: id, label: eligible.find(row => row.positionId === id)!.positionTitle })) })
        target = jobIds.find(id => id === Number(selected))
      }
      if (!target) return
      setBatchInterviewApplicationIds(previous => previous.filter(id => eligible.some(row => row.id === id && row.positionId === target)))
      setAgenticBatchPositionId(target)
    } })
  const bulkReturnAgent = useRecruitmentAgenticTask({ id: 'bulk-candidate-return', clientId: initialClientId, enabled: mode === 'applications' && canRunAts, ready: agenticDataReady,
    run: () => {
      setBulkReturnError(''); setBulkReturnPageNumber(1); setAgenticReturnOpen(true)
    } })
  const feedbackAgent = useRecruitmentAgenticTask({ id: 'feedback', clientId: initialClientId, enabled: mode === 'interviews', ready: agenticDataReady,
    run: async (context: RecruitmentAgenticContext): Promise<void> => {
      const rows = interviews.filter(row => row.clientId === context.clientId && !['Cancelled', 'No Show'].includes(row.status))
      let row = agenticContextRow(rows, context.interviewId, context.clientId)
      if (!row) {
        if (!rows.length) throw new Error('No interview is available for feedback. Schedule one first.')
        const chosen = await feedbackAgent.choose({ title: 'Which interview feedback would you like to review?', choices: rows.map(item => ({ value: item.id, label: `${item.candidateName} · ${item.roundCode}`, description: `${item.positionTitle} · ${item.status}` })) })
        row = rows.find(item => item.id === Number(chosen))
      }
      if (row) setFeedbackInterview(row)
    } })
  const decisionAgent = useRecruitmentAgenticTask({ id: 'interview-decision', clientId: initialClientId, enabled: mode === 'interviews', ready: agenticDataReady,
    run: async (context: RecruitmentAgenticContext): Promise<void> => {
      const rows = interviews.filter(row => row.clientId === context.clientId && row.canRecordDecision && !['Cancelled', 'No Show', 'Completed'].includes(row.status))
      let row = agenticContextRow(rows, context.interviewId, context.clientId)
      if (!row) {
        if (!rows.length) throw new Error('No interview is ready for your final decision. Review panel feedback and decision permissions first.')
        const chosen = await decisionAgent.choose({ title: 'Which interview needs your final decision?', choices: rows.map(item => ({ value: item.id, label: `${item.candidateName} · ${item.roundCode}`, description: item.positionTitle })) })
        row = rows.find(item => item.id === Number(chosen))
      }
      if (!row) return
      const decision = await decisionAgent.choose({ title: `Decision for ${row.candidateName}`, description: 'Review the panel evidence in the existing interview editor before recording your decision.', choices: [{ value: 'Selected', label: 'Review for selection' }, { value: 'Rejected', label: 'Review for rejection' }] })
      if (decision === 'Selected' || decision === 'Rejected') setInterviewDraft({ applicationId: row.applicationId, interview: row, initialDecision: decision })
    } })
  const negotiationAgent = useRecruitmentAgenticTask({ id: 'negotiation', clientId: initialClientId, enabled: mode === 'offers' && negotiationMode && canManageOffers, ready: agenticDataReady,
    run: async (context: RecruitmentAgenticContext): Promise<void> => {
      const row = await pickApplication(negotiationAgent, context, scopedApplications, 'Which candidate terms would you like to review?')
      if (row) setAgenticNegotiationApplicationId(row.id)
    } })
  const offersAgent = useRecruitmentAgenticTask({ id: 'offers', clientId: initialClientId, enabled: mode === 'offers' && !negotiationMode && canManageOffers, ready: agenticDataReady,
    run: async (context: RecruitmentAgenticContext): Promise<void> => {
      const existing = agenticContextRow(offers.filter(row => row.status === 'Draft'), context.offerId, context.clientId)
      if (existing) { setOfferDraft({ ...existing }); await loadOfferDocuments(existing.applicationId); return }
      const row = await pickApplication(offersAgent, context, scopedApplications.filter(item => !['Rejected', 'Withdrawn', 'Joined'].includes(item.currentStage)), 'Who should receive this offer?')
      if (!row) return
      const candidate = candidates.find(item => item.id === row.candidateId)
      setOfferDraft({ applicationId: row.id, offeredCtc: candidate?.expectedCtc || 0, currency: 'INR', proposedJoiningDate: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10), status: 'Draft' })
      await loadOfferDocuments(row.id)
    } })
  const releaseAgent = useRecruitmentAgenticTask({ id: 'offer-release', clientId: initialClientId, enabled: mode === 'offers' && !negotiationMode && canIssueOffers, ready: agenticDataReady,
    run: async (context: RecruitmentAgenticContext): Promise<void> => {
      const rows = offers.filter(row => row.clientId === context.clientId && ['Draft', 'Approved'].includes(row.status))
      let row = agenticContextRow(rows, context.offerId, context.clientId)
      if (!row) {
        if (!rows.length) throw new Error('No draft or approved offer is ready for release.')
        const chosen = await releaseAgent.choose({ title: 'Which offer should we prepare for release?', choices: rows.map(item => ({ value: item.id, label: `${item.candidateName} · ${item.offerNumber}`, description: `${item.positionTitle} · ${item.status}` })) })
        row = rows.find(item => item.id === Number(chosen))
      }
      if (!row) return
      if (!row.offerLetterAttachmentPublicId) {
        const action = await releaseAgent.choose({ title: 'Prepare the offer letter', description: 'Generate the letter with the existing configured offer template, then review it before release.', choices: [{ value: 'generate', label: 'Generate letter for review' }] })
        if (action !== 'generate') return
        const response = await generateOfferLetter(row.id)
        if (!response.ok) throw new Error(response.error || 'The letter could not be generated. Review the offer template and retry.')
        await load()
        const refreshed = (await getOffers(context.clientId)).find(item => item.id === row?.id)
        if (!refreshed?.offerLetterAttachmentPublicId) throw new Error('The generated letter is not available yet. Refresh this offer before release.')
        row = refreshed
      }
      setOfferRelease({ row }); setOfferDocumentAttempted(false); setOfferDocumentError('')
    } })
  const documentsAgent = useRecruitmentAgenticTask({ id: 'documents', clientId: initialClientId, enabled: mode === 'offers' && !negotiationMode && canManageCandidates, ready: agenticDataReady,
    run: async (context: RecruitmentAgenticContext): Promise<void> => {
      const row = await pickApplication(documentsAgent, context, scopedApplications, 'Whose documents should we review?')
      if (!row) return
      if (!await openCandidate(row.candidateId, row.id)) throw new Error('Candidate documents could not be loaded.')
      setAgenticReview({ kind: 'documents', candidateId: row.candidateId, applicationId: row.id })
    } })
  const finalOfferAgent = useRecruitmentAgenticTask({ id: 'final-offer', clientId: initialClientId, enabled: mode === 'offers' && !negotiationMode && canIssueOffers, ready: agenticDataReady,
    run: async (context: RecruitmentAgenticContext): Promise<void> => {
      const rows = offers.filter(row => row.clientId === context.clientId && row.status === 'Accepted')
      let row = agenticContextRow(rows, context.offerId, context.clientId)
      if (!row) {
        if (!rows.length) throw new Error('No accepted offer is available for final offer review. Confirm candidate acceptance first.')
        const chosen = await finalOfferAgent.choose({ title: 'Which final offer should we review?', choices: rows.map(item => ({ value: item.id, label: `${item.candidateName} · ${item.offerNumber}`, description: `${item.positionTitle} · ${item.finalApprovalStatus || 'Not requested'}` })) })
        row = rows.find(item => item.id === Number(chosen))
      }
      if (row) setAgenticFinalOffer(row)
    } })
  const onboardingAgent = useRecruitmentAgenticTask({ id: 'onboarding', clientId: initialClientId, enabled: mode === 'offers' && !negotiationMode && canConvertEmployees, ready: agenticDataReady,
    run: async (context: RecruitmentAgenticContext): Promise<void> => {
      const accepted = new Set(offers.filter(row => row.clientId === context.clientId && row.status === 'Accepted').map(row => row.applicationId))
      const row = await pickApplication(onboardingAgent, context, scopedApplications.filter(item => accepted.has(item.id) && !item.joinedEmployeeId), 'Which accepted candidate should join Employee Master?')
      if (!row) return
      const next = await getCandidate(row.candidateId)
      if (!next) throw new Error('Candidate joining details could not be loaded.')
      startConversion(row, next)
    } })
  const onAgenticResumeCompleted = async (result: import('../types/payroll').RecruitmentResumeIntakeResult) => {
    await load()
    if (resumesAgent.active && result.imported > 0 && result.items.every(item => item.success)) {
      setResumeIntakeMode(null)
      resumesAgent.complete(`${result.imported} reviewed resume(s) saved.`, { ...agenticResumeReceiptContext(result, initialClientId), positionId: agenticResumePositionId || undefined })
    }
  }
  const onAgenticInterviewSaved = async (saved?: RecruitmentInterview) => {
    await refreshInterviewData()
    // Assigning an approver or linking an application also calls onSaved without
    // an interview receipt. Those updates are not a saved interview decision.
    if (!saved?.id) return
    const application = scopedApplications.find(row => row.id === (saved?.applicationId || interviewDraft?.applicationId || feedbackInterview?.applicationId))
    const patch = { ...(application ? agenticApplicationContext(application) : {}), interviewId: saved?.id || interviewDraft?.interview?.id || feedbackInterview?.id }
    if (decisionAgent.active && saved.status === 'Completed' && ['Selected', 'Rejected'].includes(saved.result)) decisionAgent.complete(`Interview decision saved: ${saved.result}.`, patch, { suggestNext: saved.result === 'Selected' })
    else if (interviewAgent.active) interviewAgent.complete('Interview schedule saved.', patch)
    else if (feedbackAgent.active) { setFeedbackInterview(null); feedbackAgent.complete('Panel feedback saved.', patch) }
  }
  const closeAgenticCandidate = () => {
    setDetail(null); setCandidateAttachments([]); setAgenticReview(null)
    screeningAgent.cancel(); documentsAgent.cancel()
  }
  const agenticReviewControls = agenticReview && detail?.candidate.id === agenticReview.candidateId ? <Alert showIcon type="info" message={agenticReview.kind === 'screening' ? 'Review ATS evidence and eligibility below' : 'Review uploaded documents and pre-onboarding requirements below'} description="Use the existing review and update controls. Returning to the agent records this review; it does not approve or bypass any requirement." action={<Button data-testid="agentic-talent-finish-review" onClick={async () => {
    const fresh = await getCandidate(agenticReview.candidateId)
    if (!fresh) return void notify('Unable to refresh the current candidate status.', 'error')
    const row = fresh.applications.find(item => item.id === agenticReview.applicationId && item.clientId === initialClientId)
    if (!row) return void notify('This application is no longer available in the selected client.', 'error')
    const remaining = fresh.checklist.filter(item => item.mandatory && item.status !== 'Completed').length
    const task = agenticReview.kind === 'screening' ? screeningAgent : documentsAgent
    setDetail(null); setAgenticReview(null)
    const eligible = recruitmentEligibility(row).isEligible && row.atsScore != null && row.atsScore >= (row.atsShortlistThreshold || 60)
    task.complete(agenticReview.kind === 'screening' ? `ATS evidence reviewed. Eligibility: ${row.eligibilityStatus || row.scoreStatus || 'Not yet verified'}.` : `Document review finished; ${remaining} mandatory checklist item(s) remain.`, agenticApplicationContext(row), { suggestNext: agenticReview.kind === 'screening' ? eligible : remaining === 0 })
  }}>Return to agent</Button>} /> : null

  const applicationEditor = <RecruitmentEditorDrawer open={applicationDraft.candidateId > 0 || (!!detail && applicationDraft.positionId > 0)} eyebrow="Candidate application" title="Add application" description="Link the selected candidate to an open position and record its source." onClose={() => { setApplicationDraft({ candidateId: 0, positionId: 0, sourceType: 'Direct' }); applicationAgent.cancel() }} onSubmit={() => void addApplication()} submitText="Add application" width="min(640px, 96vw)"><Form layout="vertical"><Form.Item label="Candidate"><SearchSelect value={applicationDraft.candidateId || detail?.candidate.id || 0} onChange={value => setApplicationDraft({ ...applicationDraft, candidateId: Number(value) })} options={candidateOptions} /></Form.Item><Form.Item label="Open position"><SearchSelect value={applicationDraft.positionId} onChange={value => setApplicationDraft({ ...applicationDraft, positionId: Number(value) })} options={positionOptions} /></Form.Item><Form.Item label="Source"><Select value={applicationDraft.sourceType} onChange={value => setApplicationDraft({ ...applicationDraft, sourceType: value })} options={['Direct', 'Employee Referral', 'Consultant', 'Vendor', 'Job Portal'].map(value => ({ value, label: value }))} /></Form.Item></Form></RecruitmentEditorDrawer>
  const bulkReturnReview = <Modal title="Return selected candidates to Resume Bank" open={agenticReturnOpen} width="min(1000px,96vw)" confirmLoading={bulkReturning} closable={!bulkReturning} maskClosable={!bulkReturning} onCancel={() => { if (!bulkReturning) { setAgenticReturnOpen(false); bulkReturnAgent.cancel() } }} onOk={moveSelectedRejectedToGlobalTalentPool} okText={`Move selected (${selectedRejectedApplicationIds.length})`} okButtonProps={{ disabled: !selectedRejectedApplicationIds.length }}>
    <p>Select the rejected applications to move. Their job application and pipeline history remain linked.</p>
    {bulkReturnError && <Alert type="error" showIcon message={bulkReturnError} />}
    {bulkReturnPage.error && <Alert type="error" showIcon message={bulkReturnPage.error} />}
    <DataTable rows={bulkReturnPage.data?.rows ?? []} loading={bulkReturnPage.loading} hideSearch hideExport pageSizeOptions={[25]}
      remote={{ page: bulkReturnPage.data?.page ?? bulkReturnPageNumber, pageSize: 25, total: bulkReturnPage.data?.total ?? 0, filters: {},
        onChange: value => setBulkReturnPageNumber(value.page) }}
      columns={[{ key: 'candidateName', label: 'Candidate', sortable: false }, { key: 'applicationCode', label: 'Application', sortable: false },
        { key: 'positionTitle', label: 'Job', sortable: false }, { key: 'currentStage', label: 'Stage', sortable: false }]}
      rowSelection={{ preserveSelectedRowKeys: true, selectedRowKeys: selectedRejectedApplicationIds, onChange: keys => setSelectedRejectedApplicationIds(current => {
        const allowed = new Set([...current, ...(bulkReturnPage.data?.rows ?? []).filter(row => rejectedApplication(row) && !row.isInGlobalTalentPool).map(row => row.id)])
        return keys.map(Number).filter(id => allowed.has(id))
      }) }} />
  </Modal>
  const bulkInterviewSelection = <Modal title="Select candidates for batch interviews" open={agenticBatchPositionId > 0} width="min(1000px,96vw)" onCancel={() => { setAgenticBatchPositionId(0); bulkInterviewAgent.cancel() }} onOk={() => { if (selectedBatchApplications.length) { setAgenticBatchPositionId(0); setBatchInterviewOpen(true) } }} okText={`Review schedule (${selectedBatchApplications.length})`} okButtonProps={{ disabled: !selectedBatchApplications.length }}>
    <p>Select candidates for this job, then review their interview slots, destination, panel and invitations.</p>
    <DataTable rows={interviewReadyApplications.filter(row => row.positionId === agenticBatchPositionId)} columns={[{ key: 'candidateName', label: 'Candidate' }, { key: 'applicationCode', label: 'Application' }, { key: 'positionTitle', label: 'Job' }, { key: 'currentStage', label: 'Stage' }]} rowSelection={{ selectedRowKeys: batchInterviewApplicationIds, onChange: keys => setBatchInterviewApplicationIds(keys.map(Number).filter(id => interviewReadyApplications.some(row => row.id === id && row.positionId === agenticBatchPositionId))) }} />
  </Modal>

  const openNativeOfferMail = async (row: RecruitmentOffer, finalSigned = false, resend = false) => {
    if (finalSigned && !row.finalOfferLetterAttachmentPublicId) return
    const generated = finalSigned || row.offerLetterAttachmentPublicId ? null : await generateOfferLetter(row.id)
    if (generated && (!generated.ok || !generated.data?.offerLetterAttachmentPublicId))
      return void notify(generated.error || 'The offer letter is unavailable. Review its template and offer details.', 'error')
    setOfferRelease(finalSigned ? { row, finalSigned: true, resend, requestId: crypto.randomUUID() } : { row: generated?.data ?? row })
    setOfferDocumentAttempted(false); setOfferDocumentError('')
    if (generated) await load()
  }

  const submitFinalOfferRevision = async () => {
    if (!finalOfferRevision || finalOfferRevisionBusy) return
    setFinalOfferRevisionBusy(true); setFinalOfferRevisionError('')
    try {
      const { row, candidateName, note } = finalOfferRevision
      const result = await reviseFinalOffer(row, candidateName.trim(), note.trim())
      if (!result.ok) { setFinalOfferRevisionError(result.error || 'Unable to request approval for the revised letter.'); return }
      setFinalOfferRevision(null)
      notify('Revised final offer submitted for approval.', 'success')
      window.dispatchEvent(new Event('hrms:actions-changed'))
      await load()
    } catch { setFinalOfferRevisionError('Approval could not be confirmed. Refresh the offer to check its status before retrying.') }
    finally { setFinalOfferRevisionBusy(false) }
  }

  const nativeOfferActions = (row: RecruitmentOffer, sentOnly: boolean) => {
    const maySend = ['Draft', 'Approved', 'Pending Candidate'].includes(row.status)
      && !['Email missing', 'Invalid email', 'Queued', 'Sent', 'Bounced'].includes(row.offerMailState || '')
    const maySendFinal = !negotiationMode && row.status === 'Accepted' && row.finalApprovalStatus === 'Approved'
      && !!row.finalOfferLetterAttachmentPublicId && ['Ready to send', 'Send failed', 'Bounced'].includes(row.finalOfferMailState || '')
    const mayReviseFinal = !negotiationMode && row.status === 'Accepted' && (row.finalApprovalStatus === 'Approved'
      ? !!(row.finalOfferLetterAttachmentPublicId || row.finalOfferError && row.previousFinalOfferLetterAttachmentPublicId)
      : ['Rejected', 'Sent Back'].includes(row.finalApprovalStatus || '') && !!row.previousFinalOfferLetterAttachmentPublicId)
    return <div className="offer-row-actions">
      <div className="offer-row-action-group">
        <NativeOfferPreview row={row} showSent={sentOnly && canIssueOffers && !negotiationMode} />
        {!!row.candidateId && <RecruitmentOfferResumeActions candidateId={row.candidateId} clientId={row.clientId} resumeAttachmentPublicId={row.resumeAttachmentPublicId}
          canUpload={canUploadOfferResume} onUploaded={() => { void load(); window.dispatchEvent(new Event('recruitment:roster-changed')) }} />}
      </div>
      <div className="offer-row-action-group">
        {canIssueOffers && maySend && <Button size="small" type="primary" icon={<MailOutlined />} onClick={() => void openNativeOfferMail(row)}>
          {negotiationMode ? 'Submit negotiated terms' : row.status === 'Approved' || row.status === 'Pending Candidate' ? 'Send offer email' : 'Review & send'}
        </Button>}
        {canIssueOffers && maySendFinal && <Button size="small" type="primary" icon={<MailOutlined />} onClick={() => void openNativeOfferMail(row, true)}>Send final offer</Button>}
        {canIssueOffers && mayReviseFinal && <Button size="small" icon={<EditOutlined />} onClick={() => {
          setFinalOfferRevisionError(''); setFinalOfferRevision({ row, candidateName: row.finalOfferDisplayName || row.candidateName, note: row.finalOfferRevisionNote || '' })
        }}>{row.lastSentFinalOfferDocumentPublicId ? 'Edit & resend' : 'Edit final offer'}</Button>}
        {canIssueOffers && <Button size="small" icon={<MailOutlined />} onClick={() => setOfferConversation({ clientId: row.clientId, sourceId: row.id, sourceType: 'Offer', candidateName: row.candidateName })}>Mailbox</Button>}
        {canManageOffers && row.status === 'Draft' && <Button size="small" onClick={() => { setOfferDraft({ ...row }); void loadOfferDocuments(row.applicationId) }}>Edit</Button>}
        <FinalOfferActions offer={row} reload={load} showDocument={negotiationMode} />
        {(canIssueOffers || canCloseOffers) && ['Pending Candidate', 'Released', 'Negotiation'].includes(row.status) && <>
          {canIssueOffers && <Button size="small" onClick={() => void updateOfferStatus(row.id, 'Accepted').then(load)}>Accept</Button>}
          {canCloseOffers && <Button size="small" danger onClick={() => setOfferStatusDraft({ row, status: 'Rejected', reason: '' })}>Reject</Button>}
        </>}
        {canManageOffers && ['Pending Candidate', 'Released'].includes(row.status) && <Button size="small" onClick={() => setOfferStatusDraft({ row, status: 'Negotiation', reason: '' })}>Negotiate</Button>}
        {canCloseOffers && ['Draft', 'Approved', 'Pending Candidate', 'Released'].includes(row.status) && <Button size="small" danger onClick={() => setOfferStatusDraft({ row, status: 'Withdrawn', reason: '' })}>Withdraw</Button>}
        <RecruitmentOfferDeleteAction target={{ sourceType: 'Offer', sourceId: row.id, clientId: row.clientId }} name={row.candidateName} reference={row.offerNumber} onDeleted={load} />
      </div>
    </div>
  }

  const rosterOfferActions = (row: OfferListRecord, sentOnly: boolean) => {
    const roster = row.rosterOffer
    return <div className="offer-row-actions">
      {roster && <div className="offer-row-action-group">
        <RosterOfferPreview row={roster} canIssue={canIssueOffers} sentOnly={sentOnly} />
        <RecruitmentOfferResumeActions candidateId={roster.candidateId} clientId={roster.clientId} resumeAttachmentPublicId={roster.resumeAttachmentPublicId}
          canUpload={canUploadOfferResume} onUploaded={() => window.dispatchEvent(new Event('recruitment:roster-changed'))} />
      </div>}
      <div className="offer-row-action-group">
        {canIssueOffers && !sentOnly && roster?.canEmailOffer && !wasRosterOfferSent(roster) && <Button size="small" type="primary" icon={<MailOutlined />} onClick={() => setRosterMailRequest({ clientId: roster.clientId, ids: [roster.id] })}>
          Email offer
        </Button>}
        {canIssueOffers && sentOnly && roster && <Button size="small" type="primary" icon={<MailOutlined />} disabled={!roster.canResendOffer}
          title={roster.canResendOffer ? 'Email the offer with current offer details' : roster.offerMailMessage}
          onClick={() => setRosterMailRequest({ clientId: roster.clientId, ids: [roster.id], resend: true })}>Resend</Button>}
        {canIssueOffers && <Button size="small" icon={<MailOutlined />} onClick={() => setOfferConversation({ clientId: row.clientId, sourceId: row.sourceId, sourceType: row.sourceType, candidateName: row.candidateName })}>Mailbox</Button>}
        {roster && (canManageOffers || canManageCandidates) && <Button size="small" icon={<EditOutlined />} onClick={() => setRosterOfferEdit(roster)}>Edit</Button>}
        {!roster && canOpenEmployeeLists && <Button size="small" onClick={() => setRosterOpenRequest(value => value + 1)}>Open employee lists</Button>}
        <RecruitmentOfferDeleteAction target={row} name={row.candidateName} reference={row.offerNumber} onDeleted={async () => {
          await load(); window.dispatchEvent(new Event('recruitment:roster-changed'))
        }} />
      </div>
    </div>
  }
  const offerRosterRows = !negotiationMode && offerRoster.clientId === initialClientId ? offerRoster.rows : []
  const sentOfferCount = canIssueOffers && initialClientId ? offerRosterRows.filter(wasRosterOfferSent).length + offers.filter(row => row.clientId === initialClientId && sentNativeOfferDocument(row)).length : undefined
  const offerList = (rosterRows: JoiningRecord[] = [], loading = false, sentOnly = false) => {
    const listRows = allRecruitmentOffers(offers, rosterRows, initialClientId, offerRosterRows)
      .filter(row => !sentOnly || (row.nativeOffer ? sentNativeOfferDocument(row.nativeOffer) : row.rosterOffer && wasRosterOfferSent(row.rosterOffer)))
    const emailState = sentOnly ? sentDeliveryState : offerEmailState
    const offerEmail = (row: OfferListRecord) => <RecruitmentOfferEmailStatus state={emailState(row)}
      message={sentOnly && emailState(row) === 'Sent' && offerEmailState(row) !== 'Sent'
        ? 'A sent version is available.' : row.rosterOffer?.offerMailMessage || row.finalOfferMailMessage || row.offerMailMessage} />
    return <RecruitmentRecordList key={negotiationMode ? 'negotiation' : sentOnly ? 'sent-offers' : 'offers'}
    rows={listRows}
    loading={(loading || recordsLoading) && (sentOnly ? !sentOfferCount : !offers.length && !rosterRows.length && !offerRosterRows.length)}
    emptyText={sentOnly ? 'No previously sent offers for this client.' : undefined}
    title={row => row.candidateName} subtitle={row => row.positionTitle}
    rowClassName={negotiationMode ? undefined : row => offerEmailRowClass(emailState(row))}
    cardExtra={negotiationMode ? undefined : offerEmail} hiddenCardColumns={['offerEmail']} actionsWidth={315}
    cardSummaryColumns={negotiationMode ? undefined : ['approvedCtc', 'status', 'offerLetter', 'proposedJoiningDate']}
    filters={[
      { key: 'job', label: 'Job role', value: row => row.positionTitle },
      { key: 'status', label: 'Offer status', value: offerStage },
      { key: 'approval', label: 'Final approval', value: row => row.finalApprovalStatus || '' },
      { key: 'letter', label: 'Offer letter', value: row => row.rosterOffer?.releasedAt || row.offerLetterAttachmentPublicId ? 'Available' : 'Missing' },
      ...(negotiationMode ? [] : [{ key: 'offerEmail', label: 'Offer email', value: emailState }]),
    ]}
    quickFilters={(sentOnly ? sentOfferFilters : offerStageFilters).filter(group => listRows.some(group.matches))}
    cardExport
    exportFileName={sentOnly ? "sent-offers" : "recruitment-offers"} actions={row => row.nativeOffer ? nativeOfferActions(row.nativeOffer, sentOnly) : rosterOfferActions(row, sentOnly)}
    columns={[
      { key: 'offerNumber', label: 'Offer' },
      { key: 'sourceType', label: 'Offer source', value: row => row.sourceType === 'Roster' ? 'Employee list' : 'Pipeline' },
      { key: 'candidateName', label: 'Candidate' },
      { key: 'positionTitle', label: 'Position' },
      negotiationMode ? { key: 'offeredCtc', label: 'Annual CTC', value: row => row.offeredCtc > 0 ? row.offeredCtc : '', render: row => row.offeredCtc > 0 ? `${row.currency} ${Number(row.offeredCtc).toLocaleString('en-IN')} / year` : '-' }
        : approvedCtcColumn<OfferListRecord>(row => row.status, true, sentOnly),
      { key: 'offerTemplateName', label: 'Template', render: row => row.offerTemplateName || '-' },
      { key: 'offerLetter', label: 'Letter', render: row => {
        const released = row.rosterOffer?.releasedAt || row.sourceType === 'Roster' && !row.rosterOffer
        const available = released || row.offerLetterAttachmentPublicId
        return <Tag color={available ? 'green' : 'orange'}>{released ? 'Released' : available ? 'Secured' : 'Pending'}</Tag>
      } },
      ...(!negotiationMode ? [{ key: 'offerEmail', label: 'Offer email', width: 235, wrap: true, value: emailState, render: offerEmail }] : []),
      { key: 'approvedBudgetAmount', label: 'Approved budget', render: row => row.approvedBudgetAmount > 0 ? `${row.currency} ${Number(row.approvedBudgetAmount).toLocaleString('en-IN')}` : '-' },
      { key: 'variancePercent', label: 'Variance', render: row => row.stageOfferConfigurationId ? <Tag color={row.varianceExceeded ? 'red' : 'green'}>{Number(row.variancePercent).toFixed(2)}%</Tag> : '-' },
      { key: 'approvalPolicy', label: 'Approval policy', render: row => row.sourceType === 'Roster' ? '-' : row.approvalPolicy || (row.stageOfferConfigurationId ? 'Pipeline direct' : 'Global') },
      { key: 'proposedJoiningDate', label: 'Joining', render: row => row.proposedJoiningDate ? new Date(row.proposedJoiningDate).toLocaleDateString('en-IN') : '-' },
      { key: 'status', label: 'Offer status', value: offerStage, render: offerStage },
    ]} />
  }

  const jobRoleFilter = <Select aria-label="Job role" allowClear showSearch optionFilterProp="label" value={applicationPositionId || undefined}
    onChange={value => setApplicationPositionId(Number(value || 0))} placeholder="All job roles"
    options={positions.map(row => ({ value: row.id, label: `${row.positionTitle} (${row.positionCode})` }))} />
  const resumeDrawer = resumePreview && <Suspense fallback={<Spin aria-label="Loading resume preview" />}>
    <RecruitmentResumeDrawer row={resumePreview} onClose={() => setResumePreview(null)} />
  </Suspense>
  const interviewReviewButton = (row: RecruitmentInterview | RecruitmentApplicationListRow) => {
    if (!canReviewRounds || row.clientId <= 0 || (initialClientId && row.clientId !== initialClientId)) return null
    const round = 'applicationId' in row ? row : undefined
    const applicationId = round ? round.applicationId : row.id
    if (!applicationId || (round && !canScheduleInterviews && !round.isCurrentUserAssignedPanel)) return null
    const profile = detail?.applications.find(item => item.id === applicationId && item.clientId === row.clientId)
    if (!('applicationId' in row) && !row.hasPriorInterview && !row.activeInterviewId &&
      !detail?.interviews.some(item => item.clientId === row.clientId && item.applicationId === row.id)) return null
    return <Button size="small" icon={<FileSearchOutlined />} onKeyDown={event => event.stopPropagation()}
      onClick={() => setInterviewReview({ clientId: row.clientId, applicationId, candidateId: row.candidateId || profile?.candidateId || 0,
        initialRound: round, initialInterviewId: 'applicationId' in row ? row.id : row.activeInterviewId ?? undefined })}>
      {round ? 'Review round' : 'Interview review'}
    </Button>
  }
  const reviewDrawer = interviewReview && canReviewRounds && (!initialClientId || interviewReview.clientId === initialClientId) &&
    <Suspense fallback={<Spin aria-label="Loading interview review" />}>
      <CandidateInterviewReview {...interviewReview} onClose={() => setInterviewReview(undefined)}
        detail={detail?.candidate.id === interviewReview.candidateId && detail.applications.some(item =>
          item.clientId === interviewReview.clientId && item.id === interviewReview.applicationId) ? detail : undefined}/>
    </Suspense>

  if (String(mode) === 'applications') return <div className="talent-workspace">
    {reviewDrawer}
    {resumeDrawer}
    {applicationEditor}
    {bulkReturnReview}
    <section className="candidate-applications-workspace" data-testid="candidate-applications-workspace">
      <PageHeaderPortal slot="recruitment-page-controls"><Space wrap>{recordView !== 'Table' && applicationQuickFilter === 'rejected' && <Popconfirm title="Move selected candidates to Global Talent Pool?" description="Their rejected applications and complete pipeline history will remain linked to the original jobs." okText="Move selected" disabled={!selectedRejectedApplicationIds.length} onConfirm={() => void moveSelectedRejectedToGlobalTalentPool()}><Button disabled={!selectedRejectedApplicationIds.length}>Move selected to Global Talent Pool ({selectedRejectedApplicationIds.length})</Button></Popconfirm>}<AddCandidateMenu onSelect={target => { setResumeIntakeTarget(null); setResumeIntakeTalentPoolOnly(target === 'talentPool'); setResumeIntakeMode('single') }} /><Button type="primary" icon={<UploadOutlined />} onClick={() => { setResumeIntakeTalentPoolOnly(false); setResumeIntakeMode('bulk') }}>Bulk candidate upload</Button></Space></PageHeaderPortal>
      <RecruitmentQuickFilters metrics={applicationMetrics} value={applicationQuickFilter} onChange={setApplicationQuickFilter} label="Application status filters" />
      <div className="candidate-applications-layout">
        <div className="candidate-applications-main">
          <div className="candidate-list-toolbar">
            <Input allowClear prefix={<SearchOutlined />} value={applicationSearch} onChange={event => setApplicationSearch(event.target.value)} placeholder="Search candidates by name, ID, email, phone or job" />
            {recordView === 'Table' && jobRoleFilter}
            <span>Showing <b>{visibleApplications.length}</b> of {applicationPage.data?.total ?? 0} applications</span>
            <Select aria-label="Sort applications" value={applicationSort} onChange={value => { setApplicationSort(value); setTableSort(undefined) }} options={[
              { value: 'recent', label: 'Created date: Recent first' }, { value: 'oldest', label: 'Created date: Oldest first' }, { value: 'score', label: 'ATS score: Highest first' },
            ]} />
          </div>
          {applicationPage.error && <Alert type="error" showIcon message={applicationPage.error} action={<Button size="small" onClick={reloadApplicationPage}>Retry</Button>} />}
          {recordView === 'Table' ? <DataTable fillHeight rows={visibleApplications} loading={applicationPage.loading} getExportRows={fetchApplicationExport} pageSizeOptions={[25, 50, 100]}
            remote={{ page: applicationPage.data?.page ?? applicationPageNumber, pageSize: applicationPage.data?.pageSize ?? applicationPageSize,
              total: applicationPage.data?.total ?? 0, filters: tableFilters, sort: tableSort, filterOptions: applicationPage.facets?.filterOptions,
              onChange: next => { setTableFilters(next.filters); setTableSort(next.sort); setApplicationPage(next.page, next.pageSize) } }} hideSearch emptyText="No applications have arrived through a published job link or manual upload for this client." exportFileName="candidate-applications" actions={row => <Space wrap>{interviewReviewButton(row)}<RecruitmentApplicationDecisionAction application={row} enabled={canManageCandidates} onSaved={async () => { await load(); await refreshDetail() }} /><RecruitmentEligibilityReviewButton applicationId={row.id} disabled={!row.resumeId} onChanged={async () => { await load(); await refreshDetail() }} /><Button size="small" onClick={() => void openCandidate(row.candidateId, row.id)}>Profile</Button><Button size="small" icon={<FileSearchOutlined />} onClick={() => void viewApplicationResume(row.id)}>Resume</Button>{canMoveApplication(row) && <Button size="small" onClick={() => void scoreApplication(row.id).then(load)}>Score</Button>}<Button size="small" type="primary" disabled={!isRecruitmentPipelineCandidate(row)} title={!isRecruitmentPipelineCandidate(row) ? "Review eligibility and meet the ATS cutoff first" : undefined} onClick={() => navigate(`/recruitment/hiring-pipeline?positionId=${row.positionId}`)}>Open pipeline</Button>{canDeleteRecruitmentData && <Popconfirm title="Delete application permanently?" description="This removes its ATS and pipeline data. If it is the candidate's only application, the candidate profile and stored resume file are also permanently deleted." okText="Delete" okButtonProps={{ danger: true }} onConfirm={async () => { const response = await deleteApplication(row.id); if (response.ok) await load() }}><Button size="small" danger icon={<DeleteOutlined />} aria-label={`Delete ${row.applicationCode}`} /></Popconfirm>}</Space>} columns={[
      { key: 'applicationCode', label: 'Application' }, { key: 'candidateName', label: 'Candidate' },
      { key: 'currentCtc', label: 'Current CTC (INR/year)', width: 190, render: row => <CandidateTermBadge candidate={row} field="currentCtc" /> },
      { key: 'expectedCtc', label: 'Expected CTC (INR/year)', width: 190, render: row => <CandidateTermBadge candidate={row} field="expectedCtc" /> },
      { key: 'noticePeriodDays', label: 'Notice period (days)', width: 180, render: row => <CandidateTermBadge candidate={row} field="noticePeriodDays" /> },
      { key: 'positionTitle', label: 'Position', render: row => <><b>{row.positionTitle}</b><small>{row.positionCode}</small></> }, { key: 'clientName', label: 'Client' }, { key: 'sourceType', label: 'Application source', render: row => <Tag color={publicJobApplication(row) ? 'blue' : 'default'}>{publicJobApplication(row) ? 'Published job link' : `Manual · ${row.sourceType || 'Direct'}`}</Tag> }, { key: 'currentStage', label: 'Stage' }, { key: 'recruiterName', label: 'Recruiter' }, { key: 'eligibilityStatus', label: 'Eligibility', value: row => recruitmentEligibility(row).label, render: row => <RecruitmentEligibilityBadge row={row} /> }, { key: 'atsScore', label: 'ATS score', value: row => recruitmentEligibility(row).showScore ? row.atsScore ?? '' : recruitmentEligibility(row).label, render: row => <RecruitmentEligibilityBadge row={row} showScore /> }, { key: 'appliedAt', label: 'Applied', render: row => new Date(row.appliedAt).toLocaleDateString('en-IN') },
    ]} /> : <><div className="candidate-application-list" key={applicationPageScope + ':' + (applicationPage.data?.page ?? applicationPageNumber)}>{visibleApplications.map(row => {
            const isPublic = publicJobApplication(row)
            const source = isPublic ? 'Published job link' : `Manual · ${row.sourceType || 'Direct'}`
            return <article key={row.id} className="candidate-application-card application-candidate-card" tabIndex={0} role="button" onClick={() => void openCandidate(row.candidateId, row.id)} onKeyDown={event => { if (event.key === 'Enter') void openCandidate(row.candidateId, row.id) }}>
              <Avatar size={38}>{initials(row.candidateName)}</Avatar>
              <div className="candidate-application-copy"><div className="candidate-card-title"><h3>{row.candidateName}</h3><Tag>{row.applicationCode}</Tag>{!row.candidateEmail && !row.candidatePhone && <Tag color="orange">Profile incomplete</Tag>}<RecruitmentEligibilityBadge row={row} showScore />{row.isInGlobalTalentPool && <Tag color="cyan">Global Talent Pool</Tag>}</div><p>{row.positionTitle} <span>({row.positionCode})</span></p>{row.atsJobStatus && row.atsJobStatus !== 'Completed' && <div style={{ whiteSpace: 'normal', marginBottom: 6 }}><Tag color={row.atsJobStatus === 'Failed' ? 'error' : 'processing'}>ATS {row.atsJobStatus === 'Retry' ? 'retry scheduled' : row.atsJobStatus.toLowerCase()}</Tag>{row.atsJobError && <small>{row.atsJobError}</small>}</div>}<div className="candidate-card-contact"><span><FileSearchOutlined /> {experienceLabel(row.candidateExperienceMonths ?? 0)}</span><span><MailOutlined /> {row.candidateEmail || 'No email'}</span><span><PhoneOutlined /> {row.candidatePhone || 'No phone'}</span></div><details className="candidate-card-details" onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}><summary>More details</summary><RecruitmentEligibilityReasons row={row} /><Tag color={isPublic ? 'blue' : 'default'}>{source}</Tag><small>Applied {formatApiDateTime(row.appliedAt)} · {row.recruiterName || 'Recruiter not assigned'}</small></details></div>
              <RecruitmentCandidateTerms candidate={row} />
              <div className="candidate-card-actions" onClick={event => event.stopPropagation()}>
                {interviewReviewButton(row)}
                <RecruitmentApplicationDecisionAction application={row} enabled={canManageCandidates} onSaved={async () => { await load(); await refreshDetail() }} /><RecruitmentEligibilityReviewButton applicationId={row.id} disabled={!row.resumeId} onChanged={async () => { await load(); await refreshDetail() }} />
                {rejectedApplication(row) && !row.isInGlobalTalentPool && <Checkbox checked={selectedRejectedApplicationIds.includes(row.id)} onChange={event => setSelectedRejectedApplicationIds(current => event.target.checked ? [...new Set([...current, row.id])] : current.filter(id => id !== row.id))}>Select</Checkbox>}
                <Tooltip title={`Recorded stage: ${row.currentStage || row.currentStatus}`}><Tag color={rejectedApplication(row) ? "red" : isRecruitmentPipelineCandidate(row) ? "green" : recruitmentEligibility(row).color}>{rejectedApplication(row) || isRecruitmentPipelineCandidate(row) ? row.currentStage || row.currentStatus : recruitmentEligibility(row).isEligible ? "ATS cutoff not met" : recruitmentEligibility(row).label}</Tag></Tooltip>
                {(canOverrideAts(row) || (session?.user.clientId == null && row.canMoveToGlobalTalentPool)) && <Select
                  className="candidate-next-action"
                  size="small"
                  placeholder="Next action"
                  value={undefined}
                  options={[
                    ...(canOverrideAts(row) && !rejectedApplication(row) && !row.currentStage.startsWith('Offer')
                      ? [{ value: 'override', label: 'Override ATS' }]
                      : []),
                    ...(session?.user.clientId == null && row.canMoveToGlobalTalentPool ? [{ value: 'pool', label: row.isInGlobalTalentPool ? 'In Global Talent Pool' : 'Move to Global Talent Pool', disabled: row.isInGlobalTalentPool }] : []),
                  ]}
                  onChange={(action: 'override' | 'pool') => void selectApplicationAction(row, action)}
                />}
                <Space wrap><Button size="small" icon={<EditOutlined />} onClick={() => void editCandidate(row.candidateId)}>Edit</Button><Button size="small" icon={<FileSearchOutlined />} onClick={() => void viewApplicationResume(row.id)}>Resume</Button>{canManageCandidates && (!row.resumeId || row.resumeAvailable === false) && <Button size="small" icon={<UploadOutlined />} onClick={() => openResumeReplacement(row)}>Replace application CV</Button>}{canMoveApplication(row) && (!row.autoRunAts || row.atsScore == null) && <Tooltip title={row.resumeId && row.resumeAvailable !== false ? row.autoRunAts ? 'Auto ATS is pending; run it now as a fallback' : 'Calculate or refresh ATS evidence' : 'Re-upload the resume before ATS scoring'}><Button size="small" disabled={!row.resumeId || row.resumeAvailable === false} icon={<RobotOutlined />} onClick={() => void scoreApplication(row.id).then(load)}>{row.autoRunAts ? 'Run ATS now' : 'Run ATS'}</Button></Tooltip>}<Button size="small" type="primary" icon={<BranchesOutlined />} disabled={!isRecruitmentPipelineCandidate(row)} title={!isRecruitmentPipelineCandidate(row) ? "Review eligibility and meet the ATS cutoff first" : undefined} onClick={() => navigate(`/recruitment/hiring-pipeline?clientId=${row.clientId}&positionId=${row.positionId}&flow=candidates`)}>Pipeline</Button>{canDeleteRecruitmentData && <Popconfirm title="Delete application permanently?" description="This removes its ATS and pipeline data. If it is the candidate's only application, the candidate profile and stored resume file are also permanently deleted." okText="Delete" okButtonProps={{ danger: true }} onConfirm={async () => { const response = await deleteApplication(row.id); if (response.ok) await load() }}><Button size="small" danger icon={<DeleteOutlined />} aria-label={`Delete ${row.applicationCode}`} /></Popconfirm>}</Space>
              </div>
            </article>
          })}{applicationPage.loading ? <Spin /> : !applicationPage.error && !visibleApplications.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={initialClientId ? "No applications match these filters." : "Select a client to view applications."} />}</div>
            <PageFooterPortal><div className="workspace-table-footer"><Pagination current={applicationPage.data?.page ?? applicationPageNumber}
              pageSize={applicationPage.data?.pageSize ?? applicationPageSize} total={applicationPage.data?.total ?? 0} showSizeChanger
              pageSizeOptions={['25', '50', '100']} showTotal={(total, range) => `${range[0]}-${range[1]} of ${total}`} onChange={setApplicationPage} /></div></PageFooterPortal>
          </>}
        </div>
        <RecruitmentFilterPanel count={[applicationPositionId, applicationSource, applicationStage, applicationScoreBand, applicationEligibility].filter(Boolean).length} onReset={() => { setApplicationPositionId(0); setApplicationSource(''); setApplicationStage(''); setApplicationScoreBand(''); setApplicationEligibility(''); setApplicationSearch(''); setApplicationQuickFilter('all') }}><label><span>Job role</span>{jobRoleFilter}</label><label><span>Application source</span><Select allowClear value={applicationSource || undefined} onChange={value => setApplicationSource(value || '')} placeholder="All sources" options={[{ value: 'published', label: 'Published job link' }, { value: 'manual', label: 'Manual upload' }]} /></label><label><span>Pipeline stage</span><Select allowClear showSearch optionFilterProp="label" value={applicationStage || undefined} onChange={value => setApplicationStage(value || '')} placeholder="All stages" options={applicationStages.map(value => ({ value, label: value }))} /></label><label><span>Eligibility</span><Select aria-label="Application eligibility" allowClear value={applicationEligibility || undefined} onChange={value => setApplicationEligibility(value || '')} placeholder="All eligibility states" options={[{ value: 'eligible', label: 'Eligible' }, { value: 'ineligible', label: 'Not eligible' }, { value: 'review', label: 'Needs review' }, { value: 'pending', label: 'Not assessed' }]} /></label><label><span>ATS score</span><Select allowClear value={applicationScoreBand || undefined} onChange={value => setApplicationScoreBand(value || '')} placeholder="All ATS states" options={[{ value: 'needs-score', label: 'Needs scoring' }, { value: 'below-60', label: 'Below 60' }, { value: '60-79', label: '60–79' }, { value: '80-plus', label: '80 and above' }]} /></label></RecruitmentFilterPanel>
      </div>
    </section>
    <Drawer className="candidate-profile-drawer candidate-application-detail" open={!!detail} onClose={closeAgenticCandidate} width="min(1040px, 96vw)" title={candidateFromDetail ? `${candidateFromDetail.candidateName} · Candidate profile` : 'Candidate profile'}>{candidateFromDetail && <div className="candidate-360">{agenticReviewControls}
      <div className="candidate-detail-hero"><Avatar size={58}>{initials(candidateFromDetail.candidateName)}</Avatar><div><h2>{candidateFromDetail.candidateName}</h2><p>{candidateFromDetail.currentTitle || detail.applications[0]?.positionTitle || 'Candidate'}</p></div><Space wrap><Tag>{candidateFromDetail.candidateCode}</Tag><Tag color={candidateFromDetail.consentStatus === 'Granted' ? 'green' : 'orange'}>{candidateFromDetail.consentStatus} consent</Tag></Space></div>
      <Card size="small" title="Compensation & availability"><RecruitmentCandidateTerms candidate={candidateFromDetail} /></Card>
      <Card size="small" title="Personal details"><div className="candidate-facts">{[['Email', candidateFromDetail.email || '-'], ['Phone', candidateFromDetail.phone || '-'], ['Location', candidateFromDetail.currentLocation || '-'], ['Experience', experienceLabel(candidateFromDetail.totalExperienceMonths)], ['Qualification', candidateFromDetail.highestQualification || '-'], ['Current company', candidateFromDetail.currentCompany || '-']].map(([label, value]) => <article key={label}><span>{label}</span><b>{value}</b></article>)}</div></Card>
      <Card size="small" title="Hiring pipeline"><div className="candidate-hiring-timeline">{detail.applications.map(row => <article key={row.id}>
        <i aria-hidden="true" />
        <div className="candidate-hiring-copy">
          <strong>{row.positionTitle}</strong>
          <span className="candidate-hiring-meta">{row.applicationCode} · {row.currentStage}</span>
          <small>Applied {formatApiDateTime(row.appliedAt)}</small>
          <RecruitmentEligibilityBadge row={row} showScore showReason />
        </div>
        <div className="candidate-hiring-actions">
          {interviewReviewButton(row)}
          <CandidateTrackingPreview applicationId={row.id} />
          <RecruitmentNegotiationAction applicationId={row.id} onSaved={refreshInterviewData} />
          {row.atsScore == null && canMoveApplication(row) && <Button size="small" icon={<RobotOutlined />} disabled={!row.resumeId || row.resumeAvailable === false} onClick={() => void scoreApplication(row.id).then(async () => { await load(); await refreshDetail() })}>Run ATS now</Button>}
          <Button size="small" type="primary" onClick={() => navigate(`/recruitment/hiring-pipeline?clientId=${row.clientId}&positionId=${row.positionId}&flow=candidates`)}>Open pipeline</Button>
        </div>
      </article>)}</div></Card>
      <RecruitmentAtsScoreDetails onReviewed={async () => { await load(); await refreshDetail() }} scores={detail.scores} applications={detail.applications} />
      <Card size="small" title="Interview feedback & decisions"><DataTable rows={detail.interviews} emptyText="No interviews recorded." actions={row => <Space wrap>{interviewReviewButton(row)}<Button size="small" icon={<FileSearchOutlined />} onClick={() => void viewApplicationResume(row.applicationId)}>Resume</Button>{canScheduleInterviews && !['Completed', 'Cancelled', 'No Show'].includes(row.status) && <Button size="small" onClick={() => setInterviewDraft({ applicationId: row.applicationId, interview: row })}>Update</Button>}<Button size="small" type="primary" onClick={() => setFeedbackInterview(row)}>{row.status === 'Completed' || (row.submittedPanelUserIds || []).length > 0 ? 'View feedback' : 'Panel feedback'}</Button></Space>} columns={[{ key: 'roundCode', label: 'Round' }, { key: 'scheduledStart', label: 'Schedule', render: row => new Date(row.scheduledStart).toLocaleString('en-IN') }, { key: 'status', label: 'Status', render: row => <Tag color={row.status === 'Completed' ? 'green' : 'blue'}>{row.status}</Tag> }, { key: 'result', label: 'Decision' }, { key: 'overallScore', label: 'Score', render: row => `${Number(row.overallScore || 0).toFixed(1)} / 100` }]} /></Card>
      <Card size="small" title="Offers"><DataTable rows={detail.offers} emptyText="No offer recorded." actions={row => <NativeOfferPreview row={row} />} columns={[{ key: 'offerNumber', label: 'Offer' }, { key: 'positionTitle', label: 'Position' }, { key: 'offeredCtc', label: 'CTC', render: row => `${row.currency} ${Number(row.offeredCtc).toLocaleString('en-IN')}` }, { key: 'proposedJoiningDate', label: 'Joining', render: row => new Date(row.proposedJoiningDate).toLocaleDateString('en-IN') }, { key: 'status', label: 'Status', render: row => <Tag color={row.status === 'Accepted' ? 'green' : row.status === 'Rejected' ? 'red' : 'blue'}>{row.status}</Tag> }]} /></Card>
      <EntityAttachmentPanel entityType="CANDIDATE" entityId={candidateFromDetail.id} clientId={initialClientId || candidateFromDetail.clientId} moduleCode="RECRUITMENT" formCodes={['CANDIDATE_APPLICATION', 'EMPLOYEE_REFERRAL', 'PRE_ONBOARDING']} title="Candidate documents" uploadOverride={(configuration: AttachmentFieldConfiguration, draft: EntityAttachmentDraft, onProgress) => !draft.file ? Promise.resolve({ ok: false, error: 'Select a file.' }) : configuration.attributeCode === 'RESUME' ? uploadCandidateResume(candidateFromDetail.id, configuration.id, draft.file, { ...draft, applicationId: resumeApplicationId }, onProgress) : uploadEntityAttachment(configuration.id, 'CANDIDATE', candidateFromDetail.id, draft.file, draft, onProgress)} onChanged={() => void refreshDetail()} />
      <Card size="small" title="Activity timeline"><div className="candidate-activity">{detail.activity.map(item => <article key={`${item.moduleCode}-${item.id}`}><i /><div><b>{item.eventTitle}</b><p>{item.eventSummary}</p><small>{new Date(item.occurredAt).toLocaleString('en-IN')} · {item.actorName || 'System'}</small></div></article>)}{!detail.activity.length && <p>No activity recorded.</p>}</div></Card>
    </div>}</Drawer>
    <Modal open={!!scoreOverrideDraft} title="Override ATS score" onCancel={() => setScoreOverrideDraft(null)} onOk={() => void saveScoreOverride()} okButtonProps={{ disabled: !scoreOverrideDraft?.reason.trim() }}>{scoreOverrideDraft && <Form layout="vertical"><Alert type="info" showIcon message="Score override changes only the ATS score. Use Review eligibility to verify mandatory requirements or approve individual eligibility exceptions." /><Form.Item label="Calculated score"><InputNumber value={scoreOverrideDraft.row.totalScore} disabled /></Form.Item><Form.Item label="Override score" required><InputNumber min={0} max={100} precision={2} value={scoreOverrideDraft.score} onChange={score => setScoreOverrideDraft({ ...scoreOverrideDraft, score: Number(score || 0) })} /></Form.Item><Form.Item label="Reason" required><Input.TextArea value={scoreOverrideDraft.reason} onChange={event => setScoreOverrideDraft({ ...scoreOverrideDraft, reason: event.target.value })} placeholder="Document the business reason for this manual override." /></Form.Item></Form>}</Modal>
    <Modal open={!!talentPoolDraft} title="Move to Global Talent Pool?" onCancel={() => setTalentPoolDraft(null)} onOk={() => void moveToGlobalTalentPool()} okText="Move candidate">
      {talentPoolDraft && <p><b>{talentPoolDraft.candidateName}</b> will be available in the Global Talent Pool. This application and its pipeline history will remain linked to the current job.</p>}
    </Modal>
    <CandidateEditorDrawer draft={candidateDraft} clients={clients} onChange={setCandidateDraft} onClose={() => setCandidateDraft(null)} onSubmit={() => void saveCandidateDraft()} />
    {candidateFormOpen && <RecruitmentInternalCandidateForm open clientId={initialClientId} initialPostingId={requestedPostingId} onClose={closeCandidateForm} onCompleted={load} />}
    <RecruitmentResumeIntake open={resumeIntakeMode !== null} initialMode={resumeIntakeMode || 'single'} initialClientId={resumeIntakeTarget?.clientId ?? initialClientId} initialPositionId={resumeIntakeTarget?.positionId ?? (agenticResumePositionId || requestedPositionId)} initialJobPostingId={resumeIntakeTarget?.jobPostingId ?? agenticResumePostingId ?? (requestedPostingId || null)} talentPoolOnly={resumeIntakeTalentPoolOnly} onClose={closeResumeIntake} onCompleted={onAgenticResumeCompleted} onEditCandidate={editCandidate} title={resumeIntakeTarget ? `Re-upload resume · ${resumeIntakeTarget.candidateName}` : resumeIntakeTalentPoolOnly ? 'Global Talent Pool intake' : resumeIntakeMode === 'bulk' ? 'Bulk candidate upload' : 'Add candidate application'} description={resumeIntakeTarget ? 'Preview the replacement, correct parsed details if required, then upload. The deleted resume reference will be replaced.' : resumeIntakeTalentPoolOnly ? 'Preview and edit parsed details first; final upload stores the resume in the Global Talent Pool.' : 'Preview and edit parsed candidate details first. Final upload creates the candidate/application and stores the resume.'} />
    {interviewDraft && <RecruitmentInterviewEditor mode="schedule" open applications={applications} positions={positions} panelUsers={panelUsers} standalone={Boolean(interviewDraft.standalone)} onCreateStandaloneApplication={createStandaloneInterviewApplication} interview={interviewDraft.interview} initialDecision={interviewDraft.initialDecision} initialApplicationId={interviewDraft.applicationId} initialStartNow={Boolean(interviewDraft.startNow)} onClose={() => { setInterviewDraft(null); interviewAgent.cancel(); decisionAgent.cancel() }} onSaved={onAgenticInterviewSaved} />}
    {feedbackInterview && <RecruitmentInterviewEditor mode="feedback" open applications={applications} panelUsers={panelUsers} interview={feedbackInterview} readOnly={feedbackInterview.status === 'Completed'} onClose={() => { setFeedbackInterview(null); feedbackAgent.cancel() }} onSaved={onAgenticInterviewSaved} />}
  </div>

  return <div className="talent-workspace">
    {reviewDrawer}
    {resumeDrawer}
    {bulkInterviewSelection}
    {bulkReturnReview}
    {agenticNegotiationApplicationId > 0 && <RecruitmentNegotiationAction key={'agentic-negotiation:' + agenticNegotiationApplicationId} applicationId={agenticNegotiationApplicationId} openRequest={1} hideTrigger onClose={() => { setAgenticNegotiationApplicationId(0); negotiationAgent.cancel() }} onSaved={async outcome => {
      await refreshInterviewData()
      const row = scopedApplications.find(item => item.id === agenticNegotiationApplicationId)
      setAgenticNegotiationApplicationId(0)
      negotiationAgent.complete(outcome === 'rejected' ? 'Candidate rejected through the existing negotiation workflow.' : outcome === 'confirmed' ? 'Candidate terms confirmed through the existing negotiation workflow.' : 'Candidate terms saved; agreement is not yet confirmed.', row ? agenticApplicationContext(row) : undefined, { suggestNext: outcome === 'confirmed' })
    }} />}
    <Modal open={!!agenticFinalOffer} title={agenticFinalOffer ? `${agenticFinalOffer.candidateName} · Final offer` : 'Final offer'} onCancel={() => { setAgenticFinalOffer(null); finalOfferAgent.cancel() }} footer={<Button onClick={async () => {
      if (!agenticFinalOffer) return
      const fresh = (await getOffers(initialClientId)).find(row => row.id === agenticFinalOffer.id)
      if (!fresh) return void notify('This offer could not be refreshed. Review it before continuing.', 'error')
      setAgenticFinalOffer(null)
      finalOfferAgent.complete(`Final offer reviewed. Approval: ${fresh.finalApprovalStatus || 'Not requested'}${fresh.finalOfferLetterAttachmentPublicId ? '; signed letter available.' : '; signed letter pending.'}`, { offerId: fresh.id, applicationId: fresh.applicationId }, { suggestNext: !!fresh.finalOfferLetterAttachmentPublicId && fresh.finalApprovalStatus === 'Approved' })
    }}>Return to agent</Button>}>
      {agenticFinalOffer && <Space direction="vertical" style={{ width: '100%' }}>
        <Alert showIcon type="info" message={`Final approval: ${agenticFinalOffer.finalApprovalStatus || 'Not requested'}`} description="Use the existing final-offer approval controls below. A pending approval remains pending when you return to the agent." />
        <FinalOfferActions offer={agenticFinalOffer} reload={async () => {
          await load()
          const fresh = (await getOffers(initialClientId)).find(row => row.id === agenticFinalOffer.id)
          if (fresh) setAgenticFinalOffer(fresh)
        }} />
        {!agenticFinalOffer.canRequestFinalOffer && !agenticFinalOffer.finalApprovalWorkflowInstanceId && <Alert showIcon type="warning" message="Final offer request is not available at the current stage." description="Review the job MoM, signatures and approval configuration through Hiring journey & MoM." />}
      </Space>}
    </Modal>
    {(mode === 'offers' && !negotiationMode || mode === 'candidates' && new URLSearchParams(location.search).get('pool') === 'client') && <RecruitmentDocumentRosterLauncher clientId={initialClientId} onChanged={load} openRequest={rosterOpenRequest} />}
    {mode === 'candidates' && (clientProfiles ? <>
      <RecruitmentRecordList loading={recordsLoading} emptyText={initialClientId ? "No candidate profiles for this client." : "Select a client to view its candidate profiles."} hiddenCardColumns={["candidateCode"]} rows={candidates.filter(row => initialClientId > 0 && row.clientId === initialClientId)} title={row => row.candidateName} subtitle={row => row.candidateCode} filters={[{ key: 'status', label: 'Status', value: row => row.profileStatus }, { key: 'source', label: 'Source', value: row => row.sourceType || '' }]} exportFileName="client-candidate-profiles" actions={row => <Button size="small" onClick={() => void openCandidate(row.id)}>View profile</Button>} columns={[
        { key: 'candidateCode', label: 'Candidate code' }, { key: 'candidateName', label: 'Candidate' }, { key: 'email', label: 'Email' }, { key: 'phone', label: 'Phone' }, { key: 'profileStatus', label: 'Status' },
      ]} />

    </> : <RecruitmentGlobalTalentPool clientId={initialClientId} initialPositionId={requestedPositionId} onViewCandidate={async id => { await openCandidate(id) }} onChanged={load} activeTab={new URLSearchParams(location.search).get('pool') === 'matches' ? 'matches' : new URLSearchParams(location.search).get('pool') === 'selected' ? 'selected' : 'resumes'} />)}

    {mode === 'interviewQueue' && <section className="interview-operations-workspace">
      <PageHeaderPortal slot="recruitment-page-controls"><Space wrap><NewInterviewMenu onSelect={(startNow) => setInterviewDraft({ applicationId: 0, standalone: true, startNow })} /><Button type="primary" icon={<CalendarOutlined />} disabled={!selectedBatchApplications.length} onClick={() => setBatchInterviewOpen(true)}>Schedule selected ({selectedBatchApplications.length})</Button></Space></PageHeaderPortal>
      <RecruitmentRecordList rows={interviewReadyApplications} loading={recordsLoading} title={row => row.candidateName} subtitle={row => row.positionTitle} exportFileName="interview-queue"
        hiddenCardColumns={['interviewRounds']}
        cardExtra={row => <RecruitmentInterviewRounds applicationId={row.id} onChanged={() => void refreshInterviewData()} onSchedule={canScheduleInterviews ? () => setInterviewDraft({ applicationId: row.id }) : undefined} />}
        emptyText="No ATS-qualified candidates match these filters." selectionGroup={row => row.positionId}
        filters={[{ key: 'job', label: 'Job role', value: row => row.positionTitle }, { key: 'stage', label: 'Candidate stage', value: row => row.currentStage }, { key: 'recruiter', label: 'Recruiter', value: row => row.recruiterName || '' }]}
        quickFilters={[{ key: 'selected', label: 'Selected to schedule', tone: 'purple', matches: row => batchInterviewApplicationIds.includes(row.id) }, { key: 'interview', label: 'Interview stage', tone: 'blue', matches: row => /interview/i.test(row.currentStage) }]}
        selection={row => <Checkbox aria-label={`Select ${row.candidateName}`} checked={batchInterviewApplicationIds.includes(row.id)} disabled={Boolean(selectedBatchPositionId && row.positionId !== selectedBatchPositionId)} onChange={event => setBatchInterviewApplicationIds(current => event.target.checked ? [...new Set([...current, row.id])] : current.filter(id => id !== row.id))}>Select</Checkbox>}
        rowSelection={{ preserveSelectedRowKeys: true, selectedRowKeys: batchInterviewApplicationIds, onChange: keys => { const ids = keys.map(Number); if (new Set(interviewReadyApplications.filter(row => ids.includes(row.id)).map(row => row.positionId)).size > 1) { notify('Choose one job or select one candidate before selecting all.', 'warning'); return }; setBatchInterviewApplicationIds(ids) }, getCheckboxProps: row => ({ disabled: Boolean(selectedBatchPositionId && row.positionId !== selectedBatchPositionId) }) }}
        columns={[
          { key: 'candidateName', label: 'Candidate' }, { key: 'positionTitle', label: 'Job' }, { key: 'applicationCode', label: 'Application' }, { key: 'positionCode', label: 'Job reference' },
          { key: 'atsScore', label: 'ATS', render: row => <RecruitmentEligibilityBadge row={row} showScore showReason /> },
          { key: 'currentStage', label: 'Candidate stage', render: row => <Tag color={/interview/i.test(row.currentStage) ? 'blue' : 'purple'}>{row.currentStage}</Tag> },
          { key: 'interviewRounds', label: 'Interview rounds', render: row => <RecruitmentInterviewRounds applicationId={row.id} onChanged={() => void refreshInterviewData()} onSchedule={canScheduleInterviews ? () => setInterviewDraft({ applicationId: row.id }) : undefined} /> },
        ]}
      />
    </section>}
    {mode === 'interviews' && <section className="interview-operations-workspace">
      {internalInterviewsEnabled && <InternalInterviewDashboard />}
      {canScheduleInterviews && <PageHeaderPortal slot="recruitment-page-controls"><NewInterviewMenu onSelect={(startNow) => setInterviewDraft({ applicationId: 0, standalone: true, startNow })} /></PageHeaderPortal>}
      <RecruitmentRecordList rows={interviews} loading={recordsLoading} title={row => row.candidateName} subtitle={row => row.positionTitle}
        filters={[{ key: 'job', label: 'Job role', value: row => row.positionTitle }, { key: 'status', label: 'Status', value: row => row.status }, { key: 'result', label: 'Result', value: row => row.result }, { key: 'mode', label: 'Interview mode', value: row => row.mode }]}
        quickFilters={[{ key: 'scheduled', label: 'Scheduled', tone: 'blue', matches: row => ['Scheduled', 'Rescheduled'].includes(row.status) }, { key: 'completed', label: 'Completed', tone: 'green', matches: row => row.status === 'Completed' }, { key: 'feedback', label: 'Feedback pending', tone: 'orange', matches: row => !['Cancelled', 'No Show'].includes(row.status) && (row.panelFeedbackStatus || []).some(member => !member.submitted) }, { key: 'attention', label: 'Cancelled / no show', tone: 'red', matches: row => ['Cancelled', 'No Show'].includes(row.status) }]} emptyText="No interviews match this status." exportFileName="recruitment-interviews" actions={row => <Space wrap>
        {interviewReviewButton(row)}
        {internalInterviewsEnabled && <Button size="small" onClick={() => navigate(`/recruitment/interview-session/${row.id}`)}>Internal session</Button>}
        <Button size="small" icon={<FileSearchOutlined />} onClick={() => void viewApplicationResume(row.applicationId)}>Resume</Button>
        {canScheduleInterviews && !['Completed', 'Cancelled', 'No Show'].includes(row.status) && <Button size="small" onClick={() => setInterviewDraft({ applicationId: row.applicationId, interview: row })}>Update</Button>}
        {canScheduleInterviews && ['Scheduled', 'Rescheduled'].includes(row.status) && <Tooltip title={row.locationOrLink ? 'Email the candidate and selected panel' : 'Add a meeting link or location first'}><Button size="small" icon={<MailOutlined />} disabled={!row.locationOrLink} onClick={() => void sendInterviewInvite(row.id)}>Send invite</Button></Tooltip>}
        {canScheduleInterviews && ['Scheduled', 'Rescheduled'].includes(row.status) && <Button size="small" onClick={() => setInterviewDraft({ applicationId: row.applicationId, interview: { ...row, status: 'No Show', result: 'No Show' } })}>No show</Button>}
        {canScheduleInterviews && ['Scheduled', 'Rescheduled'].includes(row.status) && <Button size="small" danger onClick={() => setInterviewDraft({ applicationId: row.applicationId, interview: { ...row, status: 'Cancelled', result: 'Pending' } })}>Cancel</Button>}
        <Button size="small" type="primary" onClick={() => setFeedbackInterview(row)}>{row.status === 'Completed' || (row.submittedPanelUserIds || []).length > 0 ? 'View feedback' : 'Panel feedback'}</Button>
        {row.status === 'Completed' && row.result === 'Selected' && row.applicationId > 0 && <RecruitmentPanelMomAction applicationId={row.applicationId} />}
        {row.canRecordDecision && <Button size="small" type="primary" onClick={() => setInterviewDraft({ applicationId: row.applicationId, interview: row, initialDecision: 'Selected' })}>Select</Button>}
        {row.canRecordDecision && <Button size="small" danger onClick={() => setInterviewDraft({ applicationId: row.applicationId, interview: row, initialDecision: 'Rejected' })}>Reject</Button>}
        {canDeleteRecruitmentData && <Popconfirm title="Delete this interview?" description="Panel feedback and safe interview documents will also be removed. This cannot be undone." okText="Delete" okButtonProps={{ danger: true }} onConfirm={async () => { const response = await deleteInterview(row.id); if (response.ok) await load() }}><Button size="small" danger icon={<DeleteOutlined />} aria-label={`Delete interview ${row.roundCode}`} /></Popconfirm>}
      </Space>} columns={[
        { key: 'candidateName', label: 'Candidate', width: 210, wrap: true },
        { key: 'positionTitle', label: 'Position', width: 220, wrap: true },
        { key: 'roundCode', label: 'Round', width: 220, wrap: true },
        { key: 'panelFeedbackStatus', label: 'Panel feedback', width: 240, wrap: true, render: row => <Space direction="vertical">{(row.panelFeedbackStatus || []).map(member => <span key={member.userId}>{member.displayName} <Tag color={member.submitted ? 'green' : 'orange'}>{member.submitted ? 'Submitted' : 'Pending'}</Tag></span>)}</Space> },
        { key: 'scheduledStart', label: 'Schedule', render: row => <><b>{new Date(row.scheduledStart).toLocaleDateString('en-IN')}</b><small>{new Date(row.scheduledStart).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })} - {new Date(row.scheduledEnd).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</small></> },
        { key: 'mode', label: 'Mode' },
        { key: 'locationOrLink', label: 'Link / location', width: 210, wrap: true, render: row => /^https?:\/\//i.test(row.locationOrLink || '') ? <Button size="small" type="link" href={row.locationOrLink} target="_blank" rel="noreferrer">Open link</Button> : row.locationOrLink || '-' },
        { key: 'status', label: 'Status', render: row => <Tag color={['Scheduled', 'Rescheduled'].includes(row.status) ? 'blue' : row.status === 'Completed' ? 'green' : 'red'}>{row.status}</Tag> },
        { key: 'result', label: 'Result' },
        { key: 'decisionApproverName', label: 'Decision approver', width: 180, wrap: true, render: row => row.decisionApproverName || 'HR / scheduling team' },
      ]} />
    </section>}
    {mode === 'offers' && <>
      <PageHeaderPortal slot="recruitment-page-controls">
        <div className={negotiationMode ? 'talent-toolbar right' : 'offer-workspace-header-actions'}>
          {!negotiationMode && <RecruitmentImportedJourneys clientId={initialClientId} onCompleted={load} />}
          {session?.user.clientId == null && session?.user.roles.includes('super_admin') && <FinalOfferSettings clients={clients} initialClientId={initialClientId} reload={load} />}
          {canManageOffers && !negotiationMode && <Button className="offer-header-action" type="primary" icon={<FileAddOutlined />} onClick={() => { setCandidateAttachments([]); setOfferDraft({ applicationId: 0, offeredCtc: 0, currency: 'INR', proposedJoiningDate: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10), status: 'Draft' }) }}>Create offer</Button>}
        </div>
      </PageHeaderPortal>
      {negotiationMode ? <Tabs className="negotiation-list-tabs" items={[
        { key: 'candidates', label: 'Candidate terms', children: <RecruitmentRecordList rows={applications} title={row => row.candidateName} subtitle={row => row.positionTitle} exportFileName="candidate-negotiation" filters={[{ key: 'job', label: 'Job', value: row => row.positionTitle }]} actions={row => <RecruitmentNegotiationAction applicationId={row.id} onSaved={refreshInterviewData} />} columns={[{ key: 'candidateName', label: 'Candidate' }, { key: 'positionTitle', label: 'Job' }, { key: 'currentStage', label: 'Stage' }]} /> },
        { key: 'offers', label: 'Offers & approvals', children: offerList() },
      ]} /> : <RecruitmentOfferJoiningWorkspace key={`joining:${initialClientId}`} clientId={initialClientId} offers={offerList} offerCount={offers.length} rosterOfferCount={offerRosterRows.length}
        sentOfferCount={sentOfferCount}
        onChanged={async () => { await load(); window.dispatchEvent(new Event('recruitment:roster-changed')) }} onOpenMailbox={canIssueOffers ? row => setOfferConversation({ clientId: row.clientId, sourceId: row.sourceType === 'Roster' ? row.rosterRowId || row.sourceId : row.offerId, sourceType: row.sourceType, candidateName: row.candidateName }) : undefined} canAccept={!!session && (session.user.clientId == null && session.user.roles.includes('super_admin') || session.user.permissions.some(permission => ['recruitment.manage', 'settings.manage', 'recruitment.offer.issue'].includes(permission)))} />}
    </>}

    <CandidateEditorDrawer draft={candidateDraft} clients={clients} onChange={setCandidateDraft} onClose={() => setCandidateDraft(null)} onSubmit={() => void saveCandidateDraft()} />

    {applicationEditor}
    <Modal open={!!scoreOverrideDraft} title="Override ATS score" onCancel={() => setScoreOverrideDraft(null)} onOk={() => void saveScoreOverride()} okButtonProps={{ disabled: !scoreOverrideDraft?.reason.trim() }}>{scoreOverrideDraft && <Form layout="vertical"><Alert type="info" showIcon message="Score override changes only the ATS score. Use Review eligibility to verify mandatory requirements or approve individual eligibility exceptions." /><Form.Item label="Calculated score"><InputNumber value={scoreOverrideDraft.row.totalScore} disabled /></Form.Item><Form.Item label="Override score" required><InputNumber min={0} max={100} precision={2} value={scoreOverrideDraft.score} onChange={score => setScoreOverrideDraft({ ...scoreOverrideDraft, score: Number(score || 0) })} /></Form.Item><Form.Item label="Reason" required><Input.TextArea value={scoreOverrideDraft.reason} onChange={event => setScoreOverrideDraft({ ...scoreOverrideDraft, reason: event.target.value })} placeholder="Document the business reason for this manual override." /></Form.Item></Form>}</Modal>

    <RecruitmentEditorDrawer open={!!profileDraft} eyebrow="Candidate profile" title="Experience, education & certifications" description="Keep the detailed profile sections together in one candidate record." onClose={() => setProfileDraft(null)} onSubmit={() => void saveProfileSections()} submitText="Save profile" width="min(1000px, 96vw)">{profileDraft && <CandidateProfileFields profileDraft={profileDraft} setProfileDraft={setProfileDraft} candidateId={detail?.candidate.id || 0} />}</RecruitmentEditorDrawer>

    <Modal open={!!checklistDraft} title="Complete pre-onboarding item" onCancel={() => setChecklistDraft(null)} onOk={() => void completeChecklist()} okButtonProps={{ disabled: !!checklistDraft?.item.attachmentAttributeId && !checklistDraft.attachmentPublicId }}>{checklistDraft && <Form layout="vertical">
      <Form.Item label="Checklist item"><Input value={checklistDraft.item.checklistName} disabled /></Form.Item>
      {checklistDraft.item.attachmentAttributeId ? <Form.Item label="Candidate document" required help={checklistDraft.item.requiresVerification ? 'Only a verified document of the configured type can complete this item.' : 'The document remains managed by the global attachment system.'}><Select value={checklistDraft.attachmentPublicId || undefined} onChange={attachmentPublicId => setChecklistDraft({ ...checklistDraft, attachmentPublicId })} placeholder="Select uploaded document" options={checklistDocumentOptions} /></Form.Item> : <p>No document is required for this checklist item.</p>}
      {!!checklistDraft.item.attachmentAttributeId && !checklistDocumentOptions.length && <p>Upload the configured document in Candidate documents first.</p>}
    </Form>}</Modal>

    <RecruitmentEditorDrawer open={!!conversionDraft} eyebrow="Candidate conversion" title="Create employee" description="Review joining and organization details before creating the employee master record." onClose={() => { if (!conversionBusy) { setConversionDraft(null); onboardingAgent.cancel() } }} submitLoading={conversionBusy} submitDisabled={!!conversionPreview && (!!conversionPreview.identity.blockingReasons.length || (!!conversionPreview.identity.matchedEmployeeId && conversionDraft?.data.existingEmployeeId !== conversionPreview.identity.matchedEmployeeId))} onSubmit={() => void saveConversion()} submitText={conversionBusy ? "Checking..." : conversionPreview ? "Confirm joining" : "Review transfer"} width="min(820px, 96vw)">{conversionDraft && <Form layout="vertical" className="talent-form-grid">
      {conversionPreview && <div style={{ gridColumn: '1 / -1' }}><Alert showIcon type={conversionPreview.identity.blockingReasons.length ? 'error' : conversionPreview.identity.matchedEmployeeId ? 'warning' : 'success'} message={conversionPreview.identity.blockingReasons.join(' ') || (conversionPreview.identity.matchedEmployeeId ? 'Existing employee match: ' + conversionPreview.identity.matchedEmployeeCode + ' / ' + conversionPreview.identity.matchedEmployeeName : 'No existing employee match')} description="Existing filled values are preserved. Only blank mapped fields are filled. Required fields unavailable in the candidate form remain in Missing information." />
        {conversionPreview.identity.matchedEmployeeId && !conversionPreview.identity.blockingReasons.length && conversionDraft.data.existingEmployeeId !== conversionPreview.identity.matchedEmployeeId && <Button onClick={() => patchConversion({ existingEmployeeId: conversionPreview.identity.matchedEmployeeId, employeeCode: conversionPreview.identity.matchedEmployeeCode || '' })}>Link existing employee</Button>}
        {conversionDraft.data.existingEmployeeId && <Button onClick={() => patchConversion({ existingEmployeeId: null })}>Clear existing employee link</Button>}
        <DataTable rows={[...conversionPreview.identity.changes, ...conversionPreview.customFields].map((field, index) => ({ ...field, id: index }))} columns={[{ key: 'label', label: 'Field' }, { key: 'oldValue', label: 'Existing value' }, { key: 'newValue', label: 'Candidate value' }, { key: 'result', label: 'Transfer', value: row => row.oldValue ? 'Keep existing' : 'Fill blank' }]} exportFileName="employee-transfer-review" emptyText="No mapped values to review." />
      </div>}
      <Form.Item label="Employee code" required><Input value={conversionDraft.data.employeeCode} onChange={event => patchConversion({ employeeCode: event.target.value })} /></Form.Item>
      <Form.Item label="Date of joining" required><Input type="date" value={conversionDraft.data.dateOfJoining} onChange={event => patchConversion({ dateOfJoining: event.target.value })} /></Form.Item>
      <Form.Item label="Work email"><Input value={conversionDraft.data.workEmail} onChange={event => patchConversion({ workEmail: event.target.value })} /></Form.Item>
      <Form.Item label="Gender"><Select value={conversionDraft.data.gender || undefined} onChange={gender => patchConversion({ gender })} options={['Male', 'Female', 'Other'].map(value => ({ value, label: value }))} allowClear /></Form.Item>
      <Form.Item label="Department"><Input value={conversionDraft.data.department} onChange={event => patchConversion({ department: event.target.value })} /></Form.Item>
      <Form.Item label="Designation"><Input value={conversionDraft.data.designation} onChange={event => patchConversion({ designation: event.target.value })} /></Form.Item>
      <Form.Item label="Grade"><Input value={conversionDraft.data.grade} onChange={event => patchConversion({ grade: event.target.value })} /></Form.Item>
      <Form.Item label="Work location"><SearchSelect value={conversionDraft.data.workLocationId} onChange={value => patchConversion({ workLocationId: Number(value) })} options={selectOptions(workLocations.filter(row => row.clientId === candidateFromDetail?.clientId && row.isActive).map(row => ({ value: row.id, label: `${row.name} - ${row.city}` })), 'Select work location', 0)} /></Form.Item>
      <Form.Item label="Annual CTC"><InputNumber min={0} value={conversionDraft.data.annualCtc} onChange={value => patchConversion({ annualCtc: Number(value || 0) })} /></Form.Item>
      <Form.Item label="Portal access"><Checkbox checked={conversionDraft.data.portalAccess} onChange={event => patchConversion({ portalAccess: event.target.checked })}>Enable the employee portal-access flag for onboarding</Checkbox></Form.Item>
    </Form>}</RecruitmentEditorDrawer>

    <Drawer className="candidate-profile-drawer" open={!!detail} onClose={closeAgenticCandidate} width="min(1180px, 96vw)" title={candidateFromDetail ? `${candidateFromDetail.candidateCode} - ${candidateFromDetail.candidateName}` : 'Talent profile'}>{candidateFromDetail && <div className="candidate-360">{agenticReviewControls}
      <div className="candidate-hero"><div><h2>{candidateFromDetail.candidateName}</h2><p>{candidateFromDetail.currentTitle || 'Candidate'} · {candidateFromDetail.currentCompany || 'Independent'}</p></div><Space wrap><Tag>{candidateFromDetail.profileStatus}</Tag><Tag color={candidateFromDetail.consentStatus === 'Granted' ? 'green' : candidateFromDetail.consentStatus === 'Revoked' ? 'red' : 'orange'}>{candidateFromDetail.consentStatus} consent</Tag>{candidateFromDetail.employeeCode && <Tag color="green">Employee {candidateFromDetail.employeeCode}</Tag>}<Button onClick={() => setCandidateDraft({ ...candidateFromDetail })}>Edit summary</Button><Button onClick={() => setProfileDraft({ experience: detail.experience.map(row => ({ ...row })), education: detail.education.map(row => ({ ...row })), certifications: detail.certifications.map(row => ({ ...row })) })}>Profile details</Button>{canApplyCandidate(candidateFromDetail) && <Button type="primary" onClick={() => setApplicationDraft({ candidateId: candidateFromDetail.id, positionId: 0, sourceType: 'Direct' })}>Add application</Button>}{canDeleteRecruitmentData && <Popconfirm title="Delete this candidate permanently?" description="Joined, workflow-linked and business-history records are protected." okText="Delete" okButtonProps={{ danger: true }} onConfirm={async () => { const response = await deleteCandidate(candidateFromDetail.id); if (response.ok) { setDetail(null); await load() } }}><Button danger icon={<DeleteOutlined />}>Delete</Button></Popconfirm>}</Space></div>
      <div className="candidate-facts">{[['Email', candidateFromDetail.email || '-'], ['Phone', candidateFromDetail.phone || '-'], ['Location', candidateFromDetail.currentLocation || '-'], ['Experience', `${Math.floor(candidateFromDetail.totalExperienceMonths / 12)}y ${candidateFromDetail.totalExperienceMonths % 12}m`], ['Notice', candidateTermText(candidateFromDetail.noticePeriodDays, 'noticePeriodDays')], ['Qualification', candidateFromDetail.highestQualification || '-']].map(([label, value]) => <article key={label}><span>{label}</span><b>{value}</b></article>)}</div>
      <div className="candidate-profile-grid"><Card size="small" title="Experience">{detail.experience.map(row => <article key={row.id}><b>{row.jobTitle || '-'}</b><span>{row.employer || '-'} · {row.startDate?.slice(0, 7) || '-'} to {row.isCurrent ? 'Present' : row.endDate?.slice(0, 7) || '-'}</span></article>)}{!detail.experience.length && <p>No experience details.</p>}</Card><Card size="small" title="Education">{detail.education.map(row => <article key={row.id}><b>{row.qualification || '-'}</b><span>{row.institution || '-'} · {row.completionYear || '-'}</span></article>)}{!detail.education.length && <p>No education details.</p>}</Card><Card size="small" title="Certifications">{detail.certifications.map(row => <article key={row.id}><b>{row.certificationName}</b><span>{row.issuer || '-'} · {row.credentialId || 'No credential ID'}</span></article>)}{!detail.certifications.length && <p>No certifications.</p>}</Card></div>
      <Card size="small" title="Applications and ATS"><DataTable rows={detail.applications} actions={row => { const score = currentScoreFor(row.id); return <Space wrap>{interviewReviewButton(row)}<Button size="small" type="primary" disabled={!isRecruitmentPipelineCandidate(row)} title={!isRecruitmentPipelineCandidate(row) ? "Review eligibility and meet the ATS cutoff first" : undefined} onClick={() => navigate(`/recruitment/hiring-pipeline?positionId=${row.positionId}`)}>Open pipeline</Button>{score && canMoveApplication(row) && <Button size="small" onClick={() => setScoreOverrideDraft({ row: score, score: score.overrideScore ?? score.totalScore, reason: score.overrideReason || '' })}>Override score</Button>}{row.currentStage === 'Offer Accepted' && !row.joinedEmployeeId && <Button size="small" type="primary" onClick={() => startConversion(row)}>Create employee</Button>}{canDeleteRecruitmentData && <Popconfirm title="Delete this application permanently?" description="Interview, offer, workflow and joined records are protected." okText="Delete" okButtonProps={{ danger: true }} onConfirm={async () => { const response = await deleteApplication(row.id); if (response.ok) { await load(); await refreshDetail() } }}><Button size="small" danger icon={<DeleteOutlined />} aria-label={`Delete ${row.applicationCode}`} /></Popconfirm>}</Space> }} columns={[{ key: 'applicationCode', label: 'Application' }, { key: 'positionTitle', label: 'Position' }, { key: 'currentStage', label: 'Stage' }, { key: 'eligibilityStatus', label: 'Eligibility', value: row => recruitmentEligibility(row).label, render: row => <RecruitmentEligibilityBadge row={row} /> }, { key: 'atsScore', label: 'ATS', render: row => <RecruitmentEligibilityBadge row={row} showScore /> }]} /></Card>
      <RecruitmentAtsScoreDetails onReviewed={async () => { await load(); await refreshDetail() }} scores={detail.scores} applications={detail.applications} onOverride={row => setScoreOverrideDraft({ row, score: row.overrideScore ?? row.totalScore, reason: row.overrideReason || '' })} />
      <Card size="small" title="Interview history"><DataTable rows={detail.interviews} actions={row => <Space wrap>{interviewReviewButton(row)}<Button size="small" icon={<FileSearchOutlined />} onClick={() => void viewApplicationResume(row.applicationId)}>Resume</Button>{canScheduleInterviews && !['Completed', 'Cancelled', 'No Show'].includes(row.status) && <Button size="small" onClick={() => setInterviewDraft({ applicationId: row.applicationId, interview: row })}>Update</Button>}{canScheduleInterviews && ['Scheduled', 'Rescheduled'].includes(row.status) && <Button size="small" onClick={() => setInterviewDraft({ applicationId: row.applicationId, interview: { ...row, status: 'No Show', result: 'No Show' } })}>No show</Button>}{canScheduleInterviews && ['Scheduled', 'Rescheduled'].includes(row.status) && <Button size="small" danger onClick={() => setInterviewDraft({ applicationId: row.applicationId, interview: { ...row, status: 'Cancelled', result: 'Pending' } })}>Cancel</Button>}<Button size="small" type="primary" onClick={() => setFeedbackInterview(row)}>{row.status === 'Completed' || (row.submittedPanelUserIds || []).length > 0 ? 'View feedback' : 'Panel feedback'}</Button>{canDeleteRecruitmentData && <Popconfirm title="Delete this interview?" description="Panel feedback and safe interview documents will also be removed." okText="Delete" okButtonProps={{ danger: true }} onConfirm={async () => { const response = await deleteInterview(row.id); if (response.ok) { await load(); await refreshDetail() } }}><Button size="small" danger icon={<DeleteOutlined />} aria-label={`Delete interview ${row.roundCode}`} /></Popconfirm>}</Space>} columns={[{ key: 'roundCode', label: 'Round' }, { key: 'interviewType', label: 'Type' }, { key: 'scheduledStart', label: 'Schedule', render: row => new Date(row.scheduledStart).toLocaleString('en-IN') }, { key: 'status', label: 'Status' }, { key: 'result', label: 'Result' }, { key: 'overallScore', label: 'Panel average' }]} /></Card>
      <Card size="small" title="Negotiation & MoM"><Space wrap>{detail.applications.map(application => <div key={application.id}><b>{application.positionTitle}</b> <RecruitmentNegotiationAction applicationId={application.id} onSaved={refreshInterviewData} /></div>)}</Space></Card><Card size="small" title="Offer history"><DataTable rows={detail.offers} actions={row => <RecruitmentOfferDeleteAction target={{ sourceType: 'Offer', sourceId: row.id, clientId: row.clientId }} name={row.candidateName} reference={row.offerNumber} onDeleted={async () => { await load(); await refreshDetail() }} />} columns={[{ key: 'offerNumber', label: 'Offer' }, { key: 'positionTitle', label: 'Position' }, { key: 'offeredCtc', label: 'CTC', render: row => `${row.currency} ${Number(row.offeredCtc).toLocaleString('en-IN')}` }, { key: 'proposedJoiningDate', label: 'Joining', render: row => new Date(row.proposedJoiningDate).toLocaleDateString('en-IN') }, { key: 'status', label: 'Status' }]} /></Card>
      <Card size="small" title="Resume parsing"><DataTable rows={detail.resumes} columns={[{ key: 'originalFileName', label: 'Resume' }, { key: 'versionNumber', label: 'Version' }, { key: 'isPrimary', label: 'Primary', render: row => row.isPrimary ? 'Yes' : 'No' }, { key: 'parsingStatus', label: 'Parsing status', render: row => <Tag color={row.parsingStatus === 'Parsed' ? 'green' : row.parsingStatus === 'Failed' ? 'red' : 'orange'}>{row.parsingStatus}</Tag> }, { key: 'parserName', label: 'Parser' }, { key: 'parserVersion', label: 'Parser version' }, { key: 'detectedExperience', label: 'Detected experience', render: row => row.parseFacts?.totalExperienceMonths == null ? '-' : `${Math.floor(row.parseFacts.totalExperienceMonths / 12)}y ${row.parseFacts.totalExperienceMonths % 12}m` }, { key: 'parsingError', label: 'Review note', render: row => row.parsingError || '-' }, { key: 'createdAt', label: 'Uploaded', render: row => new Date(row.createdAt).toLocaleString('en-IN') }]} /></Card>
      <EntityAttachmentPanel entityType="CANDIDATE" entityId={candidateFromDetail.id} clientId={initialClientId || candidateFromDetail.clientId} moduleCode="RECRUITMENT" formCodes={['CANDIDATE_APPLICATION', 'EMPLOYEE_REFERRAL', 'PRE_ONBOARDING']} title="Candidate documents" uploadOverride={(configuration: AttachmentFieldConfiguration, draft: EntityAttachmentDraft, onProgress) => !draft.file ? Promise.resolve({ ok: false, error: 'Select a file.' }) : configuration.attributeCode === 'RESUME' ? uploadCandidateResume(candidateFromDetail.id, configuration.id, draft.file, { ...draft, applicationId: resumeApplicationId }, onProgress) : uploadEntityAttachment(configuration.id, 'CANDIDATE', candidateFromDetail.id, draft.file, draft, onProgress)} onChanged={() => void refreshDetail()} />
      <Card size="small" title="Skills extracted from resume"><div className="candidate-skills">{detail.skills.map(skill => <Tag key={`${skill.id}-${skill.skillName}`}>{skill.skillName} · {Math.round(skill.confidence * 100)}%</Tag>)}{!detail.skills.length && <p>No skills extracted yet. Upload a supported resume.</p>}</div></Card>
      <Card size="small" title="Pre-onboarding checklist"><div className="candidate-checklist">{detail.checklist.map(item => <article key={item.id}><div><b>{item.checklistName}</b><span>{item.stage} · {item.mandatory ? 'Mandatory' : 'Optional'}{item.dueDate ? ` · Due ${new Date(item.dueDate).toLocaleDateString('en-IN')}` : ''}{item.requiresVerification ? ' · Verified document required' : ''}</span></div><Space><Tag color={item.status === 'Completed' ? 'green' : 'orange'}>{item.status}</Tag>{item.status !== 'Completed' && <Button size="small" type="primary" onClick={() => setChecklistDraft({ item, attachmentPublicId: '' })}>Complete</Button>}</Space></article>)}{!detail.checklist.length && <p>No checklist snapshot for this candidate.</p>}</div></Card>
      <Card size="small" title="Person activity timeline"><div className="candidate-activity">{detail.activity.map(item => <article key={`${item.moduleCode}-${item.id}`}><i /><div><b>{item.eventTitle}</b><p>{item.eventSummary}</p><small>{new Date(item.occurredAt).toLocaleString('en-IN')} · {item.actorName || 'System'} · {item.moduleCode}</small></div></article>)}{!detail.activity.length && <p>No activity recorded.</p>}</div></Card>
    </div>}</Drawer>

    <RecruitmentResumeIntake
      open={resumeIntakeMode !== null}
      initialMode={resumeIntakeMode || 'single'}
      initialClientId={initialClientId}
      initialPositionId={agenticResumePositionId || requestedPositionId}
      initialJobPostingId={agenticResumePostingId ?? (requestedPostingId || null)}
      onClose={closeResumeIntake}
      onCompleted={onAgenticResumeCompleted}
      onEditCandidate={editCandidate}
    />

    {interviewDraft && <RecruitmentInterviewEditor mode="schedule" open applications={applications} positions={positions} panelUsers={panelUsers} standalone={Boolean(interviewDraft.standalone || interviewDraft.interview?.isStandalone)} initialStartNow={Boolean(interviewDraft.startNow)} onCreateStandaloneApplication={createStandaloneInterviewApplication} interview={interviewDraft.interview} initialDecision={interviewDraft.initialDecision} initialApplicationId={interviewDraft.applicationId} onClose={() => { setInterviewDraft(null); interviewAgent.cancel(); decisionAgent.cancel() }} onSaved={onAgenticInterviewSaved} />}
    {batchInterviewOpen && <RecruitmentBatchInterviewEditor open applications={selectedBatchApplications} panelUsers={panelUsers} onClose={() => { setBatchInterviewOpen(false); setBatchInterviewApplicationIds([]); bulkInterviewAgent.cancel() }} onSaved={async result => { await refreshInterviewData(); if (result?.scheduled && !result.failed) bulkInterviewAgent.complete(`${result.scheduled} interview(s) scheduled; ${result.invited} invitation(s) sent.`, { candidateId: 0, applicationId: 0, interviewId: 0, offerId: 0, rosterId: 0 }) }} />}
    {feedbackInterview && <RecruitmentInterviewEditor mode="feedback" open applications={applications} panelUsers={panelUsers} interview={feedbackInterview} readOnly={feedbackInterview.status === 'Completed'} onClose={() => { setFeedbackInterview(null); feedbackAgent.cancel() }} onSaved={onAgenticInterviewSaved} />}
    <RecruitmentEditorDrawer open={!!offerDraft} eyebrow="Candidate offer" title={negotiationMode ? 'Record negotiated terms' : offerDraft?.id ? 'Edit offer' : 'Create offer'} description={negotiationMode ? 'Record the agreed annual CTC before panel MoM signing and HR approval.' : 'Maintain the compensation, joining date and secured offer-letter reference.'} onClose={closeOfferDraft} onSubmit={() => void saveOfferDraft()} submitText={negotiationMode ? 'Save negotiated terms' : offerDraft?.id ? 'Save changes' : 'Create offer'}
      submitLoading={offerDraftSaving} width="min(720px, 96vw)" footer={offerDraftCanReview ? <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Space wrap>
          <Button disabled={offerDraftSaving} onClick={closeOfferDraft}>Cancel</Button>
          <Button disabled={offerDraftSaving} onClick={() => void saveOfferDraft()}>Save draft</Button>
          <Button type="primary" loading={offerDraftSaving} onClick={() => void saveOfferDraft(true)}>Save &amp; review</Button>
        </Space>
      </div> : undefined}>{offerDraft && <Form layout="vertical"><Form.Item label="Application"><SearchSelect disabled={Boolean(offerDraft.id)} value={offerDraft.applicationId} onChange={value => { const applicationId = Number(value); const candidate = candidates.find(row => row.id === applications.find(application => application.id === applicationId)?.candidateId); setOfferDraft({ ...offerDraft, applicationId, offeredCtc: candidate?.expectedCtc || 0 }); void loadOfferDocuments(applicationId) }} options={offerApplicationOptions} /></Form.Item>{offerDraft.applicationId > 0 && <Alert showIcon type={offerCandidate?.expectedCtc ? 'info' : 'warning'} message={offerCandidate?.expectedCtc ? `Candidate expected annual CTC: INR ${Number(offerCandidate.expectedCtc).toLocaleString('en-IN')}` : 'Expected CTC is missing. Update the candidate profile before negotiation.'} description="The amount below records the negotiated offer. Saving it does not change the candidate's expected CTC or complete HR approval." />}<Form.Item label={negotiationMode ? 'Negotiated annual CTC (INR)' : 'Offered annual CTC'}><InputNumber min={0} value={offerDraft.offeredCtc} onChange={value => setOfferDraft({ ...offerDraft, offeredCtc: Number(value || 0) })} /></Form.Item><Form.Item label="Currency"><Input value={offerDraft.currency} onChange={event => setOfferDraft({ ...offerDraft, currency: event.target.value.toUpperCase() })} /></Form.Item><Form.Item label="Proposed joining"><Input type="date" value={String(offerDraft.proposedJoiningDate || '').slice(0, 10)} onChange={event => setOfferDraft({ ...offerDraft, proposedJoiningDate: event.target.value })} /></Form.Item><Form.Item label="Expiry"><Input type="date" value={String(offerDraft.expiryDate || '').slice(0, 10)} onChange={event => setOfferDraft({ ...offerDraft, expiryDate: event.target.value })} /></Form.Item><Form.Item label="Global offer-letter document" extra="After saving this draft, use Generate letter in the Offers table. A manually uploaded current Offer Letter can also be linked here."><Select allowClear value={offerDraft.offerLetterAttachmentPublicId || undefined} onChange={offerLetterAttachmentPublicId => setOfferDraft({ ...offerDraft, offerLetterAttachmentPublicId })} options={offerDocumentOptions} placeholder="Generated or uploaded offer letter" /></Form.Item><Form.Item label="Remarks"><Input.TextArea value={offerDraft.remarks} onChange={event => setOfferDraft({ ...offerDraft, remarks: event.target.value })} /></Form.Item></Form>}</RecruitmentEditorDrawer>
    {rosterOfferEdit?.clientId === initialClientId && <RecruitmentRosterOfferEditor key={rosterOfferEdit.id} row={rosterOfferEdit}
      onClose={() => setRosterOfferEdit(null)} onSaved={async () => {
        setRosterOfferEdit(null)
        window.dispatchEvent(new Event('recruitment:roster-changed'))
        notify('Offer saved.', 'success')
      }} />}
    {mailJobId && <OfferMailProgress key={`${offerMailScope}:${initialClientId}:${mailJobId}`} jobId={mailJobId} jobs={offerMail.jobs}
      loading={offerMail.loading} error={offerMail.error} onRefresh={offerMail.refresh} onClose={closeOfferMailProgress}
      onRetry={ids => { closeOfferMailProgress(); setRosterMailRequest({ clientId: initialClientId, ids }) }} />}
    {canIssueOffers && rosterMailRequest?.clientId === initialClientId && <RecruitmentOfferMail key={`${initialClientId}:${rosterMailRequest.ids.join(',')}:${rosterMailRequest.resend}`} clientId={initialClientId}
      ids={rosterMailRequest.ids} retryFailed resend={rosterMailRequest.resend} onClose={() => setRosterMailRequest(null)} onQueued={job => {
        setRosterMailRequest(null)
        notify(job.totalEmails ? `${job.totalEmails} offer email${job.totalEmails === 1 ? '' : 's'} queued. Track progress in Notifications.` : 'No new offer email was queued. Check the row status.', job.totalEmails ? 'success' : 'info')
      }} />}
    <Modal open={!!finalOfferRevision} title="Edit final signed offer" closable={!finalOfferRevisionBusy} maskClosable={false}
      onCancel={() => { if (!finalOfferRevisionBusy) setFinalOfferRevision(null) }}
      footer={<Space wrap>
        {finalOfferRevision?.row.finalApprovalStatus === 'Approved' && finalOfferRevision.row.finalOfferMailState === 'Sent'
          && finalOfferRevision.row.finalOfferLetterAttachmentPublicId === finalOfferRevision.row.lastSentFinalOfferDocumentPublicId
          && <Button disabled={finalOfferRevisionBusy} onClick={() => {
            const row = finalOfferRevision.row
            setFinalOfferRevision(null); void openNativeOfferMail(row, true, true)
          }}>Resend existing PDF</Button>}
        <Button disabled={finalOfferRevisionBusy} onClick={() => setFinalOfferRevision(null)}>Cancel</Button>
        <Button type="primary" loading={finalOfferRevisionBusy} onClick={() => void submitFinalOfferRevision()}>Request approval</Button>
      </Space>}>
      {finalOfferRevision && <Form layout="vertical">
        <p>A corrected letter needs fresh approval. The accepted salary and joining date carry forward.</p>
        <Form.Item label="Candidate name"><Input maxLength={160} value={finalOfferRevision.candidateName} disabled={finalOfferRevisionBusy} placeholder="Use current candidate name"
          onChange={event => setFinalOfferRevision({ ...finalOfferRevision, candidateName: event.target.value })} /></Form.Item>
        <Form.Item label="Note on revised letter"><Input.TextArea maxLength={500} value={finalOfferRevision.note} disabled={finalOfferRevisionBusy}
          onChange={event => setFinalOfferRevision({ ...finalOfferRevision, note: event.target.value })} /></Form.Item>
        {finalOfferRevisionError && <Alert type="error" showIcon message={finalOfferRevisionError} />}
      </Form>}
    </Modal>
    <Modal className="recruitment-offer-mail-modal" open={!!offerDocumentRelease} title={offerRelease?.finalSigned ? (offerRelease.resend ? 'Resend final signed offer' : 'Email final signed offer') : releaseIntent?.requiresApproval ? 'Submit offer for approval' : 'Send offer email'} width="min(900px, 96vw)" okText={releaseIntent?.requiresApproval ? 'Submit for approval' : 'Send email'} confirmLoading={offerDocumentBusy} closable={!offerDocumentBusy} maskClosable={false} onCancel={() => { if (!offerDocumentBusy) { setOfferRelease(null); if (!finalSigned) releaseAgent.cancel() } }} onOk={() => void releaseOfferWithDocuments()} okButtonProps={{ disabled: !releaseDocumentPublicId || !releaseIntent || (!finalSigned && !offerDocuments.ready) || (releaseSendsEmail && (!offerComposer.ready || offerComposer.uploading || !!offerComposer.validationError)) || offerDocumentBusy }} cancelButtonProps={{ disabled: offerDocumentBusy }}>
      {!releaseIntent && <Alert type={offerReleaseIntent.error ? 'error' : 'info'} showIcon message={offerReleaseIntent.error || 'Checking offer approval requirements…'} action={offerReleaseIntent.error ? <Button onClick={() => setOfferReleaseIntentRevision(value => value + 1)}>Retry</Button> : undefined} />}
      {releaseIntent?.requiresApproval && <Alert type="info" showIcon message="This offer needs approval first." description="No candidate email will be sent now. After approval, open Release to choose Cc/Bcc recipients, the message, attachments and requested documents." />}
      {offerDocumentRelease && releaseDocumentPublicId && <OfferLetterPreview publicId={releaseDocumentPublicId} title={offerDocumentRelease.candidateName + ' · ' + offerDocumentRelease.offerNumber} label={finalSigned ? 'Review final signed offer' : 'Review offer letter'} />}
      {offerDocumentRelease && releaseSendsEmail && <RecruitmentMailComposerFields composer={offerComposer} recipients={[{ id: String(offerDocumentRelease.id), name: offerDocumentRelease.candidateName, email: releaseIntent?.candidateEmail || releaseApplication?.candidateEmail || releaseCandidate?.email }]}
        lockedFiles={releaseDocumentPublicId ? [{ id: releaseDocumentPublicId, name: releaseIntent?.fileName || `${offerDocumentRelease.offerNumber}.pdf`, sizeBytes: releaseIntent?.fileSizeBytes || 0, locked: true }] : []}
        onPreviewLocked={async file => { await openAttachmentWithTicket(file.id, 'Preview') }} />}
      {releaseSendsEmail && !finalSigned && <p>These document details will be sent with the offer. Choose the documents to request and mark the mandatory items.</p>}
      {offerDocumentError && <Alert type="error" showIcon message={offerDocumentError} style={{ marginBottom: 12 }} action={offerDocumentError.includes('Approval requirements changed.') ? <Button disabled={offerDocumentBusy} onClick={() => { setOfferDocumentAttempted(false); setOfferDocumentError(''); setOfferReleaseIntentRevision(value => value + 1) }}>Refresh approval requirements</Button> : undefined} />}
      {releaseSendsEmail && !finalSigned && <OfferDocumentRequestFields fields={offerDocuments.fields} value={offerDocuments.documentRequests} onChange={offerDocuments.setDocumentRequests} loading={offerDocuments.loading} error={offerDocuments.error} disabled={offerDocumentBusy || offerDocumentAttempted} onRetry={offerDocumentAttempted ? undefined : offerDocuments.refresh} onAdd={offerDocuments.add} />}
      {releaseIntent?.requiresApproval && offerDocuments.error && <Alert type="error" showIcon message={offerDocuments.error} action={<Button onClick={offerDocuments.refresh}>Retry</Button>} />}
    </Modal>
    {offerConversation && (!initialClientId || offerConversation.clientId === initialClientId) && <RecruitmentMailConversation key={`${offerConversation.clientId}:${offerConversation.sourceType}:${offerConversation.sourceId}`} clientId={offerConversation.clientId} sourceId={offerConversation.sourceId} sourceType={offerConversation.sourceType} candidateName={offerConversation.candidateName} onClose={() => setOfferConversation(null)} />}
    <Modal open={!!offerStatusDraft} title={offerStatusDraft ? `${offerStatusDraft.status} offer ${offerStatusDraft.row.offerNumber}` : 'Offer status'} onCancel={() => setOfferStatusDraft(null)} onOk={() => void saveOfferStatusDraft()} okButtonProps={{ disabled: !offerStatusDraft?.reason.trim() }}>{offerStatusDraft && <Form layout="vertical"><Form.Item label="Reason" required><Input.TextArea rows={4} value={offerStatusDraft.reason} onChange={event => setOfferStatusDraft({ ...offerStatusDraft, reason: event.target.value })} placeholder="This reason is retained in the candidate timeline and audit trail." /></Form.Item></Form>}</Modal>
  </div>
}
