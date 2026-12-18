import { apiUrl } from './apiClient'
import type { CandidateDocumentResult } from './publicCandidateDocumentService'

const root = '/api/public/recruitment/joining'
export const joiningDocumentsUrl = import.meta.env.VITE_JOINING_DOCUMENTS_URL || 'https://gad-ess.frevo.co.in/joining-documents'

export type JoiningOfferChoice = { offerId: number; offerNumber: string; positionTitle: string }
export type JoiningSignIn = { sessionToken: string; offers: JoiningOfferChoice[] }
export type JoiningHeaders = { Authorization: string; 'X-Joining-Offer': string }

export async function joiningRequest<T>(path: string, init: RequestInit, credentials?: HeadersInit): Promise<CandidateDocumentResult<T>> {
  const headers = new Headers(credentials)
  headers.set('Accept', 'application/json')
  if (typeof init.body === 'string') headers.set('Content-Type', 'application/json')
  try {
    const signal = AbortSignal.timeout(45000)
    const response = await fetch(apiUrl(path), { ...init, headers, credentials: 'omit', cache: 'no-store',
      referrerPolicy: 'no-referrer', signal: init.signal ? AbortSignal.any([signal, init.signal]) : signal })
    const body = await response.json().catch(() => null)
    return { ok: response.ok, data: response.ok ? body : null, error: response.ok ? '' : body?.error || 'Please try again.', status: response.status }
  } catch {
    return { ok: false, data: null, error: 'Could not connect. Please try again.', status: 0 }
  }
}

export const requestJoiningCode = (email: string, legacyLinkHash: string | null) =>
  joiningRequest<{ challengeToken: string }>(`${root}/request-code`, { method: 'POST', body: JSON.stringify({ email, legacyLinkHash }) })

export const verifyJoiningCode = (challengeToken: string, code: string) =>
  joiningRequest<JoiningSignIn>(`${root}/verify-code`, { method: 'POST', body: JSON.stringify({ challengeToken, code }) })

export const signOutJoining = (sessionToken: string) =>
  joiningRequest(`${root}/sign-out`, { method: 'POST' }, { Authorization: `Bearer ${sessionToken}` })

export async function joiningDigest(value: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function redirectToJoiningDocuments(legacyToken: string) {
  const url = new URL(joiningDocumentsUrl)
  url.searchParams.set('offer', await joiningDigest(legacyToken))
  window.location.replace(url.toString())
}
