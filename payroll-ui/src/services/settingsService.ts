import type { Client, ClientBillingAdvancedSetup, ClientBillingConfiguration, ClientBillingCostRuleHeader, ClientBillingCostRuleLine, ClientBillingModule, Drop, Employee, EmployeeActionRequest, EmployeeAuditTrail, EmployeeInfotypeRecord, EssClientSetting, Org, PayTravelAdvanceRequest, RecoverTravelAdvanceRequest, RecruitmentAdminSetup, RecruitmentApprovalMapping, RecruitmentAssignmentRule, RecruitmentDocumentChecklist, RecruitmentMasterValue, RecruitmentPartner, RecruitmentSetting, RecruitmentSlaRule, RecruitmentTemplate, ScheduledJob, ScheduledJobAction, ScheduledJobHandlerOption, ScheduledJobRun, SettleTravelAdvanceRequest, Setup, TravelAdvance, TravelExpenseCategory, TravelExpenseClientSetting, TravelExpenseSetup, TravelPolicy, TravelPolicyAssignment, TravelPolicyRule, WorkLocation, WorkflowApprover } from '../types/payroll'
import { apiRequest, deleteJson, getBlob, getJson, getJsonResult, postForm, postJson, putJson, type ApiOptions, type ApiResult } from './apiClient'
import type { BillingServiceCharge, Component, Structure } from '../types/payroll'
import { apiTransportError } from '../utils/apiTransportFeedback'

export type BulkImportStatus = { jobId: string; state: 'Queued' | 'Processing' | 'NeedsConfirmation' | 'Completed' | 'Failed'; totalRows: number; completedRows: number; inserted: number; updated: number; errors: string[] }
export type EmployeeDeletePreview = { employeeId: number; employeeCode: string; employeeName: string; clientId?: number; links: string[]; canDelete: boolean; linkedUsers?: { id: number; displayName: string; email: string; isActive: boolean }[]; dependencies?: { key: string; label: string; count: number; route: string }[] }
export type EmployeeImportReviewChange = {
  field: string
  label: string
  oldValue: string
  newValue: string
  sensitive?: boolean
  payrollImpact?: boolean
}
export type EmployeeImportCandidateEmployee = {
  employeeId: number
  employeeCode: string
  employeeName: string
  matchReasons: string[]
  changes: EmployeeImportReviewChange[]
}
export type EmployeeImportCodeSuggestion = {
  employeeId: number
  employeeCode: string
  employeeName: string
  mobile: string
  bankAccountNo: string
  matchReasons: string[]
}
export type EmployeeImportIdentityEvidenceCandidate = {
  employeeId: number
  employeeCode: string
  employeeName: string
  existingValue: string
}
export type EmployeeImportIdentityEvidence = {
  field: string
  label: string
  uploadedValue: string
  sensitive: boolean
  candidates: EmployeeImportIdentityEvidenceCandidate[]
}
export type EmployeeImportDuplicateGroup = {
  key: string
  employeeId: number
  employeeCode: string
  employeeName: string
  rows: { rowNumber: number; sheet: string; employeeCode: string; employeeName: string }[]
}
export type EmployeeImportReviewRow = {
  importedEmployeeName?: string
  clearableColumns?: number[] | null
  needsReportingManager?: boolean
  salaryEffectiveFrom?: string | null
  salaryEffectiveTo?: string | null
  salaryChangesCurrentPay?: boolean | null
  rowNumber: number
  sheet: string
  proposedEmployeeCode: string
  matchStatus: string
  matchedEmployeeId?: number | null
  matchedEmployeeCode?: string | null
  matchedEmployeeName?: string | null
  matchReasons: string[]
  blockingReasons: string[]
  changes: EmployeeImportReviewChange[]
  candidateEmployees?: EmployeeImportCandidateEmployee[]
  codeSuggestions?: EmployeeImportCodeSuggestion[]
  identityEvidence?: EmployeeImportIdentityEvidence[]
  canResolveConflict?: boolean
  canForceSalaryAssignment?: boolean
  canGenerateEmployeeCode?: boolean
  duplicateGroup?: EmployeeImportDuplicateGroup | null
  testPayslips?: EmployeeTestPayslip[] | null
}
export type EmployeeTestPayslip = { runId: number; payPeriod: string; paid: boolean; legacy: boolean; runStatus?: string }
export type EmployeeImportPreflight = {
  masterReview?: import('../utils/bulkMasterResolution').MasterReview
  supportsDatedSalaryInputs?: boolean
  supportsRecurringSalaryInputs?: boolean
  supportsEmployeeSalaryTemplatePolicy?: boolean
  supportsTestPayrollRemoval?: boolean
  reviewToken: string
  totalRows: number
  canImport: boolean
  requiresConfirmation: boolean
  rows: EmployeeImportReviewRow[]
  reservedEmployeeCodes?: string[]
  errors?: string[]
}
export type EmployeeImportDecision = {
  rowNumber: number
  sheet: string
  action: 'update' | 'insert' | 'skip'
  employeeId?: number
  fieldChoices?: Record<string, 'keepExisting' | 'useImported'>
}

