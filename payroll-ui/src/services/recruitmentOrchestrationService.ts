import { apiRequest, apiUrl, deleteJson, getJson, getJsonResult, postFormWithProgress, postJson, putJson, readError, type ApiOptions } from './apiClient'
import { currentRecruitmentJobPostings } from './recruitmentJobVersions'
import type { AuthUser, RecruitmentOpenPosition, WorkLocation } from '../types/payroll'
import type { RecruitmentApplicationsPipelineLayout } from './recruitmentTalentService'
import { hasRecruitmentPermission } from '../utils/requisitionAccess'
export { normalizePublicCareerUrl } from './publicCareerUrl'
import type {
  CandidateActionDecision,
  DynamicFormDefinition,
  DynamicFormVersion,
  DynamicLookupOption,
  PublicApplicationSession,
  PublicApplicationProcessingStatus,
  PublicApplicationTrackingSession,
  PublicCandidateApplicationTracker,
  PublicApplicationVerification,
  PublicCandidateActionContext,
  PublicFormValue,
  PublicRecruitmentJob,
  PublicUploadedFile,
  PublicUploadMetadata,
  RecruitmentApplicationStageInstance,
  RecruitmentApplicationStageTimelineItem,
  RecruitmentCandidateActionSession,
  RecruitmentJobDescriptionVersion,
  RecruitmentJobPosting,
  RecruitmentOrchestrationLookups,
  RecruitmentPipelineBoard,
  RecruitmentPipelineDefinition,
  RecruitmentPipelineDetail,
  RecruitmentPipelineWorkspace,
  RecruitmentPipelineTransition,
  RecruitmentPipelineTransitionResult,
  RecruitmentPipelineVersion,
  RecruitmentPositionPipelineAssignment,
  AssignRecruitmentPipelineRequest,
  SaveDynamicFormDefinition,
  SaveRecruitmentJobDescriptionVersion,
  SaveRecruitmentJobPosting,
  SaveRecruitmentPipelineDefinition,
  StartPublicApplicationRequest,
} from '../types/recruitmentOrchestration'

const internalBase = '/api/recruitment-orchestration'
const publicBase = '/api/public/recruitment'

const emptyLookups: RecruitmentOrchestrationLookups = {
  lookupSources: [], attachmentConfigurations: [], attachmentFieldConfigurations: [], workflows: [], forms: [], positions: [], atsProfiles: [],
}

export const normalizeRecruitmentOrchestrationLookups = (response: RecruitmentOrchestrationLookups, clientId: number): RecruitmentOrchestrationLookups => ({
    ...emptyLookups,
    ...response,
    workflows: (response.workflows ?? []).filter(row => row.isActive && (!row.clientId || row.clientId === clientId)),
    attachmentFieldConfigurations: response.attachmentFieldConfigurations ?? response.attachmentConfigurations ?? [],
    atsProfiles: response.atsProfiles ?? (response.atsScoringProfiles ?? []).map(row => ({ id: row.id, profileCode: row.positionCategory || `PROFILE_${row.id}`, profileName: row.profileName, isActive: row.isActive })),
  })

export const getRecruitmentOrchestrationLookups = async (clientId = 0, base = internalBase) =>
  normalizeRecruitmentOrchestrationLookups(await getJson<RecruitmentOrchestrationLookups>(`${base}/lookups?clientId=${clientId}`, emptyLookups), clientId)

export const getRecruitmentForms = (clientId = 0, base = internalBase) =>
  getJson<DynamicFormDefinition[]>(`${base}/forms${clientId || base !== internalBase ? `?clientId=${clientId}` : ''}`, [])

export const getRecruitmentForm = (id: number, base = internalBase) =>
  getJson<DynamicFormDefinition | null>(`${base}/forms/${id}`, null)

export const createSimilarRecruitmentForm = (definitionId: number, request: { sourceVersionId?: number; targetClientId: number; formName: string; formCode: string }) =>
  postJson(`${internalBase}/forms/${definitionId}/create-similar`, request, null as { definition: DynamicFormDefinition; version: DynamicFormVersion; warnings: string[] } | null, { successMessage: 'Form copied. Review the draft before publishing.' })

export const saveRecruitmentFormDefinition = (definition: SaveDynamicFormDefinition, base = internalBase, options: ApiOptions = {}) =>
  postJson(`${base}/forms`, definition, null as DynamicFormDefinition | null, { successMessage: base === internalBase ? 'Form definition saved.' : undefined, ...options })

