import { postJson } from '../../services/apiClient'
import type { RecruitmentRequisition } from '../../types/payroll'
import type { RecruitmentJobPosting } from '../../types/recruitmentOrchestration'

export type RecruitmentQRoleRequest = {
  clientId: number
  requestKey: string
  title: string
  department: string
  location: string
  workLocationId?: number
  workOrderId?: number
  openings: number
  experienceMin: number
  experienceMax: number
  salaryMin: number
  salaryMax: number
  priority: string
  requesterUserId: number
  notes?: string
  description: string
  passScore: number
  rejectScore: number
  skills?: string[]
  preferredSkills?: string[]
  qualification?: string
  certifications?: string
  employmentType?: string
  sourceDocumentName?: string
}

export type RecruitmentQRoleResult = {
  requisition: RecruitmentRequisition
  job?: RecruitmentJobPosting | null
  error?: string
}

const path = '/api/recruitment/quick/roles'
const options = { toast: false, loader: false, timeoutMs: 120_000 }

export const createRecruitmentQRole = (request: RecruitmentQRoleRequest) =>
  postJson(`${path}?clientId=${request.clientId}`, request, null as RecruitmentQRoleResult | null, options)

export const publishRecruitmentQRole = (clientId: number, requisitionId: number) =>
  postJson(`${path}/${requisitionId}/publish?clientId=${clientId}`, {}, null as RecruitmentQRoleResult | null, options)
