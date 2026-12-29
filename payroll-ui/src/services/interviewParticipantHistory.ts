import type { InternalInterviewContext, InternalInterviewEvent } from '../types/internalInterviews'

export type InterviewPresence = { id: number; identity: string; participantSessionId: string; role: string; eventType: string; occurredAtUtc: string; receivedAtUtc: string }
type Directory = Pick<InternalInterviewContext, 'panelUserIds' | 'panelNames' | 'guestNames'>
const guestIdentity = /^guest-[a-f0-9]{32}$/
const panelIdentity = /^panel-([1-9]\d*)$/
const panelActor = /^panel:([1-9]\d*)$/
const webhookKinds = ['participant_joined', 'participant_left', 'participant_connection_aborted', 'room_started', 'room_finished']

export function interviewParticipantHistory(events: InternalInterviewEvent[]): InterviewPresence[] {
  const rows: InterviewPresence[] = []
  const joined = new Set<string>()
  for (const event of events) {
    if (event.kind !== 'media-presence') continue
    try {
      const value = JSON.parse(event.text)
      if (!value || !['identity', 'participantSessionId', 'role', 'occurredAtUtc'].every(key => typeof value[key] === 'string')
        || !Number.isFinite(Date.parse(value.occurredAtUtc))) continue
      const { identity, participantSessionId, role, eventType, occurredAtUtc } = value
      if (event.source === 'livekit-webhook') {
        if (!webhookKinds.includes(eventType)) continue
        if (eventType === 'participant_joined') joined.add(identity + ':' + participantSessionId)
      } else if (event.source === 'livekit-roster' || event.source === 'frevmeet-roster') {
        if (eventType !== 'participant_observed' || !participantSessionId) continue
        const panelId = panelIdentity.exec(identity)?.[1]
        if (panelId ? event.actor !== 'panel:' + panelId || role !== 'Panel user'
          : guestIdentity.test(identity) ? event.actor !== identity || role !== 'Guest'
          : identity !== 'candidate' || event.actor !== 'candidate' || role !== 'Candidate') continue
      } else continue
      rows.push({ id: event.id, identity, participantSessionId, role, eventType, occurredAtUtc, receivedAtUtc: event.createdAtUtc })
    } catch { /* Ignore invalid metadata without inferring attendance. */ }
  }
  // A delayed join callback supersedes the observation for that connection only.
  return rows.filter(row => row.eventType !== 'participant_observed' || !joined.has(row.identity + ':' + row.participantSessionId))
    .sort((a, b) => Date.parse(a.occurredAtUtc) - Date.parse(b.occurredAtUtc) || a.id - b.id)
}

export function personName(identity: string, candidate: string, directory?: Directory | null) {
  if (identity === 'candidate') return candidate || 'Candidate'
  if (guestIdentity.test(identity)) return directory?.guestNames?.[identity] || 'Guest'
  const panelId = panelIdentity.exec(identity)?.[1]
  if (panelId) return directory?.panelNames?.[Number(panelId)] || 'Panel member #' + panelId
  return 'Participant'
}

export function eventAuthor(actor: string, directory?: Directory | null) {
  if (actor === 'candidate') return 'Candidate'
  if (actor === 'ai-assistant') return 'FrevoPilot · AI interviewer'
  const id = panelActor.exec(actor)?.[1]
  if (id) return directory?.panelNames?.[Number(id)] || 'Panel'
  return 'FrevOne'
}

export const presenceLabels: Record<string, string> = {
  participant_joined: 'Joined', participant_left: 'Left', participant_observed: 'Seen in call',
  participant_connection_aborted: 'Connection failed', room_started: 'Room started', room_finished: 'Room ended',
}

type Person = {
  identity: string; name: string; role: string; signal: string; time?: string; verified: boolean
}

// Lobby and room actions are useful context for older interviews, never media evidence.
export function interviewPeople(events: InternalInterviewEvent[], rows: InterviewPresence[], candidate: string, directory?: Directory | null) {
  const people = new Map<string, Person>()
  function person(identity: string) {
    let current = people.get(identity)
    if (!current) {
      const isCandidate = identity === 'candidate'
      current = { identity, name: personName(identity, candidate, directory), role: isCandidate ? 'Candidate' : guestIdentity.test(identity) ? 'Guest' : 'Panel',
        signal: isCandidate ? 'No connection record' : 'Assigned', verified: false }
      people.set(identity, current)
    }
    return current
  }
  person('candidate')
  for (const id of directory?.panelUserIds ?? []) person('panel-' + id)
  for (const event of events) {
    const id = panelActor.exec(event.actor)?.[1]
    if (event.kind === 'consent' && event.source === 'server' && event.actor === 'candidate') {
      Object.assign(person('candidate'), { signal: 'Entered lobby', time: event.createdAtUtc })
    } else if (event.kind === 'session-start' && event.source === 'server' && id) {
      Object.assign(person('panel-' + id), { signal: 'Opened room', time: event.createdAtUtc })
    } else if (event.kind === 'media-connected') {
      if (event.actor === 'candidate' && event.source === 'candidate-reported') {
        Object.assign(person('candidate'), { signal: 'Browser reported connection', time: event.createdAtUtc })
      } else if (id && event.source === 'panel') {
        Object.assign(person('panel-' + id), { signal: 'Browser reported connection', time: event.createdAtUtc })
      }
    }
  }
  for (const row of rows) {
    if (!(row.identity === 'candidate' && row.role === 'Candidate') && !(panelIdentity.test(row.identity) && row.role === 'Panel user')
      && !(guestIdentity.test(row.identity) && row.role === 'Guest')) continue
    const entry = person(row.identity)
    if (entry.verified && row.eventType === 'participant_connection_aborted') continue
    entry.signal = presenceLabels[row.eventType]
    entry.time = row.occurredAtUtc
    entry.verified = row.eventType !== 'participant_connection_aborted'
  }
  return [...people.values()]
}
