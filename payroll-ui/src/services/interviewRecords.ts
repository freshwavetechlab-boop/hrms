import type { RecruitmentInterview } from '../types/payroll'

export type InterviewRecord = {
  key: string
  current: RecruitmentInterview
  history: RecruitmentInterview[]
}

// Preserve page order, but use the latest attempt (or live room) for actions.
// A person's other jobs and direct meetings must never share a timeline.
export function groupInterviewRecords(rows: RecruitmentInterview[]): InterviewRecord[] {
  const groups = new Map<string, RecruitmentInterview[]>()
  for (const row of rows) {
    const key = row.clientId + (row.applicationId > 0 && !row.isStandalone ? ':app:' + row.applicationId : ':meeting:' + row.id)
    const group = groups.get(key)
    if (group) group.push(row)
    else groups.set(key, [row])
  }
  return Array.from(groups, ([key, rounds]) => {
    rounds.sort((a, b) => b.id - a.id)
    const current = rounds.find(r => r.roomStatus === 'Live' && !r.roomClosed) ?? rounds[0]
    return { key, current, history: rounds.filter(r => r !== current) }
  })
}

export function interviewProgress(row: RecruitmentInterview, history: RecruitmentInterview[]) {
  const latest = new Map<string, RecruitmentInterview>()
  for (const item of [row, ...history]) {
    const key = (item.pipelineStageInstanceId ?? 0) + ':' + (item.roundCode?.trim().toLowerCase() || item.id)
    if ((latest.get(key)?.id ?? -1) < item.id) latest.set(key, item)
  }
  const attempts = Array.from(latest.values())
  const passed = attempts.filter(item => item.status === 'Completed' && item.result === 'Selected').length
  const planned = row.plannedRoundCount ?? 0
  const total = Math.max(planned, attempts.length)
  const offered = Boolean(row.reachedOffer)
  const stopped = ['Cancelled', 'No Show'].includes(row.status) || ['No Show', 'Rejected'].includes(row.result)
  const waiting = row.status === 'Rescheduled' || ['Reschedule', 'On Hold'].includes(row.result) || (row.hasPanelFeedback && row.result === 'Pending')
  const tone = offered ? 'green' : stopped ? 'red' : waiting ? 'amber' : row.result === 'Selected' ? 'green' : 'aqua'
  // Show a scheduled round halfway through its segment. Without a saved plan
  // reserve one more step for the offer instead of implying a known final round.
  const inProgress = !stopped && row.status !== 'Completed' ? .5 : 0
  const progress = passed + inProgress
  const percent = offered ? 100 : Math.round(progress * 100 / (planned ? total : progress + 1))
  const label = offered ? 'Offer · 100%' : planned ? passed + ' of ' + total + ' passed'
    : passed + (passed === 1 ? ' round passed' : ' rounds passed')
  return { tone, percent, label } as const
}