export const deleteRecruitmentFormDefinition = (id: number, clientId?: number) =>
  deleteJson(`${internalBase}/forms/${id}${clientId ? `?clientId=${clientId}` : ''}`, null, { successMessage: 'Form definition deleted.' })

export const saveRecruitmentFormVersion = (definitionId: number, version: DynamicFormVersion, base = internalBase, clientId?: number, options: ApiOptions = {}) =>
  postJson(`${base}/forms/${definitionId}/versions${base === internalBase && clientId ? `?clientId=${clientId}` : ''}`, {
    id: version.id,
    formDefinitionId: definitionId,
    sections: version.sections,
  }, null as DynamicFormVersion | null, { successMessage: base === internalBase ? 'Form draft saved.' : undefined, ...options })

export const publishRecruitmentFormVersion = (versionId: number, base = internalBase, definitionId?: number, clientId?: number, options: ApiOptions = {}) => {
  const query = new URLSearchParams()
  if (definitionId) query.set('definitionId', String(definitionId))
  if (base === internalBase && clientId) query.set('clientId', String(clientId))
  return postJson(`${base}/form-versions/${versionId}/publish${query.size ? `?${query}` : ''}`, {}, null as DynamicFormVersion | null, { successMessage: base === internalBase ? 'Form version published.' : undefined, ...options })
}

export const loadInternalSelectOptions = (sourceCode: string, search: string, clientId: number) => {
  const query = new URLSearchParams({ clientId: String(clientId), search })
  return getJson<DynamicLookupOption[]>(`${internalBase}/lookups/${encodeURIComponent(sourceCode)}/options?${query}`, [])
}

export const getRecruitmentPipelines = (clientId = 0) =>
  getJson<RecruitmentPipelineDefinition[]>(`${internalBase}/pipelines${clientId > 0 ? `?clientId=${clientId}` : ''}`, [])

export const saveRecruitmentInterviewCompetency = (request: { id: number; clientId: number; competencyCode: string; competencyName: string; description: string; isActive: boolean }) =>
  postJson(`${internalBase}/interview-competencies`, request, null as { id: number; clientId: number; competencyCode: string; competencyName: string; description: string; isActive: boolean } | null, { successMessage: 'Interview score component saved.' })

export const getRecruitmentPipeline = (id: number) =>
  getJson<RecruitmentPipelineDetail | null>(`${internalBase}/pipelines/${id}`, null)

export const getRecruitmentPipelineVersions = (definitionId: number) =>
  getJson<RecruitmentPipelineVersion[]>(`${internalBase}/pipelines/${definitionId}/versions`, [])

export const getRecruitmentPipelineVersion = (versionId: number) =>
  getJson<RecruitmentPipelineVersion | null>(`${internalBase}/pipeline-versions/${versionId}`, null)

