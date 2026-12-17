import type { RecruitmentOffer } from '../types/payroll'
import type { RecruitmentJoiningCandidate } from '../services/recruitmentJoiningService'
import type { DocumentRosterRow, RosterOfferPay } from '../services/recruitmentDocumentService'

export type OfferListRecord = Omit<RecruitmentOffer, 'id'> & {
  id: string; sourceType: 'Offer' | 'Roster'; sourceId: number
  nativeOffer?: RecruitmentOffer
  rosterOffer?: DocumentRosterRow
  releasedOfferPay?: RosterOfferPay | null
  sentOfferPay?: RosterOfferPay | null
}

// Only issued letters have a current server-side version. Drafts and sent-mail
// history have their own preview paths and must never replace this result.
const issuedStatuses = new Set(['Pending Candidate', 'Released', 'Accepted', 'Negotiation', 'Expired', 'Rejected'])
export function issuedOfferPdfPath(row: RecruitmentOffer | DocumentRosterRow) {
  if ('status' in row) {
    if (!issuedStatuses.has(row.status) || !(row.offerLetterAttachmentPublicId || row.finalOfferLetterAttachmentPublicId || row.previousFinalOfferLetterAttachmentPublicId)) return
    return `/api/recruitment/offers/current/Offer/${row.id}/pdf?clientId=${row.clientId}` as const
  }
  if (row.releasedAt || row.lastSentOfferReleaseId)
    return `/api/recruitment/offers/current/Roster/${row.id}/pdf?clientId=${row.clientId}` as const
}

// Keep the two ID namespaces separate. A roster release is not a pipeline
// offer and must never be submitted to a native offer mutation endpoint.
export function allRecruitmentOffers(offers: RecruitmentOffer[], joining: RecruitmentJoiningCandidate[], clientId: number, roster: DocumentRosterRow[] = []): OfferListRecord[] {
  const rows = new Map<string, OfferListRecord>()
  for (const offer of offers) {
    if (!Number.isSafeInteger(offer.id) || offer.id <= 0 || clientId && offer.clientId !== clientId) continue
    const id = `offer:${offer.id}`
    rows.set(id, { ...offer, id, sourceType: 'Offer', sourceId: offer.id, nativeOffer: offer })
  }
  for (const row of joining) {
    const sourceId = row.rosterRowId || row.sourceId
    if (row.sourceType !== 'Roster' || !Number.isSafeInteger(sourceId) || sourceId <= 0 || clientId && row.clientId !== clientId) continue
    const id = `roster:${sourceId}`
    rows.set(id, {
      id, sourceType: 'Roster', sourceId, offerNumber: row.offerNumber || `Roster #${sourceId}`,
      applicationId: row.applicationId, candidateId: row.candidateId, candidateName: row.candidateName, positionTitle: row.positionTitle,
      clientId: row.clientId, offeredCtc: row.offeredCtc, currency: row.currency,
      releasedOfferPay: row.releasedOfferPay,
      proposedJoiningDate: row.proposedJoiningDate, status: row.offerStatus, offerTemplateName: '',
      budgetBasis: '', approvedBudgetAmount: 0, budgetExposureAmount: 0, maximumVariancePercent: 0,
      variancePercent: 0, varianceExceeded: false, approvalPolicy: '', candidateResponseValidityDays: 0,
      remarks: row.issue,
    })
  }
  for (const row of roster) {
    if (!Number.isSafeInteger(row.id) || row.id <= 0 || row.clientId !== clientId) continue
    const id = `roster:${row.id}`
    const joined = rows.get(id)
    rows.set(id, {
      id, sourceType: 'Roster', sourceId: row.id, rosterOffer: row,
      offerNumber: row.offerNumber || joined?.offerNumber || `Roster #${row.id}`,
      applicationId: joined?.applicationId ?? 0, candidateId: row.candidateId,
      candidateName: row.candidateName, positionTitle: row.values.positionTitle || joined?.positionTitle || '',
      clientId: row.clientId, offeredCtc: joined?.offeredCtc ?? 0, currency: joined?.currency || 'INR',
      releasedOfferPay: row.releasedOfferPay ?? joined?.releasedOfferPay, sentOfferPay: row.sentOfferPay,
      proposedJoiningDate: row.values.joiningDate || joined?.proposedJoiningDate || '',
      status: joined?.status || (row.releasedAt ? 'Released' : 'Draft'), offerTemplateName: row.templateName,
      budgetBasis: '', approvedBudgetAmount: 0, budgetExposureAmount: 0, maximumVariancePercent: 0,
      variancePercent: 0, varianceExceeded: false, approvalPolicy: '', candidateResponseValidityDays: 0,
      remarks: joined?.remarks || '',
    })
  }
  return [...rows.values()]
}
