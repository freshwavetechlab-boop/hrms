import type { ConvertCandidateToEmployeeRequest, Employee, EntityAttachment, PersonActivityEvent, RecruitmentAiScoringSettings, RecruitmentApplicationScore, RecruitmentAtsScoringCriterion, RecruitmentAtsScoringProfile, RecruitmentCandidate, RecruitmentCandidateApplication, RecruitmentCandidateCertification, RecruitmentCandidateChecklistItem, RecruitmentCandidateDetail, RecruitmentCandidateEducation, RecruitmentCandidateExperience, RecruitmentInterview, RecruitmentInterviewFeedback, RecruitmentInterviewSchedulingContext, RecruitmentOffer, RecruitmentOpenPosition, RecruitmentResumeIntakeItem, RecruitmentResumeIntakeResult, RecruitmentResumePreview, RecruitmentSkill, RecruitmentTalentDashboard, RecruitmentTalentPoolMatchRunResult, SaveRecruitmentCandidate, SaveRecruitmentInterviewFeedbackCompetencyScore } from '../types/payroll'
import { deleteJson, getJson, getJsonResult, postFormWithProgress, postJson, putJson, type ApiOptions, type ApiResult } from './apiClient'
import { groupInterviewRecords } from './interviewRecords'
import { toast } from '../components/ToastProvider'
import type { OfferDocumentRequestSelection, OfferMailCompose } from './recruitmentOfferMailService'
import type { RecruitmentApplicationListRow } from '../types/payroll'
import type { EligibilityReviewContext, SaveEligibilityReview } from '../types/recruitmentEligibilityReview'

export const getTalentDashboard = (clientId = 0) => getJson<RecruitmentTalentDashboard>(`/api/recruitment/talent/dashboard${clientId ? `?clientId=${clientId}` : ''}`, { talentProfiles: 0, activeApplications: 0, interviewsScheduled: 0, offersPending: 0, preOnboardingPending: 0, joined: 0 })
export const getCandidates = (query = '', status = '', clientId?: number, options?: ApiOptions) => {
  const search = new URLSearchParams({ query, status }); if (clientId) search.set('clientId', String(clientId))
  return getJson<RecruitmentCandidate[]>(`/api/recruitment/candidates?${search}`, [], options)
}
export const getCandidate = (id: number) => getJson<RecruitmentCandidateDetail | null>(`/api/recruitment/candidates/${id}`, null)
export const getApplicationEligibilityReview = (id: number, signal?: AbortSignal) => getJsonResult<EligibilityReviewContext | null>(
  `/api/recruitment/applications/${id}/eligibility-review`, null, { signal, loader: false, toast: false })
export const saveApplicationEligibilityReview = (id: number, review: SaveEligibilityReview) => postJson(
  `/api/recruitment/applications/${id}/eligibility-review`, review, null as { review: EligibilityReviewContext; scoringError: string } | null,
  { loader: false, toast: false, timeoutMs: 180000 })
export type QuickCandidateMatch = {
  candidateId: number; candidateCode: string; name: string; email: string; phone: string; currentTitle: string
  currentCompany: string; profileStatus: string; emailMatches: boolean; phoneMatches: boolean
}
export type QuickCandidateReview = { profile: QuickCandidateMatch | null; blockedReason: string }
type QuickContacts = { clientId: number; email: string; phone: string }
type ConfirmedProfile = QuickContacts & { savedName: string; savedEmail: string; savedPhone: string }
export const checkCandidateMatch = (row: QuickContacts & { positionId?: number }) =>
  postJson('/api/recruitment/candidates/check-match', row, null as QuickCandidateReview | null, { loader: false, toast: false })
export const saveCandidate = (row: SaveRecruitmentCandidate & { reuseMatchingProfile?: boolean; requireNewProfile?: boolean }) => postJson('/api/recruitment/candidates', row, null as RecruitmentCandidate | null, { successMessage: 'Talent profile saved.' })
export const updateCandidateIntakeDetails = (id: number, row: { noticePeriodDays?: number | null; currentCtc?: number | null; expectedCtc?: number | null }) =>
  putJson(`/api/recruitment/candidates/${id}/intake-details`, row, null as RecruitmentCandidate | null)