export const getOrganization = (fallback: Org) => getJson<Org>('/api/organization', fallback)
export const getPublicOrganizationBrand = () => getJson<{ name: string; logoDataUrl: string } | null>('/api/public/organization-brand', null, { loader: false, toast: false })
export const saveOrganization = (organization: Org) => postJson('/api/organization', organization, organization)
export const getSetup = (fallback: Setup, effectiveSalary = false) => getJson<Setup>(effectiveSalary ? '/api/setup?effectiveSalary=true' : '/api/setup', fallback)
export type EsicPolicy = { wageCeiling: number }
export type GratuityPolicy = { minimumServiceYears: number; daysPerYear: number; wageDivisor: number; maximumPayout: number }
export type LwfPolicy = { state: string; deductionMonths: number[]; wageCeiling: number | null; employeeAmount: number; employerAmount: number }
export type StatutoryBonusPolicy = { wageComponentCode: string; rate: number; eligibilityCeiling?: number; calculationCeiling?: number }
export type StatutoryPolicies = { esic?: EsicPolicy; gratuity?: GratuityPolicy; lwf?: LwfPolicy[]; bonusComponentId?: number; bonus?: StatutoryBonusPolicy }
export type StatutoryPolicySection = 'esic' | 'gratuity' | 'lwf' | 'bonus'
export const getStatutoryPolicies = () => getJsonResult<StatutoryPolicies>('/api/payroll/statutory-policies', {}, { toast: false })
export const saveStatutoryPolicy = (section: StatutoryPolicySection, policy: StatutoryPolicies) =>
  postJson(`/api/payroll/statutory-policies/${section}`, policy, policy, { toast: false })
// Payslip templates have their own save endpoints. Other settings may have an older copy open.
export const saveSetup = (setup: Setup, options: ApiOptions = {}) =>
  postJson('/api/setup', { ...setup, payslipTemplates: undefined }, setup, options)
let lastNewComponentId = 0
export const saveSalaryComponent = (component: Component, expected?: Component, options: ApiOptions = {}) => {
  // Match the existing component form contract for every inline creation path.
  const draft = !expected && component.id === 0 ? { ...component, id: lastNewComponentId = Math.max(Date.now(), lastNewComponentId + 1) } : component
  return postJson('/api/salary-components', { component: draft, expected: expected ?? null }, draft, options)
}
const salaryTemplatePayload = (template: Structure) => ({
  name: template.name, annualCtc: template.annualCtc, active: template.active, pfCappingEnabled: template.pfCappingEnabled,
  lines: template.lines.map(line => ({ componentId: line.componentId, value: line.value,
    calculationType: line.calculationType || '', formula: line.formula || '', baseComponent: line.baseComponent || '',
    proRataOverride: line.proRataOverride || '', roundingMode: line.roundingMode || '' }))
})
export const createClientSalaryTemplate = (clientId: number, template: Structure, options: ApiOptions = {}) =>
  postJson(`/api/clients/${clientId}/salary-templates`, salaryTemplatePayload(template), template, options)
export type SalaryTemplateRevisionApproval = { effectiveMonth: string; reviewToken: string; draftVersion?: string }
export type SalaryTemplateDraft = { template: Structure | null; version: string | null; expected?: Structure; saved?: boolean; approvedEffectiveMonth?: string | null }
export const getSalaryTemplateDraft = (clientId: number, templateId: number, signal: AbortSignal) =>
  getJsonResult<SalaryTemplateDraft | null>(`${salaryTemplatePath(clientId, templateId)}/draft`, null, { signal, loader: false, toast: false, cache: 'no-store' })
export type SalaryTemplateRevisionDate = { effectiveMonth: string | null; version: string | null; pending: boolean }
export const getSalaryTemplateRevisionDate = (clientId: number, templateId: number, signal: AbortSignal) =>
  getJsonResult<SalaryTemplateRevisionDate | null>(`${salaryTemplatePath(clientId, templateId)}/revision-date`, null, { signal, loader: false, toast: false, cache: 'no-store' })
export const saveSalaryTemplateRevisionDate = (clientId: number, templateId: number, effectiveMonth: string | null, expectedVersion: string | null) =>
  putJson(`${salaryTemplatePath(clientId, templateId)}/revision-date`, { effectiveMonth, expectedVersion }, null as SalaryTemplateRevisionDate | null, { loader: false, toast: false })
