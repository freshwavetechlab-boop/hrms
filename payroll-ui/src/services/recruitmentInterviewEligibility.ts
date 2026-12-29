import type { RecruitmentApplicationListRow, RecruitmentCandidateApplication, RecruitmentInterview } from '../types/payroll'
import { recruitmentEligibility } from '../utils/recruitmentEligibility'

export function interviewReady(application: RecruitmentCandidateApplication, interviews: RecruitmentInterview[]) {
  if (application.applicationType !== 'Application' || !application.isInterviewReady) return false
  if (!hasInterviewEligibility(application)) return false
  return !interviews.some(row => row.applicationId === application.id && ['Scheduled', 'Rescheduled'].includes(row.status))
}

export function hasInterviewEligibility(application: RecruitmentCandidateApplication) {
  return recruitmentEligibility(application).isEligible && application.atsScore != null
    && application.atsScore >= (application.atsShortlistThreshold || 60)
}

export function candidateRoundAction(row: RecruitmentApplicationListRow) {
  if (row.activeInterviewId) return 'Scheduled interview'
  if (row.interviewDecisionPending || row.latestInterviewResult === 'Rejected') return ''
  if (!row.hasPriorInterview) return 'Plan interview'
  return row.latestInterviewResult === 'Selected' ? 'Next round' : 'Schedule again'
}

export function interviewRoundAction(row: RecruitmentInterview) {
  if (!row.canPlanAnotherRound || row.isStandalone || !row.applicationId || row.result === 'Rejected') return ''
  if (row.status === 'Completed' && row.result === 'Selected') return 'Next round'
  if (row.status === 'Completed' && ['Reschedule', 'On Hold'].includes(row.result)) return 'Schedule again'
  if (row.roomClosed && ['Scheduled', 'Rescheduled'].includes(row.status)
    && !row.hasPanelFeedback && !row.submittedPanelUserIds?.length && !row.panelFeedbackStatus?.some(member => member.submitted)) return 'Schedule again'
  return ''
}

export function panelRecommendationLabel(value: string) {
  return ({ 'Strong Hire': 'Strongly recommend selection', Hire: 'Recommend selection', 'On Hold': 'Recommend hold',
    'No Hire': 'Recommend rejection', 'Strong No Hire': 'Strongly recommend rejection' } as Record<string, string>)[value] || value
}
