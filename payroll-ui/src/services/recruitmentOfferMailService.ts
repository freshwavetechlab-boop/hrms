import { apiRequest, getJsonResult, postJson } from './apiClient'
import type { BulkMailJob } from '../components/BulkMailProgress'
import type { EmployeeCommunicationDraft, EmployeeConversationDetail, EmployeeConversationMessage } from '../types/employeeCommunication'
import type { MailRecipientSuggestion } from '../types/mailWorkspace'

export type OfferMailCompose = { cc: string[]; bcc: string[]; subject?: string | null; body?: string | null; draftId?: number | null }
export type OfferMailComposeDefaults = { subject: string; body: string; templates: { id: number; name: string; subject: string; body: string }[] }
export type OfferMailConversationMessage = EmployeeConversationMessage & { fromAddress?: string; toAddresses?: string[]; ccAddresses?: string[]; bccAddresses?: string[]; releasedOffer?: { releaseId: number; rosterId: number; fileName: string; fileSizeBytes: number } | null }
export type OfferMailConversation = Omit<EmployeeConversationDetail, 'employeeId' | 'messages'> & { employeeId: number | null; candidateId?: number | null; rosterId?: number | null; offerId?: number | null; messages: OfferMailConversationMessage[] }

export type OfferMailItem = { rosterId: number; workLocationId: number | null; candidateCode: string; candidateName: string; email: string; releaseId: number | null; queueId: number | null; conversationId?: number | null; status: string; message: string; sentCopyStatus: string; deliveryStatus: string; revision?: string; needsRelease?: boolean }
export type OfferMailReleaseOptions = { releaseBeforeSend: boolean; applySignature: boolean; sendUpdated?: boolean; resend?: boolean }
export type OfferMailJob = BulkMailJob & { clientId: number; clientName: string; createdBy: string; dismissedAtUtc: string | null; items: OfferMailItem[] }
export type DocumentNumberMode = 'Hidden' | 'Optional' | 'Required'
export type DocumentInputType = 'Text' | 'Number' | 'Date'
export type DocumentSettingsChange = { fieldConfigurationId: number; fileMode?: DocumentNumberMode; documentNumberMode?: DocumentNumberMode; documentInputType?: DocumentInputType }
export type OfferDocumentRequestField = { fieldConfigurationId: number; label: string; isRequired: boolean; defaultRequired?: boolean; defaultSelected?: boolean; documentNumberLabel?: string; defaultDocumentNumberMode?: DocumentNumberMode; clientNumberRule?: boolean; clientFileMode?: DocumentNumberMode | null; documentInputType?: DocumentInputType }
export type OfferDocumentRequestSelection = { fieldConfigurationId: number; required: boolean; documentNumberMode?: DocumentNumberMode }
export type NewOfferDocument = { attachmentName: string; fieldName: string; required: boolean }
const root = '/api/recruitment/document-roster'
export const getOfferMailRecipients = (clientId: number, search: string, limit = 25) => getJsonResult<{ items: MailRecipientSuggestion[] }>(`${root}/mail-recipients?${new URLSearchParams({ clientId: String(clientId), search, limit: String(limit) })}`, { items: [] }, { toast: false, loader: false })
export const getOfferDocumentRequestFields = (clientId: number) => getJsonResult<{ items: OfferDocumentRequestField[] }>(`${root}/document-request-fields?clientId=${clientId}`, { items: [] }, { toast: false, loader: false })
export const saveDocumentNumberSettings = (clientId: number, changes: DocumentSettingsChange[]) =>
  postJson(`${root}/document-number-settings?clientId=${clientId}`, changes, { saved: false }, { toast: false, loader: false })