export type SalaryTemplateCtcImpactRow = {
  employeeId: number
  employeeCode: string
  employeeName: string
  oldCtc: number | null
  newCtc: number
  oldNet: number | null
  newNet: number
}
export type SalaryTemplateCtcImpact = { rows: SalaryTemplateCtcImpactRow[]; reviewToken: string }
export const reviewSalaryTemplateCtcImpact = (clientId: number, template: Structure, expected: Structure, effectiveMonth: string, signal?: AbortSignal, draftVersion?: string) =>
  postJson(`${salaryTemplatePath(clientId, template.id)}/ctc-impact`, {
    expected: salaryTemplatePayload(expected),
    template: salaryTemplatePayload(template),
    effectiveMonth,
    draftVersion,
  }, null as SalaryTemplateCtcImpact | null, { signal, toast: false, loader: false, timeoutMs: 120000 })
export const updateClientSalaryTemplate = (clientId: number, template: Structure, expected: Structure, options: ApiOptions = {}, revision?: SalaryTemplateRevisionApproval, saveWithoutRevision?: boolean) =>
  putJson(salaryTemplatePath(clientId, template.id), {
    expected: salaryTemplatePayload(expected),
    template: salaryTemplatePayload(template),
    revision,
    ...(saveWithoutRevision && { saveWithoutRevision: true }),
  }, template, options)
export type SalaryTemplateDeletionPreview = {
  templateId: number
  name: string
  mappings: { type: string; count: number; examples: string[]; payslipDesigns?: import('./payslipService').SalaryTemplatePayslipDependency[] | null }[]
  version: string
}
export type EditableSalaryTemplateMapping = {
  kind: string
  key: string
  label: string
  type: string
  impact: string
  version: string
}
export type EditableSalaryTemplateMappingsPage = { items: EditableSalaryTemplateMapping[]; total: number }
const salaryTemplatePath = (clientId: number, templateId: number) => `/api/clients/${clientId}/salary-templates/${templateId}`
export const getSalaryTemplateDeletionPreview = (clientId: number, templateId: number, signal: AbortSignal) =>
  getJsonResult<SalaryTemplateDeletionPreview | null>(`${salaryTemplatePath(clientId, templateId)}/deletion-preview`, null, { signal, loader: false, cache: 'no-store' })
export const deleteClientSalaryTemplate = (clientId: number, templateId: number, version: string) =>
  deleteJson(`${salaryTemplatePath(clientId, templateId)}?version=${encodeURIComponent(version)}`, null, { toast: false, loader: false })
export type SalaryTemplateBulkDeletion = {
  clientId: number
  templates: { id: number; name: string; shared: boolean }[]
  assignedEmployees: number
  payrollResults: number
  excelBatches: number
  version: string
  problems: string[]
  deleted: boolean
}
export const bulkDeleteClientSalaryTemplates = (clientId: number, templateIds: number[], version?: string, signal?: AbortSignal) =>
  postJson<{ templateIds: number[]; version?: string }, SalaryTemplateBulkDeletion | null>(
    `/api/clients/${clientId}/salary-templates/bulk-delete`, { templateIds, version }, null,
    { signal, toast: false, loader: false, cache: 'no-store', timeoutMs: version ? 120000 : 30000 })
export const getEditableSalaryTemplateMappings = (clientId: number, templateId: number, offset: number, limit: number, signal: AbortSignal) =>
  getJsonResult<EditableSalaryTemplateMappingsPage | null>(`${salaryTemplatePath(clientId, templateId)}/editable-mappings?offset=${offset}&limit=${limit}`, null, { signal, loader: false, cache: 'no-store' })
export const unlinkSalaryTemplateMapping = (clientId: number, templateId: number, { kind, key, version }: EditableSalaryTemplateMapping) =>
  postJson(`${salaryTemplatePath(clientId, templateId)}/unlink`, { kind, key, version }, null, { toast: false, loader: false })