export const deleteCandidate = (id: number) => deleteJson(`/api/recruitment/candidates/${id}`, null, { successMessage: 'Candidate and safe test-stage recruitment data deleted.' })
export const saveCandidateProfileSections = (candidateId: number, row: { experience: RecruitmentCandidateExperience[]; education: RecruitmentCandidateEducation[]; certifications: RecruitmentCandidateCertification[] }) => putJson(`/api/recruitment/candidates/${candidateId}/profile-sections`, row, null as RecruitmentCandidateDetail | null)
export const getApplications = (filters: { positionId?: number; candidateId?: number; stage?: string; negotiationOnly?: boolean; clientId?: number } = {}, options?: ApiOptions) => {
  const search = new URLSearchParams(); Object.entries(filters).forEach(([key, value]) => { if (value != null && value !== '') search.set(key, String(value)) })
  return getJson<RecruitmentCandidateApplication[]>(`/api/recruitment/applications?${search}`, [], options)
}
export type RecruitmentApplicationsPageQuery = {
  clientId: number; page?: number; pageSize?: number; positionId?: number; candidateId?: number; applicationId?: number
  search?: string; source?: string; stage?: string; eligibility?: string; scoreBand?: string; quickFilter?: string; sort?: string
  columnSort?: string; direction?: string; columnFilters?: string; includeFacets?: boolean; excludeTalentPool?: boolean
  includeStageMoves?: boolean; includePipelineLayout?: boolean
}
export type RecruitmentApplicationsPipelineStage = {
  id: number; pipelineVersionId: number; stageName: string; stageType: string
  cardScope: 'Position' | 'Application'; isTerminal: boolean
}
export type RecruitmentApplicationsPipelineLayout = {
  hasConfiguredPipeline: boolean
  pipelines: { versionId: number; pipelineName: string; status: string; stages: RecruitmentApplicationsPipelineStage[] }[]
}
export type RecruitmentApplicationsPage = {
  rows: RecruitmentApplicationListRow[]; total: number; page: number; pageSize: number
  counts: Partial<Record<string, number>>; stages: string[]; filterOptions?: Record<string, string[]>
  pipelineLayout?: RecruitmentApplicationsPipelineLayout
}
export const getApplicationsPage = (query: RecruitmentApplicationsPageQuery, options?: ApiOptions) => {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) if (value != null && value !== '') search.set(key, String(value))
  return getJsonResult<RecruitmentApplicationsPage | null>(`/api/recruitment/applications/page?${search}`, null, { toast: false, loader: false, ...options })
}
export const createApplication = (row: { candidateId: number; positionId: number; sourceType: string; resumeId?: number | null; recruiterUserId?: number | null; confirmedProfile?: ConfirmedProfile }) => postJson('/api/recruitment/applications', row, null as RecruitmentCandidateApplication | null, { successMessage: 'Application created.' })
export const deleteApplication = (id: number) => deleteJson(`/api/recruitment/applications/${id}`, null, { successMessage: 'Application deleted. An orphaned candidate profile and stored resume were also purged.' })
export const changeApplicationStage = (id: number, stage: string, reason: string) => postJson(`/api/recruitment/applications/${id}/stage`, { stage, status: stage, reason }, null as RecruitmentCandidateApplication | null, { successMessage: 'Candidate stage updated.' })
const scoringRequests = new Map<number, Promise<ApiResult<null>>>()
export function scoreApplication(id: number): Promise<ApiResult<null>> {
  const running = scoringRequests.get(id)
  if (running) return running
  const work = (async (): Promise<ApiResult<null>> => {
    const queued = await postJson(`/api/recruitment/applications/${id}/score?background=true`, {}, null as { jobId: number } | null, { loader: false, toast: 'error-only' })
    if (!queued.ok || !queued.data) return { ...queued, data: null }
    toast.info('ATS request saved. Scoring is running in the background; you can keep working.')
    const path = `/api/recruitment/applications/${id}/score-jobs/${queued.data.jobId}`
    for (let attempt = 0; attempt < 90; attempt++) {
      await new Promise(resolve => window.setTimeout(resolve, 2000))
      const result = await getJsonResult(path, null as { status: string; lastError: string } | null, { loader: false, toast: false, timeoutMs: 8000 })
      if (!result.ok) {
        toast.warning('ATS request is saved, but its status could not be refreshed. Check the application before retrying.')
        return { ...result, data: null }
      }
      if (result.data?.status === 'Completed') {
        toast.success('ATS score recalculated. Pipeline automation continues in the background.')
        return { ok: true, data: null, error: '', status: 200 }
      }
      if (result.data?.status === 'Failed') {
        const error = result.data.lastError || 'ATS scoring failed. Review the resume and scoring configuration.'
        toast.error(error)
        return { ok: false, data: null, error, status: 422 }
      }
      if (result.data?.status === 'Retry') {
        toast.warning('ATS could not finish this attempt. The saved job will retry automatically; check the application status shortly.')
        return { ok: true, data: null, error: '', status: 202 }
      }
    }
    toast.info('ATS is still running in the background. The request is saved; refresh later to see its result.')
    return { ok: true, data: null, error: '', status: 202 }
  })().finally(() => scoringRequests.delete(id))
  scoringRequests.set(id, work)
  return work
}
export const moveApplicationCandidateToGlobalTalentPool = (id: number) => postJson(`/api/recruitment/applications/${id}/global-talent-pool`, {}, null as RecruitmentCandidateApplication | null, { successMessage: 'Candidate moved to the Global Talent Pool.' })
export const moveApplicationsToGlobalTalentPool = (applicationIds: number[]) => postJson('/api/recruitment/applications/global-talent-pool', { applicationIds }, null as { moved: number; failed: number; errors: string[] } | null, { successMessage: 'Selected candidates moved to the Global Talent Pool.' })
export const overrideApplicationScore = (scoreId: number, score: number, reason: string, keepCurrentStage = false) => postJson(
  `/api/recruitment/application-scores/${scoreId}/override`, { score, reason, ...(keepCurrentStage ? { keepCurrentStage } : {}) },
  null as RecruitmentApplicationScore | null, { successMessage: 'ATS score override saved.' })