export const createOfferDocumentRequestField = (clientId: number, document: NewOfferDocument) => postJson(`${root}/document-request-fields?clientId=${clientId}`, document, null as OfferDocumentRequestField | null, { toast: false, loader: false })
export const previewOfferMail = (clientId: number, ids: number[], retryFailed = false, release?: OfferMailReleaseOptions) => postJson(`${root}/mail-preview?clientId=${clientId}`, { ids, retryFailed, ...release }, { items: [] as OfferMailItem[] }, { toast: false, loader: false, timeoutMs: 120000 })
export const sendOfferMail = (clientId: number, ids: number[], requestId: string, items: OfferMailItem[], retryFailed = false, documentRequests: OfferDocumentRequestSelection[] = [], compose?: OfferMailCompose | null, release?: OfferMailReleaseOptions) => postJson(`${root}/mail-jobs?clientId=${clientId}`, { ids, requestId, retryFailed, ...(release?.resend ? {} : { documentRequests }), ...(compose ? { compose } : {}), ...release, ...(release?.releaseBeforeSend ? { revisions: Object.fromEntries(items.map(item => [String(item.rosterId), item.revision || ''])) } : {}), releaseIds: Object.fromEntries(items.map(item => [String(item.rosterId), item.releaseId || 0])) }, null as OfferMailJob | null, { toast: false, loader: false, timeoutMs: 120000 })
export const getOfferMailCompose = (clientId: number) => getJsonResult<OfferMailComposeDefaults>(`${root}/mail-compose?clientId=${clientId}`, { subject: '', body: '', templates: [] }, { toast: false, loader: false })
export const createOfferMailDraft = (clientId: number) => postJson(`${root}/mail-drafts?clientId=${clientId}`, {}, null as (EmployeeCommunicationDraft & { attachmentFieldConfigurationId?: number }) | null, { toast: false, loader: false })
const conversationRoot = (sourceId: number, sourceType: 'Roster' | 'Offer') => sourceType === 'Offer' ? `/api/recruitment/offers/${sourceId}` : `${root}/rows/${sourceId}`
export const getOfferMailConversation = (clientId: number, sourceId: number, sourceType: 'Roster' | 'Offer' = 'Roster') => getJsonResult<OfferMailConversation | null>(`${conversationRoot(sourceId, sourceType)}/conversation?clientId=${clientId}`, null, { toast: false, loader: false })
export const replyToOfferMailConversation = (clientId: number, sourceId: number, compose: OfferMailCompose, idempotencyKey: string, sourceType: 'Roster' | 'Offer' = 'Roster') => postJson(`${conversationRoot(sourceId, sourceType)}/conversation/reply?clientId=${clientId}`, { ...compose, idempotencyKey }, null as OfferMailConversation | null, { toast: false, loader: false, timeoutMs: 120000 })
export async function openReleasedOfferPdf(clientId: number, rosterId: number, releaseId: number) {
  const response = await apiRequest(`${root}/rows/${rosterId}/released-pdf?clientId=${clientId}&releaseId=${releaseId}`, { toast: false, loader: false })
  if (!response.ok) { const body = await response.json().catch(() => ({})); throw new Error(body.error || 'Unable to open the released offer PDF.') }
  const url = URL.createObjectURL(await response.blob())
  window.open(url, '_blank', 'noopener,noreferrer')
  window.setTimeout(() => URL.revokeObjectURL(url), 120000)
}
export const getOfferMailJobs = (clientId?: number) => getJsonResult<{ items: OfferMailJob[] }>(`${root}/mail-jobs${clientId ? `?clientId=${clientId}` : ''}`, { items: [] }, { toast: false, loader: false })
export const dismissOfferMailJob = (clientId: number, id: string) => postJson(`${root}/mail-jobs/${encodeURIComponent(id)}/dismiss?clientId=${clientId}`, {}, { ok: false }, { toast: false, loader: false })
export const validOfferMailJobs = (items: unknown): items is OfferMailJob[] => Array.isArray(items) && items.every(job => job && typeof job.id === 'string' && Number.isSafeInteger(job.clientId) && job.clientId > 0 && typeof job.clientName === 'string' && typeof job.isComplete === 'boolean' && Number.isInteger(job.total) && job.total >= 0 && Number.isInteger(job.percentComplete) && job.percentComplete >= 0 && job.percentComplete <= 100 && Array.isArray(job.items))
