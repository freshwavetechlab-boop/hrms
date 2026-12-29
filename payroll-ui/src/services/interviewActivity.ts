import type { InternalInterviewEvent } from '../types/internalInterviews'

const browserLabels = new Map(Object.entries({
  focus: 'Window active', blur: 'Window inactive', 'visibility-hidden': 'Interview tab hidden',
  'visibility-visible': 'Interview tab visible', 'fullscreen-exit': 'Left full screen',
  'camera-off': 'Camera off', 'camera-on': 'Camera on', 'microphone-off': 'Microphone off',
  'microphone-on': 'Microphone on', 'device-disconnected': 'Device disconnected',
  'connection-lost': 'Connection issue reported', reconnected: 'Connectivity restored',
  'media-connected': 'Browser reported connection', copy: 'Copy action', paste: 'Paste action',
  'page-exit': 'Left page', 'page-reload': 'Reloaded page',
}))
const sessionLabels = new Map(Object.entries({
  configured: 'Interview configured', 'link-issued': 'Candidate link created', consent: 'Candidate agreed to the notice',
  'session-start': 'Room opened', 'session-complete': 'Room closed for everyone',
  'session-closed-by-server': 'Room closed automatically', 'session-ai': 'FrevoPilot interviewer enabled',
  'session-human': 'Panel took control', 'ai-retry': 'AI assistance requested again',
  'ai-error': 'AI assistance unavailable', 'voice-parsing': 'Voice processing requested',
  'participant-access-removed': 'Participant access removed', 'schedule-reset': 'Schedule updated',
  'external-delivery-selected': 'External meeting selected', 'retention-purged': 'Retention period ended',
}))
const questionLabels = new Map(Object.entries({
  introduction: 'Introduction', question: 'Question', answer: 'Answer', transcript: 'Transcript',
  'answer-timeout': 'Answer time expired', 'questions-finished': 'Questions finished',
}))

export function interviewActivity(events: InternalInterviewEvent[], finished: boolean) {
  const groups: Record<'notes' | 'session' | 'browser' | 'questions', InternalInterviewEvent[]> = {
    notes: [], session: [], browser: [], questions: [],
  }
  for (const event of events) {
    if (questionLabels.has(event.kind)) groups.questions.push(event)
    else if (event.kind === 'note') groups.notes.push(event)
    else if (browserLabels.has(event.kind)) groups.browser.push(event)
    else if (!['media-presence', 'ai-review', 'ai-summary'].includes(event.kind) && !(finished && event.kind === 'ai-error')) groups.session.push(event)
  }
  return groups
}

export function activityLabel(kind: string) {
  return questionLabels.get(kind) ?? browserLabels.get(kind) ?? sessionLabels.get(kind) ?? 'Interview updated'
}

export function activityDetail(event: InternalInterviewEvent) {
  if (event.kind === 'note' || ['question', 'answer', 'transcript', 'introduction'].includes(event.kind)) return event.text
  if (event.kind === 'consent' && event.source === 'server') {
    try {
      const consent = JSON.parse(event.text)
      if (typeof consent?.recording === 'boolean' && typeof consent.transcription === 'boolean') {
        return 'Recording ' + (consent.recording ? 'accepted' : 'off') + ' · Transcription ' + (consent.transcription ? 'accepted' : 'off')
      }
    } catch { /* Older notices may have no structured consent details. */ }
  }
  return ''
}