export const getInterviews = (clientId = 0, options?: ApiOptions) => getJson<RecruitmentInterview[]>(`/api/recruitment/interviews${clientId ? `?clientId=${clientId}` : ''}`, [], options)
export type RecruitmentInterviewsPage = { groupedByApplication?: boolean; reviewFilter?: string; rows: RecruitmentInterview[]; total: number; page: number; pageSize: number; statuses: string[] }
export const getInterviewsPage = async (query: { clientId: number; groupByApplication?: boolean; page?: number; pageSize?: number; search?: string; status?: string; review?: string }, options?: ApiOptions): Promise<ApiResult<RecruitmentInterviewsPage | null>> => {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) if (value != null && value !== '') search.set(key, String(value))
  const requestOptions = { toast: false, loader: false, ...options }
  const result = await getJsonResult<RecruitmentInterviewsPage | null>(`/api/recruitment/interviews/page?${search}`, null, requestOptions)
  const missingGrouping = query.groupByApplication && result.ok && result.data && !result.data.groupedByApplication
  if (query.review && (missingGrouping || result.status === 404 || result.status === 405 || (result.ok && result.data?.reviewFilter !== query.review)))
    return { ...result, ok: false, data: null, error: 'Answer filters need an updated interview service. Choose All answer reviews to see the full list.' }
  if ((!missingGrouping && result.status !== 404 && result.status !== 405) || options?.signal?.aborted) return result

  // Older APIs may paginate individual rounds. Regroup the scoped list before slicing.
  const legacy = await getJsonResult<RecruitmentInterview[] | null>(`/api/recruitment/interviews?clientId=${query.clientId}`, null, requestOptions)
  if (!legacy.ok || !Array.isArray(legacy.data)) return { ...legacy, data: null }
  const scoped = legacy.data.filter(row => row.clientId === query.clientId)
  const statuses = [...new Set(scoped.map(row => row.status).filter(Boolean))]
  const term = query.search?.trim().toLowerCase() || ''
  const matches = (row: RecruitmentInterview) => (!query.status || row.status === query.status) && (!term
    || [row.candidateName, row.positionTitle, row.roundCode, row.status, ...(row.panelFeedbackStatus?.map(person => person.displayName) ?? [])]
      .join(' ').toLowerCase().includes(term))
  const filtered = query.groupByApplication
    ? groupInterviewRecords(scoped).map(({ current, history }) => [current, ...history]).filter(group => group.some(matches))
    : scoped.filter(matches).map(row => [row])
  const pageSize = Math.max(1, Math.min(100, query.pageSize ?? 25))
  const page = Math.max(1, Math.min(query.page ?? 1, Math.ceil(filtered.length / pageSize)))
  const start = (page - 1) * pageSize
  return { ...legacy, data: { groupedByApplication: query.groupByApplication, rows: filtered.slice(start, start + pageSize).flat(), total: filtered.length, page, pageSize, statuses } }
}
export const getInterviewSchedulingContext = (applicationId: number, standalone = false) => getJson<RecruitmentInterviewSchedulingContext | null>(`/api/recruitment/interviews/scheduling-context/${applicationId}${standalone ? '?standalone=true' : ''}`, null)
export const saveInterview = (row: Partial<RecruitmentInterview> & { applicationId: number; panelUserIds?: number[]; quickSchedule?: boolean }) => postJson('/api/recruitment/interviews', row, null as RecruitmentInterview | null, { successMessage: 'Interview saved.' })
export const sendInterviewInvite = (id: number, options?: ApiOptions) => postJson(`/api/recruitment/interviews/${id}/invite`, {}, { recipientCount: 0 }, { successMessage: 'Interview invite emailed to the candidate and panel.', ...options })
export const saveInterviewBatchItem = (row: Partial<RecruitmentInterview> & { applicationId: number; panelUserIds?: number[] }) => postJson('/api/recruitment/interviews', row, null as RecruitmentInterview | null, { toast: 'error-only' })
export const sendInterviewInviteBatchItem = (id: number) => postJson(`/api/recruitment/interviews/${id}/invite`, {}, { recipientCount: 0 }, { toast: 'error-only' })
export const deleteInterview = (id: number) => deleteJson(`/api/recruitment/interviews/${id}`, null, { successMessage: 'Interview deleted.' })
const feedbackPath = (interviewId: number) => `/api/recruitment/interviews/${interviewId}/feedback`
export const getInterviewFeedback = (interviewId: number) => getJson<RecruitmentInterviewFeedback[]>(feedbackPath(interviewId), [])
export const getInterviewFeedbackResult = (interviewId: number) =>
  getJsonResult<RecruitmentInterviewFeedback[]>(feedbackPath(interviewId), [], { loader: false, toast: false })