export const getClientBillingModuleResult = () => getJsonResult<ClientBillingModule>('/api/client-billing/module', { isEnabled: false, advancedCostingEnabled: false }, { toast: false })
export const getClientBillingModule = async () => (await getClientBillingModuleResult()).data
export const saveClientBillingModule = (module: ClientBillingModule) => postJson('/api/client-billing/module', module, module, { toast: false })
export const getClientBillingConfigurations = () => getJson<ClientBillingConfiguration[]>('/api/client-billing/configurations', [])
export const saveClientBillingConfiguration = (row: ClientBillingConfiguration) => postJson('/api/client-billing/configurations', row, { id: row.id }, { toast: false })
export const getClientBillingAdvancedResult = () => getJsonResult<ClientBillingAdvancedSetup>('/api/client-billing/advanced', { headers: [], lines: [] }, { toast: false })
export const getClientBillingAdvanced = async () => (await getClientBillingAdvancedResult()).data
export const saveClientBillingRule = (row: ClientBillingCostRuleHeader & { serviceCharge?: BillingServiceCharge }) => postJson('/api/client-billing/advanced/rules', row, { id: row.id }, { toast: false })
export const deleteClientBillingRule = (id: number, clientId: number) => deleteJson(`/api/client-billing/advanced/rules/${id}?clientId=${clientId}`, null, { toast: false, loader: false })
export const deleteClientBillingRuleLine = (id: number, clientId: number, headerId: number) => deleteJson(`/api/client-billing/advanced/lines/${id}?clientId=${clientId}&headerId=${headerId}`, null, { toast: false, loader: false })
export const saveClientBillingAdvancedHeader = (row: ClientBillingCostRuleHeader) => postJson('/api/client-billing/advanced/headers', row, { id: row.id }, { toast: false })
export const saveClientBillingAdvancedLine = (row: ClientBillingCostRuleLine) => postJson('/api/client-billing/advanced/lines', row, { id: row.id }, { toast: false })
export const createClientBillingStandardTemplate = (clientId: number, workLocationId?: number | null, commissionPercent = 5, gstRatePercent = 18) => postJson('/api/client-billing/advanced/templates/standard', { clientId, workLocationId: workLocationId || null, commissionPercent, gstRatePercent }, { id: 0 }, { toast: false })
export const downloadClientBillingImportTemplate = () => getBlob('/api/client-billing/configurations/import-template')
export const startClientBillingImport = (file: File) => {
  const body = new FormData()
  body.append('file', file)
  return postForm<BulkImportStatus>('/api/client-billing/configurations/import-jobs', body, { jobId: '', state: 'Failed', totalRows: 0, completedRows: 0, inserted: 0, updated: 0, errors: [] }, { toast: false, loader: false })
}
export const getClientBillingImportJob = (jobId: string) => getJson<BulkImportStatus>(`/api/client-billing/configurations/import-jobs/${jobId}`, { jobId, state: 'Failed', totalRows: 0, completedRows: 0, inserted: 0, updated: 0, errors: ['Import job not found.'] }, { loader: false })
export const getTravelExpenseSetup = () => getJson<TravelExpenseSetup>('/api/travel-expense/setup', { clientSettings: [], policies: [], assignments: [], rules: [], categories: [], audit: [] })
export const saveTravelPolicy = (row: TravelPolicy) => postJson('/api/travel-expense/policies', row, { id: row.id }, { successMessage: 'Travel policy saved.' })
export const saveTravelExpenseClientSetting = (row: TravelExpenseClientSetting) => postJson('/api/travel-expense/client-settings', row, row, { successMessage: 'Travel & Expense client setting saved.' })
export const saveTravelPolicyAssignment = (row: TravelPolicyAssignment) => postJson('/api/travel-expense/assignments', row, { id: row.id }, { successMessage: 'Policy assignment saved.' })
export const saveTravelPolicyRule = (row: TravelPolicyRule) => postJson('/api/travel-expense/rules', row, { id: row.id }, { successMessage: 'Policy rule saved.' })
export const saveTravelExpenseCategory = (row: TravelExpenseCategory) => postJson('/api/travel-expense/categories', row, { id: row.id }, { successMessage: 'Expense category saved.' })
export const deleteTravelExpenseConfiguration = (kind: string, id: number, clientId?: number) => deleteJson(`/api/travel-expense/${kind}/${id}${clientId ? `?clientId=${clientId}` : ''}`, null, { successMessage: kind === 'client-setting' ? 'Client enablement reset.' : 'Travel & Expense configuration deleted.' })
export const getTravelAdvances = (clientId = 0, status = '') => getJson<TravelAdvance[]>(`/api/travel-advances?${new URLSearchParams({ ...(clientId ? { clientId: String(clientId) } : {}), ...(status ? { status } : {}) })}`, [])
export const payTravelAdvance = (id: number, request: PayTravelAdvanceRequest) => postJson(`/api/travel-advances/${id}/pay`, request, null as TravelAdvance | null, { successMessage: 'Travel advance paid.' })
export const settleTravelAdvance = (id: number, request: SettleTravelAdvanceRequest) => postJson(`/api/travel-advances/${id}/settle`, request, null as TravelAdvance | null, { successMessage: 'Travel advance settled.' })
export const recoverTravelAdvance = (id: number, request: RecoverTravelAdvanceRequest) => postJson(`/api/travel-advances/${id}/recover`, request, null as TravelAdvance | null, { successMessage: 'Travel recovery queued for payroll.' })
export const getRecruitmentAdminSetup = () => getJson<RecruitmentAdminSetup>('/api/recruitment-admin', { settings: [], masters: [], consultants: [], vendors: [], assignmentRules: [], slaRules: [], documentChecklist: [], approvalMappings: [], templates: [] })
export const getRecruitmentHiringTemplates = (clientId = 0, signal?: AbortSignal) => getJsonResult<RecruitmentTemplate[]>(`/api/recruitment-admin/templates${clientId ? `?clientId=${clientId}` : ''}`, [], { signal, toast: false, loader: false })
export const createSimilarRecruitmentTemplate = (sourceTemplateId: number, request: { targetClientId: number; templateName: string; templateCode: string }) => postJson(`/api/recruitment-admin/templates/${sourceTemplateId}/create-similar`, request, null as RecruitmentTemplate | null, { toast: false, successMessage: 'Independent hiring template created.' })
export const saveRecruitmentSetting = (row: RecruitmentSetting) => postJson('/api/recruitment-admin/settings', row, row, { successMessage: 'Recruitment settings saved.' })
export const saveRecruitmentMaster = (row: RecruitmentMasterValue) => postJson('/api/recruitment-admin/masters', row, row, { successMessage: 'Recruitment master saved.' })
export const saveRecruitmentPartner = (row: RecruitmentPartner) => postJson('/api/recruitment-admin/partners', row, row, { successMessage: 'Recruitment partner saved.' })
export const saveRecruitmentAssignmentRule = (row: RecruitmentAssignmentRule) => postJson('/api/recruitment-admin/assignment-rules', row, row, { successMessage: 'Recruiter assignment rule saved.' })
export const saveRecruitmentSlaRule = (row: RecruitmentSlaRule) => postJson('/api/recruitment-admin/sla-rules', row, row, { successMessage: 'Recruitment SLA saved.' })
export const saveRecruitmentDocumentChecklist = (row: RecruitmentDocumentChecklist) => postJson('/api/recruitment-admin/document-checklist', row, row, { successMessage: 'Document checklist saved.' })
export const saveRecruitmentApprovalMapping = (row: RecruitmentApprovalMapping) => postJson('/api/recruitment-admin/approval-mappings', row, row, { successMessage: 'Approval mapping saved.' })
export const saveRecruitmentTemplate = (row: RecruitmentTemplate) => postJson('/api/recruitment-admin/templates', row, row, { successMessage: 'Recruitment template saved.' })
export const deleteRecruitmentAdminConfiguration = (kind: string, id: number) => deleteJson(`/api/recruitment-admin/${kind}/${id}`, null, { successMessage: 'Recruitment configuration deleted.' })
export const getEssClientSettings = () => getJson<EssClientSetting[]>('/api/ess-admin/settings', [])
export const saveEssClientSetting = (row: EssClientSetting) => postJson('/api/ess-admin/settings', row, row, { successMessage: 'ESS settings saved.' })
export const getScheduledJobs = () => getJson<ScheduledJob[]>('/api/scheduled-jobs', [])
export const getScheduledJobActions = () => getJson<ScheduledJobAction[]>('/api/scheduled-jobs/actions', [])
export const saveScheduledJobAction = (action: ScheduledJobAction) => postJson<ScheduledJobAction, ScheduledJobAction | null>('/api/scheduled-jobs/actions', action, null)
export const getScheduledJobHandlers = () => getJson<ScheduledJobHandlerOption[]>('/api/scheduled-jobs/handlers', [])
export const getScheduledJobRuns = (jobId?: number, limit = 100) => getJson<ScheduledJobRun[]>(`/api/scheduled-jobs/runs?${new URLSearchParams({ ...(jobId ? { jobId: String(jobId) } : {}), limit: String(limit) })}`, [])
export const saveScheduledJob = (job: ScheduledJob) => postJson<ScheduledJob, ScheduledJob | null>('/api/scheduled-jobs', job, null)
export const setScheduledJobEnabled = (id: number, isEnabled: boolean) => postJson(`/api/scheduled-jobs/${id}/enabled?isEnabled=${isEnabled}`, {}, null as ScheduledJob | null)
export const runScheduledJobNow = (id: number) => postJson(`/api/scheduled-jobs/${id}/run-now`, {}, null as ScheduledJobRun | null)
export const saveClient = (client: Client, options: ApiOptions = {}) => postJson('/api/clients', client, { id: client.id }, options)
export type ClientCleanupGroup = { table: string; count: number; requires?: string[] | null }
export type ClientCleanupPreview = { clientId: number; clientName: string; clientCode: string; records: ClientCleanupGroup[]; reviewRequired: ClientCleanupGroup[]; version: string }
export const getClientCleanupPreview = (clientId: number, signal?: AbortSignal) =>
  getJsonResult<ClientCleanupPreview | null>(`/api/clients/${clientId}/cleanup-preview`, null, { toast: false, signal, cache: 'no-store', loader: false })
