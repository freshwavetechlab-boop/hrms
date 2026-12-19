import { apiUrl } from './apiClient'
import { readHttpErrorText } from '../utils/httpErrorMessage'
import type { PublicCandidateActionContext, PublicFormValue } from '../types/recruitmentOrchestration'
import type { JoiningHeaders } from './joiningOfferService'

export type CandidateDocumentRequirement = {
  submittedFiles?: { publicId: string; fileName: string; size: number }[]
  documentNumber?: string | null
  bankIfsc?: string | null
  id: string
  label: string
  required: boolean
  minimumFileCount: number
  maximumFileCount: number
  maximumFileSizeBytes: number
  allowedExtensions: string[]
  requiresDocumentNumber: boolean
  collectsDocumentNumber?: boolean
  documentNumberLabel?: string | null
  documentInputType?: 'Text' | 'Number' | 'Date'
  requiresBankIfsc?: boolean
  collectsBankIfsc?: boolean
  requiresIssueDate: boolean
  requiresExpiryDate: boolean
}
export type CandidateDocumentRequest = {
  acceptedAtUtc?: string | null
  status: 'Open' | 'Completed' | 'Expired' | 'Unavailable'
  message: string
  expiresAtUtc?: string | null
  candidateName?: string | null
  candidateEmail?: string | null
  positionTitle?: string | null
  collectDateOfBirth?: boolean
  offerReview?: PublicCandidateActionContext | null
  documents: CandidateDocumentRequirement[]
}
export type CandidateDocumentSubmission = { status: 'Completed'; alreadySubmitted: boolean; message: string; offerAccepted?: boolean; acceptedAtUtc?: string | null }
export type CandidateDocumentMetadata = { id: string; documentNumber: string; previousDocumentNumber?: string; issueDate?: string; expiryDate?: string; bankIfsc?: string }
export type CandidateDocumentResult<T> = { ok: boolean; data: T | null; error: string; status: number }
const root = '/api/public/recruitment/document-requests'

async function request<T>(token: string, init: RequestInit, signal?: AbortSignal): Promise<CandidateDocumentResult<T>> {
  const timeout = new AbortController()
  const timer = window.setTimeout(() => timeout.abort(), init.method === 'POST' ? 180000 : 30000)
  try {
    // This external page must work independently of any HRMS login or selected client.
    const response = await fetch(apiUrl(`${root}/${encodeURIComponent(token)}`), {
      ...init, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
      signal: signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal,
      headers: { Accept: 'application/json', ...init.headers },
    })
    const text = await response.text()
    let body: T | null = null
    try { body = text ? JSON.parse(text) as T : null } catch { /* Keep a non-JSON proxy response out of the external page. */ }
    return response.ok
      ? { ok: true, data: body as T | null, error: '', status: response.status }
      : { ok: false, data: null, error: readHttpErrorText(text, response.status, false, 'We could not complete this request. Please try again.'), status: response.status }
  } catch (error) {
    return { ok: false, data: null, error: error instanceof DOMException && error.name === 'AbortError'
      ? 'The request timed out. Your selected files are still available. Please try again.'
      : 'We could not connect. Check your connection and try again.', status: 0 }
  } finally { window.clearTimeout(timer) }
}

export const getCandidateDocumentRequest = (token: string, signal?: AbortSignal, headers?: JoiningHeaders) =>
  request<CandidateDocumentRequest>(token, { method: 'GET', headers }, signal)

export async function readSubmittedDocument(id: string, headers: JoiningHeaders, signal: AbortSignal, onExpired?: () => void) {
  const response = await fetch(apiUrl('/api/public/recruitment/joining/files/' + encodeURIComponent(id)), {
    headers, signal, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
  })
  if (response.status === 401) onExpired?.()
  if (!response.ok) throw new Error('Document unavailable')
  return response.blob()
}

export function candidateDocumentForm(email: string, documents: CandidateDocumentMetadata[], files: Record<string, File[]>, dateOfBirth?: string, acceptOffer = false, offerValues: PublicFormValue[] = []) {
  const form = new FormData()
  form.append('email', email.trim())
  form.append('metadata', JSON.stringify({ documents, dateOfBirth: dateOfBirth || undefined, ...(acceptOffer && { acceptOffer, offerValues }) }))
  for (const [id, selected] of Object.entries(files)) for (const file of selected) form.append(`files-${id}`, file, file.name)
  return form
}

export function submitCandidateDocuments(token: string, email: string, documents: CandidateDocumentMetadata[], files: Record<string, File[]>, dateOfBirth?: string, acceptOffer = false, offerValues: PublicFormValue[] = [], headers?: JoiningHeaders) {
  const form = candidateDocumentForm(email, documents, files, dateOfBirth, acceptOffer, offerValues)
  return request<CandidateDocumentSubmission>(token, { method: 'POST', body: form, headers })
}