export const saveInterviewFeedback = (interviewId: number, row: { panelUserId: number; overallScore: number; recommendation: string; competencyScoresJson?: string; comments: string; competencyScores: SaveRecruitmentInterviewFeedbackCompetencyScore[] }) => postJson(`/api/recruitment/interviews/${interviewId}/feedback`, row, null as RecruitmentInterviewFeedback | null, { successMessage: 'Interview feedback saved.' })
export const getOffers = (clientId = 0, options?: ApiOptions, includeMailState = true) => {
  const params = new URLSearchParams()
  if (clientId) params.set('clientId', String(clientId))
  if (!includeMailState) params.set('includeMailState', 'false')
  return getJson<RecruitmentOffer[]>(`/api/recruitment/offers${params.size ? `?${params}` : ''}`, [], options)
}
export const saveOffer = (row: Partial<RecruitmentOffer> & { applicationId: number; pipelineNegotiation?: boolean; renderOnDemand?: boolean }) => postJson('/api/recruitment/offers', row, null as RecruitmentOffer | null, { successMessage: 'Offer saved.' })
export const saveQuickOffer = (row: Partial<RecruitmentOffer> & {
  applicationId: number; expectedOfferTemplateId?: number; quickSalaryTemplateId?: number; quickSalaryAmounts?: Record<string, number>
  documentValues?: Record<string, string>; documentRevision?: string
}, options: ApiOptions = { successMessage: 'Offer saved.' }) =>
  postJson('/api/recruitment/quick/offers', { ...row, renderOnDemand: true }, null as RecruitmentOffer | null, options)