export async function getLegacyRecruitmentPipelineLayout(clientId: number, positionId: number, user: AuthUser | null | undefined, signal: AbortSignal): Promise<RecruitmentApplicationsPipelineLayout | null> {
  if (!user?.isActive || user.mustChangePassword || !hasRecruitmentPermission(user, 'recruitment.configuration.manage')) return null
  const options = { signal, toast: false, loader: false } as const
  const [result, assignment] = await Promise.all([
    getJsonResult<RecruitmentPipelineDefinition[] | null>(`${internalBase}/pipelines?clientId=${clientId}`, null, options),
    positionId > 0 && hasRecruitmentPermission(user, 'recruitment.position.manage', 'recruitment.position.view', 'recruitment.publish')
      ? getJsonResult<RecruitmentPositionPipelineAssignment | null>(`${internalBase}/pipeline-assignments/${positionId}`, null, options)
      : null,
  ])
  if (!result.ok || !Array.isArray(result.data) || result.data.some(definition => definition.clientId !== clientId)) return null
  if (!result.data.length) return { hasConfiguredPipeline: false, pipelines: [] }

  const definitions = new Map(result.data.map(definition => [definition.id, definition]))
  const assignedVersionId = assignment?.ok && assignment.data?.positionId === positionId ? assignment.data.pipelineVersionId : undefined
  const knownVersion = async (versionId: number) => {
    const version = await getJsonResult<RecruitmentPipelineVersion | null>(`${internalBase}/pipeline-versions/${versionId}`, null, options)
    return version.ok && version.data?.id === versionId && Array.isArray(version.data.stages) ? version.data : null
  }
  const workingVersion = async (definition: RecruitmentPipelineDefinition) => {
    if (definition.currentPublishedVersionId) return knownVersion(definition.currentPublishedVersionId)
    const versions = await getJsonResult<RecruitmentPipelineVersion[] | null>(`${internalBase}/pipelines/${definition.id}/versions`, null, options)
    if (!versions.ok || !Array.isArray(versions.data)) return null
    const draft = versions.data.find(version => version.status === 'Draft' && version.pipelineDefinitionId === definition.id)
    return draft ? knownVersion(draft.id) : undefined
  }
  const assigned = assignedVersionId ? await knownVersion(assignedVersionId) : null
  const versions = assigned && definitions.has(assigned.pipelineDefinitionId) ? [assigned]
    : await Promise.all(result.data.filter(definition => definition.isActive).map(workingVersion))
  if (versions.includes(null) && !versions.some(Boolean)) return null
  const administrator = user.permissions.some(permission => permission.toLowerCase() === 'settings.manage')
    || user.clientId == null && user.roles.some(role => role.toLowerCase() === 'super_admin')
  const roles = user.roles.map(role => role.toLowerCase())
  const pipelines = versions.flatMap(version => {
    const definition = version && definitions.get(version.pipelineDefinitionId)
    if (!version || !definition) return []
    const stages = version.stages.filter(stage => {
      const access = stage.accessPolicy
      return stage.isActive && (administrator || !access?.restricted || access.allowedUserIds?.includes(user.id)
        || access.allowedRoleCodes?.some(role => roles.includes(role.toLowerCase())))
    }).sort((left, right) => left.displayOrder - right.displayOrder || left.id - right.id)
      .map(stage => ({
        id: stage.id, pipelineVersionId: version.id, stageName: stage.stageName, stageType: stage.stageType,
        cardScope: stage.cardScope ?? (version.scopeType === 'Position' ? 'Position' : 'Application'), isTerminal: stage.isTerminal,
      } as const))
    return stages.length ? [{ versionId: version.id, pipelineName: definition.pipelineName, status: version.status, stages }] : []
  })
  return { hasConfiguredPipeline: true, pipelines }
}

export const saveRecruitmentPipelineDefinition = (definition: SaveRecruitmentPipelineDefinition) =>
  postJson(`${internalBase}/pipelines`, definition, null as RecruitmentPipelineDefinition | null, { successMessage: 'Pipeline definition saved.' })

export const deleteRecruitmentPipelineDefinition = (id: number, clientId?: number | null) =>
  deleteJson(`${internalBase}/pipelines/${id}${Number.isInteger(clientId) && Number(clientId) > 0 ? `?clientId=${clientId}` : ''}`, null, { successMessage: 'Pipeline definition deleted.' })

export const saveRecruitmentPipelineVersion = (definitionId: number, version: RecruitmentPipelineVersion) =>
  postJson(`${internalBase}/pipelines/${definitionId}/versions`, {
    id: version.id,
    pipelineDefinitionId: definitionId,
    scopeType: version.scopeType ?? 'Application',
    slaMode: version.slaMode ?? 'StageEntry',
    overallSlaMinutes: version.overallSlaMinutes ?? 0,
      allRejectedRollback: version.allRejectedRollback ?? { enabled: false, targetStageCode: '' },
    acknowledgeCloneWarnings: version.acknowledgeCloneWarnings === true,
    stages: version.stages,
    transitions: version.transitions,
  }, null as RecruitmentPipelineVersion | null, { successMessage: 'Pipeline draft saved.' })

export const publishRecruitmentPipelineVersion = (versionId: number) =>
  postJson(`${internalBase}/pipeline-versions/${versionId}/publish`, {}, null as RecruitmentPipelineVersion | null, { successMessage: 'Pipeline version published.' })

export const createSimilarRecruitmentPipeline = (definitionId: number, request: { sourceVersionId: number; targetClientId: number; pipelineCode: string; pipelineName: string; description?: string }) =>
  postJson(`${internalBase}/pipelines/${definitionId}/create-similar`, request, null as { definition: RecruitmentPipelineDefinition; version: RecruitmentPipelineVersion; warnings: string[] } | null, { successMessage: 'Pipeline copied. Review and save to use it.' })

