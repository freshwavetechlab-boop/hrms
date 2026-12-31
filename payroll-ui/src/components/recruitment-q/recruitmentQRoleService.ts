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
  responsibilities?: string[]
  passScore: number
  rejectScore: number
  skills?: string[]
  preferredSkills?: string[]
  skillsReviewed?: boolean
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

export const getRoleSkillOptions = (clientId: number, title: string, description: string, signal: AbortSignal) =>
  postJson(`${path}/skill-options?clientId=${clientId}`, { title, description }, [] as string[], { ...options, signal })

export const suggestRecruitmentQRole = (clientId: number, brief: string, signal: AbortSignal, atsOnly = false, roleTitle?: string) =>
  postJson(`${path}/suggest?clientId=${clientId}`, { brief, atsOnly, roleTitle }, null as RoleSuggestion | null, {
    ...options, signal, timeoutMs: 670_000, timeoutMessage: 'FrevoPilot timed out. Your brief is still here. Retry or fill the card manually.',
  })

export const createRecruitmentQRole = (role: RecruitmentQRoleRequest, publication?: RolePublication) =>
  publication
    ? postJson(`${path}/guided?clientId=${role.clientId}`, { role, publication }, null as RecruitmentQRoleResult | null, options)
    : postJson(`${path}?clientId=${role.clientId}`, role, null as RecruitmentQRoleResult | null, options)

export const publishRecruitmentQRole = (clientId: number, requisitionId: number, publication?: RolePublication) =>
  publication
    ? postJson(`${path}/${requisitionId}/launch?clientId=${clientId}`, publication, null as RecruitmentQRoleResult | null, options)
    : postJson(`${path}/${requisitionId}/publish?clientId=${clientId}`, {}, null as RecruitmentQRoleResult | null, options)