export const deleteOffer = (id: number) => deleteJson(`/api/recruitment/offers/${id}`, null, { successMessage: 'Offer deleted.' })
export const generateOfferLetter = (id: number, renderOnDemand = false) => postJson(`/api/recruitment/offers/${id}/generate-letter${renderOnDemand ? '?renderOnDemand=true' : ''}`, {}, null as RecruitmentOffer | null, { successMessage: 'Offer letter ready to review.' })
export const updateOfferStatus = async (id: number, status: string, remarks = '', documentRequests?: OfferDocumentRequestSelection[], compose?: OfferMailCompose | null, expectedApprovalRequired?: boolean, deliveryMode?: 'Email' | 'Manual') => { const result = await postJson(`/api/recruitment/offers/${id}/status`, { status, remarks, documentRequests, compose, expectedApprovalRequired, ...(deliveryMode ? { deliveryMode } : {}) }, null as RecruitmentOffer | null, { successMessage: 'Offer status updated.' })
; if (result.ok && result.data?.pipelineTransitionMessage) toast.info(result.data.pipelineTransitionMessage); return result }
export type OfferReleaseIntent = { requiresApproval: boolean; candidateEmail: string; fileName: string; fileSizeBytes: number }
export const getOfferReleaseIntent = (id: number, finalSigned = false) => getJsonResult<OfferReleaseIntent | null>(`/api/recruitment/offers/${id}/release-intent${finalSigned ? '?finalSigned=true' : ''}`, null, { toast: false, loader: false })
export const sendFinalOffer = (offer: Pick<RecruitmentOffer, 'id' | 'clientId'>, documentPublicId: string, compose: OfferMailCompose, requestId: string, resend: boolean) =>
  postJson(`/api/recruitment/offers/${offer.id}/send-final-offer?clientId=${offer.clientId}`, { documentPublicId, compose, requestId, resend }, null as RecruitmentOffer | null, { toast: false })
export const reviseFinalOffer = (offer: Pick<RecruitmentOffer, 'id' | 'clientId'>, candidateName: string, note: string) =>
  postJson(`/api/recruitment/offers/${offer.id}/final-letter/revision?clientId=${offer.clientId}`, { candidateName, note }, null as RecruitmentOffer | null, { toast: false })
export const completeCandidateChecklistItem = (applicationId: number, itemId: number, attachmentPublicId?: string | null) => postJson(`/api/recruitment/applications/${applicationId}/checklist/${itemId}/complete`, { attachmentPublicId: attachmentPublicId || null }, null as RecruitmentCandidateChecklistItem | null, { successMessage: 'Pre-onboarding item completed.' })
export type EmployeeConversionPreview = { identity: import('./settingsService').EmployeeImportPreflight['rows'][number]; customFields: { field: string; label: string; oldValue: string; newValue: string }[] }
export const previewEmployeeConversion = (applicationId: number, row: ConvertCandidateToEmployeeRequest) => postJson(`/api/recruitment/applications/${applicationId}/employee-preview`, row, null as EmployeeConversionPreview | null)
export const convertCandidateToEmployee = (applicationId: number, row: ConvertCandidateToEmployeeRequest) => postJson(`/api/recruitment/applications/${applicationId}/convert-to-employee`, row, null as Employee | null, { successMessage: 'Candidate converted to employee.' })
export const uploadCandidateResume = (candidateId: number, fieldConfigurationId: number, file: File, metadata: { documentNumber?: string; issueDate?: string; expiryDate?: string; applicationId?: number | null }, onProgress: (value: number) => void) => {
  const body = new FormData(); body.append('fieldConfigurationId', String(fieldConfigurationId)); body.append('file', file)
  if (metadata.applicationId) body.append('applicationId', String(metadata.applicationId))
  if (metadata.documentNumber) body.append('documentNumber', metadata.documentNumber); if (metadata.issueDate) body.append('issueDate', metadata.issueDate); if (metadata.expiryDate) body.append('expiryDate', metadata.expiryDate)
  return postFormWithProgress<{ attachment: EntityAttachment; resume?: { parsingStatus: string } }>(`/api/recruitment/candidates/${candidateId}/resume`, body, {} as { attachment: EntityAttachment }, onProgress,
    660000, 'Resume upload or parsing took too long. Refresh the candidate and check the current resume before uploading again; the file may already be saved.')
}
export type RecruitmentResumeUploadProgress = {
  percent: number
  completedFiles: number
  totalFiles: number
  activeFrom: number
  activeTo: number
  phase: 'uploading' | 'processing' | 'complete'
}