export const ensureRecruitmentHiringDefaults = (clientId: number, signal: AbortSignal) =>
  postJson(`${internalBase}/pipeline-configurations/ensure-default?clientId=${clientId}`, {}, null as { created: boolean } | null,
    { signal, loader: false, toast: false })

export async function prepareMissingHiringDefaults(clientId: number, signal: AbortSignal) {
  if (!Number.isSafeInteger(clientId) || clientId <= 0 || signal.aborted) return
  const pipelines = await getJsonResult<RecruitmentPipelineDefinition[]>(`${internalBase}/pipelines?clientId=${clientId}`, [],
    { signal, loader: false, toast: false, cache: 'no-store' })
  if (pipelines.ok && pipelines.data.length === 0 && !signal.aborted)
    return ensureRecruitmentHiringDefaults(clientId, signal)
}

export const saveRecruitmentPipelineConfiguration = (request: { definition: SaveRecruitmentPipelineDefinition; configuration: RecruitmentPipelineVersion; expectedConfigurationHash?: string }) =>
  postJson(`${internalBase}/pipeline-configurations`, request, null as { definition: RecruitmentPipelineDefinition; version: RecruitmentPipelineVersion } | null, { successMessage: 'Pipeline saved.' })

export const getRecruitmentWorkLocations = (clientId: number) => getJson<WorkLocation[]>(`/api/recruitment/work-locations?clientId=${clientId}`, [])
export const getRecruitmentPipelineTargets = (clientId = 0, workLocationId = 0) => {
  const query = new URLSearchParams()
  if (clientId) query.set('clientId', String(clientId))
  if (workLocationId) query.set('workLocationId', String(workLocationId))
  return getJson<{ positions: RecruitmentOpenPosition[]; postings: RecruitmentJobPosting[] }>('/api/recruitment/pipeline-targets' + (query.size ? `?${query}` : ''), { positions: [], postings: [] })
}
export const getRecruitmentPipelineBoard = (positionId: number, jobPostingId?: number, workLocationId = 0) => {
  const query = new URLSearchParams({ positionId: String(positionId) })
  if (jobPostingId) query.set('jobPostingId', String(jobPostingId))
  if (workLocationId) query.set('workLocationId', String(workLocationId))
  return getJson<RecruitmentPipelineBoard | null>(`${internalBase}/pipeline-board?${query}`, null)
}

export const getRecruitmentPipelineWorkspace = (clientId = 0, positionId = 0, jobPostingId = 0, workLocationId = 0, options?: ApiOptions) => {
  const query = new URLSearchParams()
  if (clientId) query.set('clientId', String(clientId))
  if (positionId) query.set('positionId', String(positionId))
  if (jobPostingId) query.set('jobPostingId', String(jobPostingId))
  if (workLocationId) query.set('workLocationId', String(workLocationId))
  return getJson<RecruitmentPipelineWorkspace>('/api/recruitment/pipeline-workspace' + (query.size ? `?${query}` : ''), { clientId, lanes: [], unassignedDemandCards: [] }, options)
}

export const getRecruitmentApplicationTransitions = (applicationId: number) =>
  getJson<RecruitmentPipelineTransition[]>(`${internalBase}/applications/${applicationId}/transitions`, [])

export const getRecruitmentApplicationStageHistory = (applicationId: number) =>
  getJson<RecruitmentApplicationStageTimelineItem[]>(`${internalBase}/applications/${applicationId}/stage-history`, [])

export const transitionRecruitmentApplication = (applicationId: number, transitionId: number, reason: string) =>
  postJson(`${internalBase}/applications/${applicationId}/transitions/${transitionId}`, { transitionId, reason }, null as RecruitmentPipelineTransitionResult | null, { successMessage: 'Candidate moved to the next stage.' })

export const transitionRecruitmentApplicationSilently = (applicationId: number, transitionId: number, reason: string, quickReview = false) =>
  postJson(`${internalBase}/applications/${applicationId}/transitions/${transitionId}`, { transitionId, reason, quickReview }, null as RecruitmentPipelineTransitionResult | null, { toast: 'error-only' })

