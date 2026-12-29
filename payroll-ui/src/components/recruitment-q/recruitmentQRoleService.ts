import { postJson } from '../../services/apiClient'
import type { RecruitmentRequisition } from '../../types/payroll'
import type { RecruitmentJobPosting } from '../../types/recruitmentOrchestration'
import type { RolePublication, RoleSuggestion } from './roleGuide'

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

export const suggestRecruitmentQRole = (clientId: number, brief: string, signal: AbortSignal) =>
  postJson(`${path}/suggest?clientId=${clientId}`, { brief }, null as RoleSuggestion | null, { ...options, timeoutMs: 60_000, signal })

export const createRecruitmentQRole = (role: RecruitmentQRoleRequest, publication: RolePublication) =>
  postJson(`${path}/guided?clientId=${role.clientId}`, { role, publication }, null as RecruitmentQRoleResult | null, options)

export const publishRecruitmentQRole = (clientId: number, requisitionId: number, publication: RolePublication) =>
  postJson(`${path}/${requisitionId}/launch?clientId=${clientId}`, publication, null as RecruitmentQRoleResult | null, options)