export const applyClientCleanup = (clientId: number, version: string, table?: string) =>
  postJson<object, { success: boolean } | null>(`/api/clients/${clientId}/cleanup`, { clientId, version, deleteClient: table === undefined, table }, null, { toast: false, loader: false })
export const downloadClientImportTemplate = () => getBlob('/api/clients/import-template')
export const startClientImport = (file: File) => {
  const body = new FormData()
  body.append('file', file)
  return postForm<BulkImportStatus>('/api/clients/import-jobs', body, { jobId: '', state: 'Failed', totalRows: 0, completedRows: 0, inserted: 0, updated: 0, errors: [] }, { toast: false, loader: false })
}
export const getClientImportJob = (jobId: string) => getJson<BulkImportStatus>(`/api/clients/import-jobs/${jobId}`, { jobId, state: 'Failed', totalRows: 0, completedRows: 0, inserted: 0, updated: 0, errors: ['Import job not found.'] }, { loader: false })
export const getWorkLocations = (options?: ApiOptions) => getJson<WorkLocation[]>('/api/work-locations', [], options)
export const getWorkLocationsResult = async () => {
  const result = await getJsonResult<WorkLocation[]>('/api/work-locations', [], { toast: false })
  return result.ok && !Array.isArray(result.data)
    ? { ...result, ok: false, data: [], error: 'Unable to read work locations. Try loading settings again.' }
    : result
}
export const saveWorkLocation = (location: WorkLocation) => postJson('/api/work-locations', location, { id: location.id })
export const fillWorkLocationState = (clientId: number, id: number, state: string) =>
  postJson('/api/work-locations?fillMissingState=true', { clientId, id, state }, { id: 0, state: '' }, { toast: false, loader: false })