export const pauseRecruitmentApplication = (applicationId: number, reason: string) =>
  postJson(`${internalBase}/applications/${applicationId}/pause`, { reason }, null as RecruitmentApplicationStageInstance | null, { successMessage: 'Pipeline SLA paused.' })

export const resumeRecruitmentApplication = (applicationId: number) =>
  postJson(`${internalBase}/applications/${applicationId}/resume`, {}, null as RecruitmentApplicationStageInstance | null, { successMessage: 'Pipeline SLA resumed.' })

export const getRecruitmentCandidateActions = (applicationId: number) =>
  getJson<RecruitmentCandidateActionSession[]>(`${internalBase}/applications/${applicationId}/candidate-actions`, [])

export const createCurrentStageCandidateAction = (applicationId: number) =>
  postJson(`${internalBase}/applications/${applicationId}/candidate-actions/current-stage`, {}, null as RecruitmentCandidateActionSession | null, { successMessage: 'Secure candidate action link generated.' })

export const revokeRecruitmentCandidateAction = (id: number) =>
  postJson(`${internalBase}/candidate-actions/${id}/revoke`, {}, null as unknown, { toast: 'error-only' })

export const getRecruitmentJobPostings = async (clientId = 0, includeHistory = false) => {
  const rows = await getJson<RecruitmentJobPosting[]>(`${internalBase}/job-postings${clientId > 0 ? `?clientId=${clientId}` : ''}`, [])
  return includeHistory ? rows : currentRecruitmentJobPostings(rows)
}

export const getRecruitmentJobPosting = (id: number) =>
  getJson<RecruitmentJobPosting | null>(`${internalBase}/job-postings/${id}`, null)

export const saveRecruitmentJobPosting = (posting: SaveRecruitmentJobPosting) =>
  postJson(`${internalBase}/job-postings`, posting, null as RecruitmentJobPosting | null, { successMessage: 'Job posting saved.' })

export const publishRecruitmentJobPosting = (id: number) =>
  postJson(`${internalBase}/job-postings/${id}/publish`, {}, null as RecruitmentJobPosting | null, { toast: false })

type PostingAutomation = Pick<RecruitmentJobPosting, 'autoRunAts' | 'enableResumeParsing' | 'enableAiParsing' | 'requireEmailOtp'>

export const updateRecruitmentJobPublishing = (
  id: number,
  settings: { closesAtUtc: string; expectedClosesAtUtc: string | null; automation?: PostingAutomation },
) => postJson(`${internalBase}/job-postings/${id}/publishing`, settings, null as RecruitmentJobPosting | null, { successMessage: 'Publishing updated.', timeoutMs: 180000 })

export const updateRecruitmentJobPostingAutomation = (
  id: number,
  settings: PostingAutomation,
) => postJson(`${internalBase}/job-postings/${id}/auto-run-ats`, settings, null as RecruitmentJobPosting | null, { successMessage: 'Application automation updated.', timeoutMs: 180000 })

export const closeRecruitmentJobPosting = (id: number) =>
  postJson(`${internalBase}/job-postings/${id}/close`, {}, null as unknown, { toast: false })

export const deleteRecruitmentJobPosting = (id: number) =>
  deleteJson(`${internalBase}/job-postings/${id}`, null, { successMessage: 'Job posting deleted.' })

export const getRecruitmentJobDescriptions = (requisitionId: number) =>
  getJson<RecruitmentJobDescriptionVersion[]>(`${internalBase}/job-descriptions?requisitionId=${requisitionId}`, [])

export const getRecruitmentJobDescription = (id: number) =>
  getJson<RecruitmentJobDescriptionVersion | null>(`${internalBase}/job-descriptions/${id}`, null)

export const deleteRecruitmentJobDescription = (id: number) =>
  deleteJson(`${internalBase}/job-descriptions/${id}`, null, { successMessage: 'Job-description version deleted.' })

export const saveRecruitmentJobDescription = (description: SaveRecruitmentJobDescriptionVersion) =>
  postJson(`${internalBase}/job-descriptions`, description, null as RecruitmentJobDescriptionVersion | null, { successMessage: 'Job-description draft saved.' })

export const submitRecruitmentJobDescription = (id: number, workflowId: number) =>
  postJson(`${internalBase}/job-descriptions/${id}/submit?workflowId=${workflowId}`, {}, null as RecruitmentJobDescriptionVersion | null, { successMessage: 'Job description sent for approval.' })

