// Keep the persisted legacy marker so existing schedules need no migration.
export const frevoInterviewDestination = 'Internal HRMS interview'
export const isFrevoInterview = (mode: string, destination: string) => mode === 'Virtual' && destination === frevoInterviewDestination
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