export type RecruitmentResumeReviewedDraft = RecruitmentResumePreview & { file: File }

export const previewRecruitmentResume = (request: { clientId?: number; positionId?: number; jobPostingId?: number | null; talentPoolOnly?: boolean; enableParsing?: boolean; file: File }) => {
  const body = new FormData()
  if (request.clientId) body.append('clientId', String(request.clientId))
  if (request.positionId) body.append('positionId', String(request.positionId))
  if (request.jobPostingId) body.append('jobPostingId', String(request.jobPostingId))
  if (request.talentPoolOnly) body.append('talentPoolOnly', 'true')
  body.append('enableParsing', request.enableParsing === false ? 'false' : 'true')
  body.append('file', request.file, request.file.name)
  return postFormWithProgress<RecruitmentResumePreview>('/api/recruitment/resume-intake/preview', body, {} as RecruitmentResumePreview, () => undefined,
    660000, 'Resume preview and parsing took too long. No candidate was created by this preview. Keep the file selected and retry or continue with manual review.')
}

export const intakeRecruitmentResumes = async (request: { clientId?: number; positionId?: number; jobPostingId?: number | null; talentPoolOnly?: boolean; forceUpload?: boolean; deferAtsScoring?: boolean; requireNewProfile?: boolean; sourceType: string; files: File[]; drafts?: RecruitmentResumeReviewedDraft[] }, onProgress: (progress: RecruitmentResumeUploadProgress) => void): Promise<ApiResult<RecruitmentResumeIntakeResult>> => {
  const totalFiles = request.files.length
  // One resume per request gives an exact processed-file percentage, isolates a
  // bad document, and avoids holding the entire bulk operation behind one response.
  const batchSize = 1
  const aggregate: RecruitmentResumeIntakeResult = { totalFiles, imported: 0, needsReview: 0, items: [] }
  let completedFiles = 0
  let lastStatus = 200
  let successResponses = 0
  const errors: string[] = []

  for (let start = 0; start < totalFiles; start += batchSize) {
    const files = request.files.slice(start, start + batchSize)
    const activeFrom = start + 1
    const activeTo = start + files.length
    onProgress({ percent: Math.round(completedFiles / Math.max(1, totalFiles) * 100), completedFiles, totalFiles, activeFrom, activeTo, phase: 'uploading' })
    const response = await uploadRecruitmentResumeBatch({ ...request, files, draft: request.drafts?.[start] }, uploadPercent => {
      const uploadShare = files.length * Math.min(100, uploadPercent) / 100 * 0.2
      const percent = Math.min(99, Math.round((completedFiles + uploadShare) / Math.max(1, totalFiles) * 100))
      onProgress({ percent, completedFiles, totalFiles, activeFrom, activeTo, phase: uploadPercent >= 100 ? 'processing' : 'uploading' })
    })
    lastStatus = response.status
    if (response.ok) {
      successResponses++
      aggregate.imported += response.data.imported
      aggregate.needsReview += response.data.needsReview
      aggregate.items.push(...response.data.items)
    } else {
      const error = response.error || 'This batch could not be processed.'
      errors.push(error)
      const failedItems: RecruitmentResumeIntakeItem[] = files.map(file => ({ fileName: file.name, success: false, forceUploaded: false, error, parsingStatus: 'Failed', detectedName: '', detectedEmail: '', detectedPhone: '', detectedAddress: '' }))
      aggregate.needsReview += failedItems.length
      aggregate.items.push(...failedItems)
    }
    completedFiles += files.length
    onProgress({ percent: Math.round(completedFiles / Math.max(1, totalFiles) * 100), completedFiles, totalFiles, activeFrom, activeTo, phase: completedFiles === totalFiles ? 'complete' : 'processing' })
  }
  return { ok: successResponses > 0, data: aggregate, error: errors.join(' '), status: successResponses > 0 ? 200 : lastStatus }
}

