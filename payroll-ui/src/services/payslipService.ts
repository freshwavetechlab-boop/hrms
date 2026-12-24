import { apiRequest, getJsonResult, postJson, readError, type ApiOptions, type ApiResult } from './apiClient'
import type { PayRun, PayslipTemplate } from '../types/payroll'

export type PayslipDocument = { payRunId: number; payPeriod: string; employeeCode: string; fileName: string; html: string; pdfPreferred?: boolean }
export type LocationPayslip = {
  employeeId: number; employeeCode: string; employeeName: string; partKey: string
  workLocationId: number; workLocationName: string; grossPay: number; totalDeductions: number; netPay: number
  presentDays: number | null; payableDays: number
}
export type LocationPayslipIssue = Pick<LocationPayslip, 'employeeId' | 'employeeCode' | 'employeeName'> & {
  locations: (Pick<LocationPayslip, 'workLocationId' | 'workLocationName'> & { selectable?: boolean })[]
  masterLocationId: number; masterLocationName: string; version?: string | null
}
export type LocationPayslipReview = { slips: LocationPayslip[]; issues: LocationPayslipIssue[] }
export type PayslipDeliveryItem = { employeeId: number; employeeCode: string; email?: string; queueId?: number; reason?: string; status: 'Queued' | 'Already queued' | 'Excluded'; message: string }
export type PayslipDeliveryResult = { items: PayslipDeliveryItem[]; queuedCount: number; alreadyQueuedCount: number; excludedCount: number }
export const getRegisterPayRun = (payRunId: number, options: ApiOptions = {}) => getJsonResult<PayRun | null>('/api/pay-runs/' + payRunId, null, { loader: false, toast: false, ...options })

export const getRegisterPayslip = (payRunId: number, employeeId: number, options: ApiOptions = {}) => getJsonResult<PayslipDocument | null>(`/api/pay-runs/${payRunId}/payslips/${employeeId}`, null, { loader: false, ...options })
export const getLocationPayslips = (payRunId: number, options: ApiOptions = {}) =>
  getJsonResult<LocationPayslipReview | LocationPayslip[]>(`/api/pay-runs/${payRunId}/location-payslips?summaryOnly=true&includeIssues=true`, [], { loader: false, toast: false, timeoutMs: 120000, ...options })
export type PayslipLocationChoice = { employeeId: number; workLocationId: number; version: string }
type SavedPayslipLocations = { payRunId: number; clientId: number; payPeriod: string; savedCount: number; masterChanges: number }
export function savePayslipLocations(run: Pick<PayRun, 'id' | 'clientId' | 'payPeriod'>, rows: PayslipLocationChoice[]) {
  return postJson(`/api/pay-runs/${run.id}/location-payslips/references`,
    { clientId: run.clientId, payPeriod: run.payPeriod, confirmed: true, rows },
    null as SavedPayslipLocations | null, { loader: false, toast: false, timeoutMs: 120000 })
}
export const sendRegisterPayslips = (payRunId: number, employeeIds: number[]) => postJson(`/api/pay-runs/${payRunId}/payslips/send`, { employeeIds }, { items: [], queuedCount: 0, alreadyQueuedCount: 0, excludedCount: 0 } as PayslipDeliveryResult, { loader: false, toast: false, timeoutMs: 120000 })

export type PayslipEmailStatus = { employeeId: number; employeeCode: string; email: string; lastRecipient: string; status: string; sentCopyStatus: string; sentAtUtc?: string; canSend: boolean; canResend: boolean; message: string }
export type PayslipMailJob = import('../components/BulkMailProgress').BulkMailJob & { clientId: number; payRunId: number; month: string; resend: boolean }
export type PayslipMailOverview = { clientId: number; payRunId: number; items: PayslipEmailStatus[]; jobs: PayslipMailJob[] }
export type PayslipMailJobRequest = { requestId: string; employeeIds: number[]; resend: boolean; acknowledgeResend: boolean }
export type PayslipMailJobSubmission = { job: PayslipMailJob; items: PayslipDeliveryItem[] }
export const getRegisterPayslipMail = (payRunId: number) => getJsonResult<PayslipMailOverview | null>(`/api/pay-runs/${payRunId}/payslips/mail-status`, null, { loader: false, toast: false })
export const queueRegisterPayslipMail = (payRunId: number, request: PayslipMailJobRequest) => postJson<PayslipMailJobRequest, PayslipMailJobSubmission | null>(`/api/pay-runs/${payRunId}/payslips/send-job`, request, null, { loader: false, toast: false, timeoutMs: 120000 })

