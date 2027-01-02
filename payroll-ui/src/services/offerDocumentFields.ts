import { getJsonResult } from './apiClient'
import type { DocumentInput } from './recruitmentDocumentService'

export type OfferDocumentScope = { clientId: number; applicationId: number; offerId: number; templateId?: number }
export type OfferDocumentFields = OfferDocumentScope & {
  templateId: number
  templateName: string
  offerNumber: string
  candidateName: string
  positionTitle: string
  offeredCtc: number
  currency: string
  proposedJoiningDate: string | null
  expiryDate: string | null
  remarks: string
  offerLetterAttachmentPublicId: string | null
  fields: DocumentInput[]
  values: Record<string, string>
  revision: string
  issues: string[]
  unavailableReason?: string | null
}

export function getOfferDocumentFields(scope: OfferDocumentScope, signal?: AbortSignal) {
  const params = new URLSearchParams({
    clientId: String(scope.clientId), applicationId: String(scope.applicationId), offerId: String(scope.offerId),
  })
  if (scope.templateId) params.set('templateId', String(scope.templateId))
  return getJsonResult<OfferDocumentFields | null>(`/api/recruitment/quick/offers/document-fields?${params}`, null,
    { signal, cache: 'no-store', toast: false, loader: false })
}