const uploadRecruitmentResumeBatch = (request: { clientId?: number; positionId?: number; jobPostingId?: number | null; talentPoolOnly?: boolean; forceUpload?: boolean; deferAtsScoring?: boolean; requireNewProfile?: boolean; sourceType: string; files: File[]; draft?: RecruitmentResumeReviewedDraft }, onProgress: (value: number) => void) => {
  const body = new FormData()
  if (request.clientId) body.append('clientId', String(request.clientId))
  if (request.positionId) body.append('positionId', String(request.positionId))
  if (request.jobPostingId) body.append('jobPostingId', String(request.jobPostingId))
  if (request.talentPoolOnly) body.append('talentPoolOnly', 'true')
  if (request.forceUpload) body.append('forceUpload', 'true')
  if (request.requireNewProfile) body.append('requireNewProfile', 'true')
  if (request.deferAtsScoring) body.append('deferAtsScoring', 'true')
  body.append('sourceType', request.sourceType)
  if (request.draft) {
    body.append('draftReviewed', 'true')
    if (request.draft.previewToken) body.append('previewToken', request.draft.previewToken)
    if (request.draft.existingCandidateId) body.append('draftExistingCandidateId', String(request.draft.existingCandidateId))
    body.append('draftFirstName', request.draft.firstName)
    body.append('draftLastName', request.draft.lastName)
    body.append('draftEmail', request.draft.email)
    body.append('draftPhone', request.draft.phone)
    body.append('draftAddress', request.draft.address)
    body.append('draftTotalExperienceMonths', String(request.draft.totalExperienceMonths || 0))
    body.append('draftCurrentCompany', request.draft.currentCompany)
    body.append('draftCurrentTitle', request.draft.currentTitle)
    body.append('draftHighestQualification', request.draft.highestQualification)
    body.append('draftSkills', request.draft.skills.join('\n'))
    body.append('draftCertifications', request.draft.certifications.join('\n'))
    if (request.draft.noticePeriodDays != null) body.append('draftNoticePeriodDays', String(request.draft.noticePeriodDays))
    if (request.draft.currentCtc != null) body.append('draftCurrentCtc', String(request.draft.currentCtc))
    if (request.draft.expectedCtc != null) body.append('draftExpectedCtc', String(request.draft.expectedCtc))
  }
  request.files.forEach(file => body.append('files', file, file.name))
  return postFormWithProgress<RecruitmentResumeIntakeResult>('/api/recruitment/resume-intake', body, { totalFiles: 0, imported: 0, needsReview: 0, items: [] }, onProgress,
    660000, 'Candidate upload or parsing took too long. Refresh Applications and check whether the candidate and resume were saved before retrying.')
}
export const getGlobalTalentPoolCandidates = (query = '', status = '') => getJson<RecruitmentCandidate[]>(`/api/recruitment/talent-pool/candidates?${new URLSearchParams({ query, status })}`, [])
export const getTalentPoolMatches = (positionId?: number, status = '') => {
  const search = new URLSearchParams({ status }); if (positionId) search.set('positionId', String(positionId))
  return getJson<RecruitmentCandidateApplication[]>(`/api/recruitment/talent-pool/matches?${search}`, [])
}
export const runTalentPoolMatch = (positionId: number, candidateIds: number[] = []) => postJson('/api/recruitment/talent-pool/match', { positionId, candidateIds }, null as RecruitmentTalentPoolMatchRunResult | null, { successMessage: 'Talent Pool matching request accepted.', timeoutMs: 180000 })
export const directSelectTalentPoolCandidate = (candidateId: number, positionId: number) => postJson('/api/recruitment/talent-pool/select-direct', { candidateId, positionId }, null as RecruitmentCandidateApplication | null, { successMessage: 'Resume selected for the role without ATS scoring.' })
export const setTalentPoolMatchSelection = (id: number, selected: boolean) => postJson(`/api/recruitment/talent-pool/matches/${id}/selection`, { selected }, null as RecruitmentCandidateApplication | null, { successMessage: selected ? 'Candidate added to Selected.' : 'Candidate returned to ATS Matches.' })
export const promoteTalentPoolMatch = (id: number) => postJson(`/api/recruitment/talent-pool/matches/${id}/promote`, {}, null as RecruitmentCandidateApplication | null, { successMessage: 'Selected candidate moved to the hiring pipeline.' })
export const getAtsProfiles = (clientId?: number) => getJson<RecruitmentAtsScoringProfile[]>(`/api/recruitment-admin/ats-profiles${clientId ? `?clientId=${clientId}` : ''}`, [])
export const getAtsCriterionCatalog = () => getJson<RecruitmentAtsScoringCriterion[]>('/api/recruitment-admin/ats-criteria', [])
export const saveAtsProfile = (row: RecruitmentAtsScoringProfile) => postJson('/api/recruitment-admin/ats-profiles', row, null as RecruitmentAtsScoringProfile | null, { successMessage: 'ATS profile saved.' })
export const deleteAtsProfile = (id: number) => deleteJson(`/api/recruitment-admin/ats-profiles/${id}`, null, { successMessage: 'ATS profile deleted.' })
export const getRecruitmentSkills = (clientId?: number) => getJson<RecruitmentSkill[]>(`/api/recruitment-admin/skills${clientId ? `?clientId=${clientId}` : ''}`, [])
export const saveRecruitmentSkill = (row: RecruitmentSkill) => postJson('/api/recruitment-admin/skills', row, null as RecruitmentSkill | null, { successMessage: 'Skill saved.' })
export const deleteRecruitmentSkill = (id: number) => deleteJson(`/api/recruitment-admin/skills/${id}`, null, { successMessage: 'Skill deleted.' })
export const getRecruitmentAiScoringSettings = (clientId: number) => getJson<RecruitmentAiScoringSettings>(`/api/recruitment-admin/ai-scoring?clientId=${clientId}`, { id: 0, clientId, clientName: '', accountEmail: '', enableAiScoring: false, providerCode: 'Gemini', modelName: 'gemini-3.5-flash', endpointUrl: '', aiBlendWeight: 20, minimumConfidence: .65, maximumResumeCharacters: 40000, requestTimeoutSeconds: 45, hasApiKey: false, credentialStatus: 'Missing', apiKey: '', healthStatus: 'NotTested', lastHealthMessage: '', lastTestedAt: null, isActive: true, isPrimary: false, priority: 100, monthlyRequestLimit: 1000, usagePeriod: '', usageRequestCount: 0, usageInputTokens: 0, usageOutputTokens: 0, usagePercent: 0, lastUsedAt: null, consecutiveFailureCount: 0, lastFailureAt: null })
export const saveRecruitmentAiScoringSettings = (row: RecruitmentAiScoringSettings) => postJson('/api/recruitment-admin/ai-scoring', row, null as RecruitmentAiScoringSettings | null, { successMessage: 'AI scoring setup saved securely.' })
export const testRecruitmentAiScoringSettings = (clientId: number) => postJson(`/api/recruitment-admin/ai-scoring/${clientId}/test`, {}, null as RecruitmentAiScoringSettings | null, { successMessage: 'Gemini scoring connection is healthy.', timeoutMs: 120000 })
export const deleteRecruitmentAiScoringSettings = (clientId: number) => deleteJson(`/api/recruitment-admin/ai-scoring/${clientId}`, null, { successMessage: 'AI scoring setup and encrypted API key deleted.' })
export const getEmployeeActivity360 = (employeeId: number) => getJson<PersonActivityEvent[]>(`/api/employees/${employeeId}/activity-360`, [])
export type { RecruitmentOpenPosition }