export type PayslipDesignKind = 'info' | 'earning' | 'deduction' | 'employer'
export type PayslipDesignField = { sourceColumn: number; label: string; kind: PayslipDesignKind; nativeCode: string; infoToken: string; visible: boolean }
export type PayslipDesignTemplate = { id: number; clientId: number; name: string; theme: 'Excel Payslip'; showLogo: boolean; showClient: boolean; showYtd: boolean; showBank: boolean; note: string; active: boolean }
type PayslipPresentation = Omit<PayslipTemplate, 'clientId' | 'sharedTemplate'> & { clientId: number }
export const savePayslipPresentation = (template: PayslipPresentation) =>
  postJson<PayslipPresentation, PayslipPresentation | null>('/api/payslip-designs/presentation', template, null, { toast: false, loader: false })
export type PayslipDeletionPreview = {
  id: number; clientId: number; name: string; active: boolean; canDelete: boolean
  hasMappings: boolean; mappingCount: number; impact: string[]; blockers: string[]; previewToken: string
}
export const previewPayslipDeletion = (id: number, clientId: number, signal: AbortSignal) =>
  postJson<{ clientId: number }, PayslipDeletionPreview | null>(`/api/payslip-designs/${id}/delete-preview`, { clientId }, null, { toast: false, loader: false, signal })
export const deletePayslipDesign = (id: number, clientId: number, previewToken: string, removeMappings: boolean) =>
  postJson(`/api/payslip-designs/${id}/hard-delete`, { clientId, previewToken, removeMappings }, { deleted: false }, { toast: false, loader: false })
export type PayslipDesignSource = { id: string; month: string; name: string }
export type PayslipDesignCode = { code: string; name: string; category: string }
export type PayslipDesignSourceKind = 'ExcelSource' | 'CorePayroll'
export type SalaryTemplatePayslipDependency = {
  templateId: number
  name: string
  profileHash: string
  hasApprovedPayroll: boolean
  canRemoveField: boolean
  fields: { sourceColumn: number; label: string; code: string; replacements: string[] }[]
}
export type PayslipDesignCatalog = { clientId: number; sourceBatchId: string; sourceHash: string; sourceKind?: PayslipDesignSourceKind; simpleLayout: boolean; keepMappedZeroRows?: boolean; fields: PayslipDesignField[]; nativeCodes: PayslipDesignCode[]; infoTokens: string[]; supportsPayrollMonthScope?: boolean }
export type SavedPayslipDesign = { template: PayslipDesignTemplate; sourceBatchId: string; sourceHash: string; sourceKind?: PayslipDesignSourceKind; simpleLayout?: boolean; keepMappedZeroRows?: boolean; profileHash: string; amountDecimalPlaces: 0 | 2; payPeriods?: string[] | null; fields: PayslipDesignField[] }
export type SavePayslipDesignRequest = { requestId: string; template: PayslipDesignTemplate; sourceBatchId: string; sourceHash: string; sourceKind?: PayslipDesignSourceKind; simpleLayout?: boolean; keepMappedZeroRows?: boolean; existingProfileHash?: string; amountDecimalPlaces: 0 | 2; payPeriods?: string[] | null; allPayPeriods?: boolean; protectApprovedPresentation?: boolean; fields: PayslipDesignField[]; reviewed: boolean }
export type PayslipPdf = { blob: Blob; fileName: string }

