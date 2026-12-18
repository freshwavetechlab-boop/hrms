import { getJsonResult, postJson, type ApiOptions } from './apiClient'
import type { RosterOfferPay } from './recruitmentDocumentService'

export type RecruitmentJoiningSelection = { clientId: number; offerIds: number[]; rosterRowIds?: number[]; importReleasedForEss?: boolean }
export type RecruitmentJoiningCandidate = {
  documentsSubmittedAtUtc?: string | null
  acceptedAtUtc?: string | null
  offerNumber?: string
  sourceType: 'Offer' | 'Roster'; sourceId: number; rowKey: string; rosterRowId?: number | null; releaseId?: number | null; acceptanceRecorded: boolean
  offerId: number; applicationId: number; candidateId: number; candidateCode: string; candidateName: string
  clientId: number; clientName: string; positionTitle: string; jobLocation: string; proposedJoiningDate: string
  offeredCtc: number; currency: string; offerStatus: string; employeeId?: number | null; employeeCode?: string | null
  releasedOfferPay?: RosterOfferPay | null
  importStatus: 'Pending acceptance' | 'Ready' | 'Imported' | 'Review'; issue: string
  usesQuickDocuments?: boolean; documentVerificationStatus?: string
}
export type RecruitmentJoiningResultItem = {
  offerId: number; applicationId: number; candidateName: string; employeeId?: number | null; employeeCode?: string | null; message: string
  sourceType?: 'Offer' | 'Roster'; sourceId?: number; rowKey?: string; rosterRowId?: number | null
}
export type RecruitmentJoiningAcceptResult = {
  items: (RecruitmentJoiningResultItem & { status: 'Accepted' | 'Already accepted' | 'Review' })[]
  accepted: number; alreadyAccepted: number; review: number
}
export type RecruitmentJoiningImportResult = {
  items: (RecruitmentJoiningResultItem & { status: 'Imported' | 'Already imported' | 'Review' })[]
  imported: number; alreadyImported: number; review: number
}

export const getRecruitmentJoiningCandidates = (clientId: number, importReleasedForEss = false, options?: Pick<ApiOptions, 'signal' | 'timeoutMessage'>) =>
  getJsonResult<RecruitmentJoiningCandidate[]>(`/api/recruitment/joining-candidates?clientId=${clientId}${importReleasedForEss ? '&importReleasedForEss=true' : ''}`,
    [], { ...options, toast: false, loader: false })
export const acceptRecruitmentJoiningOffers = (selection: RecruitmentJoiningSelection) => postJson(
  '/api/recruitment/offers/accept-selected', selection, null as RecruitmentJoiningAcceptResult | null, { toast: false, loader: false, timeoutMs: 180000 })
export const importRecruitmentJoiningCandidates = (selection: RecruitmentJoiningSelection) => postJson(
  '/api/recruitment/joining-candidates/import', selection, null as RecruitmentJoiningImportResult | null, { toast: false, loader: false, timeoutMs: 180000 })