export const approveRecruitmentJobDescriptionDirectly = (id: number) =>
  postJson(`${internalBase}/job-descriptions/${id}/approve-direct`, {}, null as RecruitmentJobDescriptionVersion | null, { successMessage: 'Job description approved with an audit record.' })

export const assignRecruitmentPipeline = (request: AssignRecruitmentPipelineRequest) =>
  postJson(`${internalBase}/pipeline-assignments`, request, null as RecruitmentPositionPipelineAssignment | null, { successMessage: 'Hiring pipeline assigned.' })

export const getRecruitmentPositionPipelineAssignment = (positionId: number) =>
  getJson<RecruitmentPositionPipelineAssignment | null>(`${internalBase}/pipeline-assignments/${positionId}`, null)

export const getPublicCareerJob = (slug: string) =>
  getJson<PublicRecruitmentJob | null>(`${publicBase}/jobs/${encodeURIComponent(slug)}`, null)

export const getPublicCareerJobResult = (slug: string) =>
  getJsonResult<PublicRecruitmentJob | null>(`${publicBase}/jobs/${encodeURIComponent(slug)}`, null, { toast: false, loader: false })

export const requestPublicApplicationVerification = (slug: string, email: string, phone: string) =>
  postJson(`${publicBase}/jobs/${encodeURIComponent(slug)}/verification`, { email, phone, consentAccepted: true }, null as PublicApplicationVerification | null, { toast: false, loader: false })

export const createPublicApplicationSession = (slug: string, request: StartPublicApplicationRequest) =>
  postJson(`${publicBase}/jobs/${encodeURIComponent(slug)}/sessions`, request, null as PublicApplicationSession | null, { toast: false, loader: false })

export const createInternalApplicationSession = (postingId: number, request: StartPublicApplicationRequest) =>
  postJson(`${internalBase}/job-postings/${postingId}/application-sessions`, request, null as PublicApplicationSession | null, { toast: 'error-only' })

export const savePublicApplicationValues = (token: string, values: PublicFormValue[]) =>
  putJson(`${publicBase}/sessions/${encodeURIComponent(token)}/values`, { values }, null as unknown)

export const uploadPublicApplicationFile = async (token: string, fieldId: number, file: File, metadata: PublicUploadMetadata, onProgress: (percent: number) => void) => {
  const body = new FormData()
  body.append('file', file)
  appendUploadMetadata(body, metadata)
  const path = `${publicBase}/sessions/${encodeURIComponent(token)}/files/${fieldId}`
  const response = await postFormWithProgress<PublicUploadedFile | null>(path, body, null, onProgress,
    660000, 'Upload confirmation timed out.', { toast: false })
  if (response.ok && response.data) return response
  const uncertain = response.status === 0 || response.status >= 500 || (response.status >= 200 && response.status < 300)
  if ((uncertain || response.status === 400) && !metadata.documentNumber && !metadata.issueDate && !metadata.expiryDate
      && file.size <= 10 * 1024 * 1024 && globalThis.crypto?.subtle) {
    try {
      const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()))
      const digest = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
      const receipt = await getJsonResult<PublicUploadedFile | null>(`${path}/receipt?digest=${digest}`, null, { loader: false, cache: 'no-store' })
      if (receipt.ok && receipt.data) return receipt
    } catch { /* The original upload feedback is still available if the browser cannot read the file. */ }
  }
  return uncertain ? { ...response, ok: false, error: 'We could not confirm the attachment. Keep this form open, check your connection and select the same file again.' } : response
}

export const fetchPublicApplicationFile = (token: string, fieldId: number, publicId: string, signal?: AbortSignal) =>
  apiRequest(`${publicBase}/sessions/${encodeURIComponent(token)}/files/${fieldId}/${encodeURIComponent(publicId)}/content`, { signal, loader: false })

export const getDraftResumePrefill = (token: string, fieldId: number, publicId: string, signal: AbortSignal) =>
  postJson(`${publicBase}/sessions/${encodeURIComponent(token)}/files/${fieldId}/${encodeURIComponent(publicId)}/prefill`,
    {}, null as Pick<PublicUploadedFile, 'parsingStatus' | 'suggestedValues' | 'previewText'> | null, { signal, loader: false, toast: false })

