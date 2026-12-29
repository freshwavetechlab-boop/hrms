// Keep the persisted legacy marker so existing schedules need no migration.
export const frevoInterviewDestination = 'Internal HRMS interview'
export const isFrevoInterview = (mode: string, destination: string) => mode === 'Virtual' && destination === frevoInterviewDestination

export function roomCountdown(endUtc: string, now: number) {
  const seconds = Math.ceil((Date.parse(endUtc) - now) / 1000)
  if (!Number.isFinite(seconds) || seconds <= 0) return ''
  const values = [Math.floor(seconds / 60) % 60, seconds % 60]
  if (seconds >= 3600) values.unshift(Math.floor(seconds / 3600))
  return values.map(value => String(value).padStart(2, '0')).join(':')
}
export const externalInterviewDestination = (destination: string) => destination === frevoInterviewDestination ? '' : destination
export const canScheduleRoom = (capabilities: { enabled: boolean; canManage: boolean; acceptingNewSessions?: boolean }) =>
  capabilities.enabled && capabilities.canManage && capabilities.acceptingNewSessions !== false

type InterviewContact = { candidateEmail?: string; applicationId?: number; directEmail?: string }
export function interviewEmailLabel(row: InterviewContact) {
  return row.candidateEmail?.trim() || (row.applicationId === 0 && row.directEmail?.trim()) || 'Email not provided'
}

export function interviewPanelContact(person: { displayName?: string; email?: string }) {
  const email = person.email?.trim() || ''
  const displayName = person.displayName?.trim()
  const name = displayName && displayName.toLowerCase() !== email.toLowerCase() ? displayName : 'Interviewer'
  return { name, email, searchText: [name, email].filter(Boolean).join(' ') }
}