export const downloadWorkLocationImportTemplate = (clientId?: number) => getBlob(`/api/work-locations/import-template${clientId ? `?clientId=${clientId}` : ''}`, { cache: 'no-store' })
export const startWorkLocationImport = (file: File, clientId?: number) => {
  const body = new FormData()
  body.append('file', file)
  return postForm<BulkImportStatus>(`/api/work-locations/import-jobs${clientId ? `?clientId=${clientId}` : ''}`, body, { jobId: '', state: 'Failed', totalRows: 0, completedRows: 0, inserted: 0, updated: 0, errors: [] }, { toast: false, loader: false })
}
export const getWorkLocationImportJob = (jobId: string) => getJson<BulkImportStatus>(`/api/work-locations/import-jobs/${jobId}`, { jobId, state: 'Failed', totalRows: 0, completedRows: 0, inserted: 0, updated: 0, errors: ['Import job not found.'] }, { loader: false })
export const getDropdowns = () => getJson<Drop[]>('/api/dropdowns', [])
export const getDropdownsResult = () => getJsonResult<Drop[]>('/api/dropdowns', [])
export const saveDropdown = (drop: Drop, options: ApiOptions = {}) => postJson('/api/dropdowns', drop, { id: drop.id }, options)
export const downloadDropdownImportTemplate = () => getBlob('/api/dropdowns/import-template')
export const startDropdownImport = (file: File) => {
  const body = new FormData()
  body.append('file', file)
  return postForm<BulkImportStatus>('/api/dropdowns/import-jobs', body, { jobId: '', state: 'Failed', totalRows: 0, completedRows: 0, inserted: 0, updated: 0, errors: [] }, { toast: false, loader: false })
}
export const getDropdownImportJob = (jobId: string) => getJson<BulkImportStatus>(`/api/dropdowns/import-jobs/${jobId}`, { jobId, state: 'Failed', totalRows: 0, completedRows: 0, inserted: 0, updated: 0, errors: ['Import job not found.'] }, { loader: false })
export const downloadSalaryComponentImportTemplate = () => getBlob('/api/salary-components/import-template')
export const startSalaryComponentImport = (file: File) => {
  const body = new FormData()
  body.append('file', file)
  return postForm<BulkImportStatus>('/api/salary-components/import-jobs', body, { jobId: '', state: 'Failed', totalRows: 0, completedRows: 0, inserted: 0, updated: 0, errors: [] }, { toast: false, loader: false })
}
export const getSalaryComponentImportJob = (jobId: string) => getJson<BulkImportStatus>(`/api/salary-components/import-jobs/${jobId}`, { jobId, state: 'Failed', totalRows: 0, completedRows: 0, inserted: 0, updated: 0, errors: ['Import job not found.'] }, { loader: false })
export const downloadSalaryTemplateImportTemplate = () => getBlob('/api/salary-templates/import-template')
export const startSalaryTemplateImport = (file: File) => {
  const body = new FormData()
  body.append('file', file)
  return postForm<BulkImportStatus>('/api/salary-templates/import-jobs', body, { jobId: '', state: 'Failed', totalRows: 0, completedRows: 0, inserted: 0, updated: 0, errors: [] }, { toast: false, loader: false })
}
export const getSalaryTemplateImportJob = (jobId: string) => getJson<BulkImportStatus>(`/api/salary-templates/import-jobs/${jobId}`, { jobId, state: 'Failed', totalRows: 0, completedRows: 0, inserted: 0, updated: 0, errors: ['Import job not found.'] }, { loader: false })
type EmployeeSaveReceipt = { id: number; employeeCode?: string }