export const deletePublicApplicationFile = (token: string, fieldId: number, publicId: string) =>
  deleteJson(`${publicBase}/sessions/${encodeURIComponent(token)}/files/${fieldId}/${encodeURIComponent(publicId)}`, null, { toast: false, loader: false })

export const submitPublicApplication = (token: string) =>
  postJson(`${publicBase}/sessions/${encodeURIComponent(token)}/submit`, {}, null as { applicationCode: string; message: string; status?: string } | null, { toast: false, loader: false })

export const getPublicApplicationProcessingStatus = (token: string) =>
  getJsonResult<PublicApplicationProcessingStatus | null>(`${publicBase}/sessions/${encodeURIComponent(token)}/processing-status`, null, { toast: false, loader: false })

export const createPublicApplicationTrackingSession = (slug: string, applicationCode: string, pin: string) =>
  postJson(`${publicBase}/jobs/${encodeURIComponent(slug)}/tracking-sessions`, { applicationCode, pin }, null as PublicApplicationTrackingSession | null, { toast: false, loader: false })

export const getPublicApplicationTracker = (token: string) =>
  getJsonResult<PublicCandidateApplicationTracker | null>(`${publicBase}/tracking/${encodeURIComponent(token)}`, null, { toast: false, loader: false })

export const getPublicCandidateAction = async (token: string) => {
  const row = await getJson<PublicCandidateActionContext | null>(`${publicBase}/actions/${encodeURIComponent(token)}`, null)
  if (!row) return null
  const purpose = row.purposeCode === 'OFFER_RESPONSE' ? 'OfferResponse' : row.purposeCode === 'DOCUMENT_REQUEST' ? 'DocumentRequest' : 'ProfileUpdate'
  const offer = row.offer?.documentUrl ? { ...row.offer, documentUrl: apiUrl(row.offer.documentUrl) } : row.offer
  return { ...row, offer, purpose, message: row.message || row.instructions || '' } as PublicCandidateActionContext
}

export const savePublicCandidateActionValues = (token: string, values: PublicFormValue[]) =>
  putJson(`${publicBase}/actions/${encodeURIComponent(token)}/values`, { values }, null as unknown)

export const uploadPublicCandidateActionFile = (token: string, fieldId: number, file: File, metadata: PublicUploadMetadata, onProgress: (percent: number) => void) => {
  const body = new FormData()
  body.append('file', file)
  appendUploadMetadata(body, metadata)
  return postFormWithProgress<PublicUploadedFile>(`${publicBase}/actions/${encodeURIComponent(token)}/files/${fieldId}`, body, null as unknown as PublicUploadedFile, onProgress)
}

function appendUploadMetadata(body: FormData, metadata: PublicUploadMetadata) {
  if (metadata.documentNumber.trim()) body.append('documentNumber', metadata.documentNumber.trim())
  if (metadata.issueDate) body.append('issueDate', metadata.issueDate)
  if (metadata.expiryDate) body.append('expiryDate', metadata.expiryDate)
}

export const completePublicCandidateAction = (token: string, values: PublicFormValue[], decision?: CandidateActionDecision, remarks = '') =>
  postJson(`${publicBase}/actions/${encodeURIComponent(token)}`, { values, decision, remarks }, null as { status: string; message: string } | null, { toast: false, loader: false })

export async function loadPublicCandidateActionOptions(token: string, fieldId: number, search: string) {
  const query = new URLSearchParams({ search })
  try {
    const response = await apiRequest(`${publicBase}/actions/${encodeURIComponent(token)}/fields/${fieldId}/options?${query}`, { loader: false })
    if (!response.ok) return [] as DynamicLookupOption[]
    return await response.json() as DynamicLookupOption[]
  } catch {
    return [] as DynamicLookupOption[]
  }
}

export async function loadPublicSelectOptions(sessionToken: string, fieldId: number, search: string) {
  const query = new URLSearchParams({ search })
  try {
    const response = await apiRequest(`${publicBase}/sessions/${encodeURIComponent(sessionToken)}/fields/${fieldId}/options?${query}`, { loader: false })
    if (!response.ok) return [] as DynamicLookupOption[]
    return await response.json() as DynamicLookupOption[]
  } catch {
    return [] as DynamicLookupOption[]
  }
}

export async function publicRequestError(response: Response) {
  return response.ok ? '' : await readError(response)
}