export const getPayslipDesignSources = (clientId: number, options: ApiOptions = {}) => getJsonResult<PayslipDesignSource[]>(`/api/payslip-designs/sources?clientId=${clientId}`, [], { toast: false, loader: false, ...options })
export const getCorePayslipDesign = (clientId: number, options: ApiOptions = {}) => postJson<{ clientId: number }, PayslipDesignCatalog | null>('/api/payslip-designs/core-preview', { clientId }, null, { toast: false, loader: false, ...options })
export const getPayslipDesign = (clientId: number, templateId: number, options: ApiOptions = {}) => getJsonResult<SavedPayslipDesign | null>(`/api/payslip-designs/${templateId}?clientId=${clientId}`, null, { toast: false, loader: false, ...options })
export const getCopiedPayslipDesign = (clientId: number, sourceClientId: number, sourceTemplateId: number, sourceProfileHash: string, options: ApiOptions = {}) => postJson<{ clientId: number; sourceClientId: number; sourceTemplateId: number; sourceProfileHash: string }, PayslipDesignCatalog | null>('/api/payslip-designs/copy-preview', { clientId, sourceClientId, sourceTemplateId, sourceProfileHash }, null, { toast: false, loader: false, timeoutMs: 120000, ...options })
export const previewPayslipDesign = (clientId: number, sourceBatchId: string, options: ApiOptions = {}) => postJson<{ clientId: number; sourceBatchId: string }, PayslipDesignCatalog | null>('/api/payslip-designs/preview', { clientId, sourceBatchId }, null, { toast: false, loader: false, timeoutMs: 120000, ...options })
export const savePayslipDesign = (request: SavePayslipDesignRequest, options: ApiOptions = {}) => postJson<SavePayslipDesignRequest, PayslipDesignTemplate | null>('/api/payslip-designs/save', request, null, { toast: false, loader: false, timeoutMs: 120000, ...options })

export async function getRegisterPayslipPdf(payRunId: number, employeeId: number, options: ApiOptions = {}): Promise<ApiResult<PayslipPdf | null>> {
  return requestPayslipPdf('/api/pay-runs/' + payRunId + '/payslips/' + employeeId + '/pdf', options, 'payslip-' + payRunId + '-' + employeeId + '.pdf')
}
export function getLocationPayslipPdf(payRunId: number, selection: Pick<LocationPayslip, 'employeeId' | 'partKey' | 'workLocationId'>, options: ApiOptions = {}) {
  const query = new URLSearchParams({ employeeId: String(selection.employeeId), partKey: selection.partKey, workLocationId: String(selection.workLocationId) })
  return requestPayslipPdf(`/api/pay-runs/${payRunId}/location-payslips/part-pdf?${query}`, options, `payslip-${payRunId}-${selection.employeeId}.pdf`)
}
export function getLocationPayslipsPdf(payRunId: number, workLocationId: number, options: ApiOptions = {}) {
  return requestPayslipPdf(`/api/pay-runs/${payRunId}/location-payslips/pdf?workLocationId=${workLocationId}`, options, `payroll-${payRunId}-location-${workLocationId || 'all'}.pdf`)
}
export async function previewPayslipDesignPdf(request: SavePayslipDesignRequest, options: ApiOptions = {}): Promise<ApiResult<PayslipPdf | null>> {
  return requestPayslipPdf('/api/payslip-designs/preview-pdf', { ...options, method: 'POST', body: JSON.stringify({ ...request, reviewed: false }) }, 'payslip-design-sample.pdf')
}
export function previewStandardPayslipPdf(template: PayslipPresentation, options: ApiOptions = {}) {
  return requestPayslipPdf('/api/payslip-designs/preview-pdf', { ...options, method: 'POST', body: JSON.stringify({ template }) }, 'payslip-design-sample.pdf')
}
async function requestPayslipPdf(path: string, options: ApiOptions, fallbackFileName: string): Promise<ApiResult<PayslipPdf | null>> {
  try {
    const response = await apiRequest(path, { loader: false, toast: false, timeoutMs: 120000, ...options })
    if (!response.ok) return { ok: false, data: null, error: await readError(response), status: response.status }
    if (!response.headers.get('content-type')?.toLowerCase().includes('application/pdf')) return { ok: false, data: null, error: 'The API did not return a PDF. Refresh the page or update the API.', status: response.status }
    const blob = await response.blob()
    if (!blob.size) return { ok: false, data: null, error: 'The payslip PDF is empty.', status: response.status }
    const disposition = response.headers.get('content-disposition') || ''
    let name = /filename="?([^";]+)/i.exec(disposition)?.[1] || fallbackFileName
    const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1]
    if (encoded) { try { name = decodeURIComponent(encoded) } catch { /* Retain the safe fallback filename. */ } }
    name = Array.from(name.split(/[\\/]/).pop() || '').filter(character => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127).join('').slice(0, 180) || fallbackFileName
    if (!name.toLowerCase().endsWith('.pdf')) name += '.pdf'
    return { ok: true, data: { blob, fileName: name }, error: '', status: response.status }
  } catch (error) {
    return { ok: false, data: null, error: error instanceof Error ? error.message : 'Unable to load the payslip PDF.', status: 0 }
  }
}