export const updateEmployeeCode = (id: number, change: { clientId: number; expectedEmployeeCode: string; employeeCode: string; changeReason: string }) => {
  const query = new URLSearchParams({ infotypeCode: '0001', employeeCodeOnly: 'true', expectedEmployeeCode: change.expectedEmployeeCode })
  if (change.changeReason.trim()) query.set('changeReason', change.changeReason.trim())
  const body = { id, clientId: change.clientId, employeeCode: change.employeeCode }
  return postJson<typeof body, EmployeeSaveReceipt>(`/api/employees?${query}`, body, { id: 0 }, { toast: false })
}

export const saveEmployee = (employee: Employee, infotypeCode?: string, changeReason = '', expectedActive?: boolean) => {
  const query = new URLSearchParams()
  if (infotypeCode) query.set('infotypeCode', infotypeCode)
  if (expectedActive !== undefined) query.set('expectedActive', String(expectedActive))
  if (changeReason.trim()) query.set('changeReason', changeReason.trim())
  return postJson<Employee, EmployeeSaveReceipt>(`/api/employees${query.size ? `?${query}` : ''}`, employee, { id: 0 })
}
export const getEmployeeManagerUsers = (options?: ApiOptions) => getJson<WorkflowApprover[]>('/api/employees/manager-users', [], options)
export const getEmployeeInfotypesResult = (id: number, activeOnly = false, options?: ApiOptions) => getJsonResult<EmployeeInfotypeRecord[]>(`/api/employees/${id}/infotypes?activeOnly=${activeOnly}`, [], options)
export const getEmployeeInfotypes = async (id: number, activeOnly = false) => (await getEmployeeInfotypesResult(id, activeOnly)).data
export const saveEmployeeProRata = (id: number, clientId: number, change: import('../types/payroll').EmployeeProRataChange) =>
  postJson('/api/employees?infotypeCode=0008&proRataOnly=true', { id, clientId, proRataChanges: [change] },
    { id: 0 }, { toast: false, loader: false })
export const saveEmployeePfCapping = (id: number, clientId: number, enabled: boolean | null) =>
  postJson('/api/employees?infotypeCode=0008&pfCappingOnly=true', { id, clientId, pfCappingChange: { enabled } },
    { id: 0 }, { toast: false, loader: false })
export const saveBirthdayAllowance = (id: number, clientId: number, included: boolean) =>
  postJson('/api/employees?infotypeCode=0008&birthdayAllowanceIncluded=' + included, { id, clientId },
    { id: 0 }, { toast: false, loader: false })
export const saveEmployeeDeduction = (id: number, clientId: number, key: string, included: boolean) =>
  postJson('/api/employees?infotypeCode=0008&deductionOnly=true', {
    id, clientId, ...(key === 'PF' ? { pfApplicabilityChange: { applicable: included } } : { statutoryDeductionChanges: { [key]: included } }),
  }, { id: 0 }, { toast: false, loader: false })
export const saveSalaryProfileTds = (employeeId: number, change: {
  clientId: number; profileId: number; templateId: string; componentId: string; expectedAmount: number | null; amount: number
}) => postJson(`/api/employees/${employeeId}/salary-profiles/tds`, change, { id: 0 }, { toast: false, loader: false })
export const saveSalaryProfile = (employeeId: number, body: {
  clientId: number; id?: number; effectiveFrom: string; effectiveTo: string | null
  salaryStructureId: string; annualCtc: number; inputs: Record<string, number>; changeReason: string
}) => postJson<typeof body, { id: number }>(`/api/employees/${employeeId}/salary-profiles`, body, { id: 0 }, { toast: false })
export const getEmployeeAuditTrail = (id: number) => getJson<EmployeeAuditTrail[]>(`/api/employees/${id}/audit`, [])
export const getActiveEmployeeInfotypes = (clientId: number) => getJson<EmployeeInfotypeRecord[]>(`/api/employees/infotypes/active?clientId=${clientId}`, [])
export const processEmployeeAction = (request: EmployeeActionRequest) => postJson<EmployeeActionRequest, Employee | null>('/api/employees/actions', request, null)
export const setEmployeeActiveStatus = (id: number, clientId: number, isActive: boolean, changeReason = '') =>
  postJson<{ clientId: number; isActive: boolean; changeReason?: string }, { isActive: boolean } | null>(
    `/api/employees/${id}/active-status`, { clientId, isActive, changeReason: changeReason.trim() || undefined }, null, { toast: false })
