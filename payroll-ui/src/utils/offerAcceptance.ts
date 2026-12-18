import type { RecruitmentJoiningCandidate } from '../services/recruitmentJoiningService'

type Joining = Pick<RecruitmentJoiningCandidate, 'acceptanceRecorded' | 'acceptedAtUtc' | 'documentsSubmittedAtUtc'>

export function offerMilestone(status: string, joining?: Joining) {
  if (status === 'Accepted' || (joining?.acceptanceRecorded && ['Pending Candidate', 'Released'].includes(status)))
    return { label: 'Offer accepted', time: joining?.acceptedAtUtc, tone: 'green', percent: 100 } as const
  if (!['Pending Candidate', 'Released'].includes(status)) return
  if (joining?.documentsSubmittedAtUtc)
    return { label: 'Documents submitted', time: joining.documentsSubmittedAtUtc, tone: 'violet', percent: 85 } as const
  return { label: 'Awaiting acceptance', time: null, tone: 'aqua', percent: 65 } as const
}

const indianTime = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata',
})

export function offerDateTime(utc?: string | null) {
  if (!utc || utc.startsWith('0001-')) return ''
  const date = new Date(/(?:Z|[+-]\d\d:\d\d)$/i.test(utc) ? utc : utc + 'Z')
  return Number.isFinite(date.valueOf()) ? indianTime.format(date) + ' IST' : ''
}
