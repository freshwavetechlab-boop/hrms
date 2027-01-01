import type { InternalInterviewEvent } from '../types/internalInterviews'

const browserLabels = new Map(Object.entries({
  'frame-empty': 'No face detected', 'frame-multiple': 'Multiple faces detected', 'frame-single': 'Single face detected again',
  'frame-check-on': 'Framing check active', 'frame-offset': 'Face stayed off centre', 'frame-centered': 'Face back near centre',
  'frame-check-off': 'Frame check stopped', 'frame-unavailable': 'Frame check unavailable',
  'question-hidden': 'Question tab hidden', 'question-window': 'Interview window lost focus', 'screen-on': 'Screen sharing on', 'screen-off': 'Screen sharing stopped',
  'screen-window': 'Sharing a window', 'screen-tab': 'Sharing a tab', 'screen-monitor': 'Sharing a full screen',
  'screen-blocked-tab': 'Tab selected · sharing blocked', 'screen-blocked-window': 'Window selected · sharing blocked',
  'screen-blocked-unverified': 'Screen type unverified · sharing blocked',
  'window-resized': 'Interview window resized', 'questions-accepted': 'Candidate opened questions',
  'questions-declined': 'Candidate chose to continue talking',
  focus: 'Window active', blur: 'Window inactive', 'visibility-hidden': 'Interview tab hidden',
  'visibility-visible': 'Interview tab visible', 'fullscreen-exit': 'Left full screen',
  'camera-off': 'Camera off', 'camera-on': 'Camera on', 'microphone-off': 'Microphone off',
  'microphone-on': 'Microphone on', 'device-disconnected': 'Device disconnected',
  'connection-lost': 'Connection issue reported', reconnected: 'Connectivity restored',
  'media-connected': 'Browser reported connection', copy: 'Copy action', paste: 'Paste action',
  'page-exit': 'Left page', 'page-reload': 'Reloaded page',
}))
const sessionLabels = new Map(Object.entries({
  'questions-requested': 'Host requested questions', 'time-extended': 'Interview time extended',
  'tab-warning': 'Tab or window warning', 'tab-limit-reached': 'Room ended after fourth tab or window switch',
  'invites-sent': 'Interview invitations sent',
  configured: 'Interview configured', 'link-issued': 'Candidate link created', consent: 'Candidate agreed to the notice',
  'session-start': 'Room opened', 'session-complete': 'Room closed for everyone',
  'session-closed-by-server': 'Room closed automatically', 'session-ai': 'FrevoPilot interviewer enabled',
  'session-cancel': 'Interview cancelled',
  'session-human': 'Panel took control', 'ai-retry': 'AI assistance requested again',
  'ai-error': 'AI assistance unavailable', 'voice-parsing': 'Voice processing requested',
  'participant-access-removed': 'Participant access removed', 'schedule-reset': 'Schedule updated',
  'external-delivery-selected': 'External meeting selected', 'retention-purged': 'Retention period ended',
}))
const questionLabels = new Map(Object.entries({
  introduction: 'Introduction', question: 'Question', answer: 'Answer', transcript: 'Transcript',
  'answer-timeout': 'Answer time expired', 'questions-finished': 'Questions finished',
}))

// Status updates arrive in timeline order. Only the server can confirm a send or replace a link.
export function inviteStatus(previous: boolean | null, events: InternalInterviewEvent[]) {
  let sent = previous ?? false
  for (const event of events) {
    if (event.source !== 'server') continue
    if (event.kind === 'invites-sent') sent = true
    if (['configured', 'link-issued', 'schedule-reset', 'external-delivery-selected'].includes(event.kind)) sent = false
  }
  return sent
}

export function interviewActivity(events: InternalInterviewEvent[], finished: boolean) {
  const groups: Record<'notes' | 'session' | 'browser' | 'questions', InternalInterviewEvent[]> = {
    notes: [], session: [], browser: [], questions: [],
  }
  for (const event of events) {
    if (questionLabels.has(event.kind)) groups.questions.push(event)
    else if (event.kind === 'note') groups.notes.push(event)
    else if (browserLabels.has(event.kind)) groups.browser.push(event)
    else if (!['media-presence', 'ai-review', 'ai-summary', 'room-transcript', 'transcript-status'].includes(event.kind) && !(finished && event.kind === 'ai-error')) groups.session.push(event)
  }
  return groups
}

export function activityLabel(kind: string) {
  return questionLabels.get(kind) ?? browserLabels.get(kind) ?? sessionLabels.get(kind) ?? 'Interview updated'
}

export function activityDetail(event: InternalInterviewEvent) {
  if (event.kind === 'note' || ['question', 'answer', 'transcript', 'introduction', 'time-extended', 'tab-warning', 'tab-limit-reached'].includes(event.kind)) return event.text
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