export const getEmployeeDeletePreview = (id: number) => getJson<EmployeeDeletePreview>(`/api/employees/${id}/delete-preview`, { employeeId: id, employeeCode: '', employeeName: '', links: ['Unable to validate employee links.'], canDelete: false })
export const deleteEmployee = (id: number) => deleteJson(`/api/employees/${id}?permanent=true`, null, { toast: false })
export const downloadEmployeeImportTemplate = (clientId: number) => getBlob(`/api/employees/import-template?clientId=${clientId}`)
const emptyEmployeeImportPreflight: EmployeeImportPreflight = { reviewToken: '', totalRows: 0, canImport: false, requiresConfirmation: false, rows: [], errors: [] }
const employeeImportTimeoutMs = 120_000
const employeePreflightTimeoutMessage = 'Checking the Excel file took too long. Your preview is still open. Please try again.'
export const preflightEmployeeImport = async (clientId: number, file: File, mode: 'insert' | 'update' | 'upsert' = 'upsert', forceSalaryAssignment = false, removeTestPayroll = false, codeReviewOnly = false, previewOnly = false, masterApprovals?: string[]): Promise<ApiResult<EmployeeImportPreflight>> => {
  const body = new FormData()
  body.append('clientId', String(clientId))
  body.append('mode', mode)
  body.append('file', file)
  if (codeReviewOnly) body.append('codeReviewOnly', 'true')
  if (previewOnly) body.append('previewOnly', 'true')
  if (masterApprovals) body.append('masterApprovals', masterApprovals.join(',') || 'review')
  if (forceSalaryAssignment) body.append('forceSalaryAssignment', 'true')
  if (removeTestPayroll) body.append('removeTestPayroll', 'true')
  try {
    const response = await apiRequest('/api/employees/import-preflight', { method: 'POST', body, toast: false, loader: false, timeoutMs: employeeImportTimeoutMs })
    const text = await response.text()
    const data: EmployeeImportPreflight & { error?: string; detail?: string; message?: string } = text
      ? JSON.parse(text) as EmployeeImportPreflight & { error?: string; detail?: string; message?: string }
      : { ...emptyEmployeeImportPreflight }
    // 422 is an actionable preflight result (for example all rows blocked),
    // not a transport failure. Keep its review rows so the user can see why.
    if (response.ok || response.status === 422) return { ok: true, data, error: '', status: response.status }
    return { ok: false, data: emptyEmployeeImportPreflight, error: data.error || data.detail || data.message || `Employee identity preflight failed with status ${response.status}.`, status: response.status }
  } catch (error) {
    return { ok: false, data: emptyEmployeeImportPreflight, error: apiTransportError(error, false, employeePreflightTimeoutMessage), status: 0 }
  }
}
export const reviewEmployeeCodes = (clientId: number, file: File, mode: 'insert' | 'upsert') =>
  preflightEmployeeImport(clientId, file, mode, false, false, true)
export const startEmployeeImport = (clientId: number, file: File, mode: 'insert' | 'update' | 'upsert' = 'upsert', reviewToken = '', decisions: EmployeeImportDecision[] = [], forceSalaryAssignment = false, removeTestPayroll = false) => {
  const body = new FormData()
  body.append('clientId', String(clientId))
  body.append('mode', mode)
  body.append('file', file)
  if (reviewToken) body.append('reviewToken', reviewToken)
  if (removeTestPayroll) body.append('removeTestPayroll', 'true')
  if (forceSalaryAssignment) body.append('forceSalaryAssignment', 'true')
  if (decisions.length) body.append('decisionsJson', JSON.stringify(decisions))
  return postForm<BulkImportStatus>('/api/employees/import-jobs', body, { jobId: '', state: 'Failed', totalRows: 0, completedRows: 0, inserted: 0, updated: 0, errors: [] }, {
    toast: false, loader: false, timeoutMs: employeeImportTimeoutMs,
    timeoutMessage: 'The import may have started. Check Notifications for its status before starting it again.'
  })
}
export const getEmployeeImportJob = (jobId: string) => getJson<BulkImportStatus>(`/api/employees/import-jobs/${jobId}`, { jobId, state: 'Failed', totalRows: 0, completedRows: 0, inserted: 0, updated: 0, errors: ['Import job not found.'] })
