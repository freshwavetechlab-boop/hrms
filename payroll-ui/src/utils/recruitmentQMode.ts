import type { AuthUser } from '../types/payroll'
import { hasRecruitmentPermission } from './requisitionAccess'

export const recruitmentQSections = [
  { key: 'home', label: 'Home', path: '/recruitment/dashboard', icon: 'dashboard' },
  { key: 'pipeline', label: 'Pipeline', path: '/recruitment/hiring-pipeline', icon: 'pipeline' },
  { key: 'needs', label: 'Hiring needs', path: '/recruitment/requisitions', icon: 'request' },
  { key: 'jobs', label: 'Jobs', path: '/recruitment/job-postings', icon: 'job' },
  { key: 'candidates', label: 'Candidates', path: '/recruitment/applications', icon: 'candidate' },
  { key: 'interviews', label: 'Interviews', path: '/recruitment/interviews', icon: 'onboarding' },
  { key: 'offers', label: 'Offers', path: '/recruitment/offers-and-pre-onboarding', icon: 'document' },
] as const

export type RecruitmentQSection = (typeof recruitmentQSections)[number]['key']
export type RecruitmentQPanel = 'profile' | 'tasks'
type RecruitmentQDestination = { applicationId?: number; newRole?: boolean }
export type RecruitmentQNavigation = (section: RecruitmentQSection, positionId?: number, jobPostingId?: number, destination?: RecruitmentQDestination) => void

export function permittedRecruitmentQSections(user?: AuthUser | null) {
  if (!user?.isActive || user.mustChangePassword) return []
  const has = (...permissions: string[]) => hasRecruitmentPermission(user, ...permissions)
  const canReadCandidates = has('recruitment.candidate.view', 'recruitment.interview.schedule', 'recruitment.offer.manage', 'recruitment.proposal.manage')
  const canReadHome = has('recruitment.rfr.view', 'recruitment.rfr.create', 'recruitment.position.view', 'recruitment.position.manage', 'recruitment.publish') || canReadCandidates
  const accessible: Record<RecruitmentQSection, boolean> = {
    home: canReadHome,
    needs: has('recruitment.rfr.view', 'recruitment.rfr.create'),
    jobs: has('recruitment.position.view', 'recruitment.position.manage', 'recruitment.publish'),
    candidates: canReadCandidates,
    pipeline: canReadCandidates,
    interviews: has('recruitment.interview.schedule', 'recruitment.interview.panel'),
    offers: has('recruitment.offer.manage', 'recruitment.offer.issue', 'recruitment.proposal.manage', 'recruitment.proposal.approve'),
  }
  return recruitmentQSections.filter(section => accessible[section.key])
}

// Classic administration and workflow links can point to the same paths with
// extra parameters. Keep those links in their original editors.
export function windowsRecruitmentSection(sections: readonly (typeof recruitmentQSections)[number][], path: string, query: URLSearchParams) {
  const supported = ['clientId', 'positionId', 'jobPostingId', 'applicationId', 'new', 'flow', 'panel']
  if ([...query.keys()].some(key => !supported.includes(key)) || (query.has('flow') && query.get('flow') !== 'candidates')) return
  return sections.find(section => section.path === path)
}

export function recruitmentQUrl(section: RecruitmentQSection, { clientId, positionId, jobPostingId, destination, embedded = false }: {
  clientId?: number; positionId?: number; jobPostingId?: number; destination?: RecruitmentQDestination; embedded?: boolean
} = {}) {
  const path = recruitmentQSections.find(item => item.key === section)?.path ?? '/recruitment/dashboard'
  const query = new URLSearchParams()
  if (!embedded) query.set('q', '1')
  if (clientId && clientId > 0) query.set('clientId', String(clientId))
  if (positionId && positionId > 0) query.set('positionId', String(positionId))
  if (jobPostingId && jobPostingId > 0) query.set('jobPostingId', String(jobPostingId))
  if (section === 'pipeline') query.set('flow', 'candidates')
  if (section === 'candidates' && destination?.applicationId) query.set('applicationId', String(destination.applicationId))
  if (section === 'jobs' && destination?.newRole) query.set('new', '1')
  return query.size ? `${path}?${query}` : path
}

export function recruitmentQPanelUrl(path: string, panel: RecruitmentQPanel, clientId: number, embedded = false) {
  const query = new URLSearchParams()
  if (!embedded) query.set('q', '1')
  query.set('panel', panel)
  if (clientId > 0) query.set('clientId', String(clientId))
  return `${path}?${query}`
}

export const recruitmentQLanes = ['New', 'Checking', 'Shortlisted', 'Interview', 'Offer', 'Hired', 'Not selected'] as const

export function recruitmentQLane(stage: string, status = ''): (typeof recruitmentQLanes)[number] {
  const value = `${stage} ${status}`.toLowerCase()
  if (/reject|not selected|withdraw/.test(value)) return 'Not selected'
  if (/\b(hired|joined|completed)\b/.test(stage.toLowerCase()) || !stage.trim() && /^(hired|joined)$/i.test(status)) return 'Hired'
  if (/offer|negotiation|joining|pre.?boarding/.test(value)) return 'Offer'
  if (/interview/.test(value)) return 'Interview'
  if (/shortlist|selected/.test(value)) return 'Shortlisted'
  if (/ats|checking|screen|review/.test(value)) return 'Checking'
  return 'New'
}
