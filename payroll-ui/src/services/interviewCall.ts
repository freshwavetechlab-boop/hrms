import type { InternalInterviewView } from '../types/internalInterviews'

export const packetTopic = 'frevone.interview.v1'
export const reactions = ['👍', '👏', '❤️', '😊', '🎉', '🤔'] as const
export type RoomPacket = { kind: 'chat' | 'reaction'; text: string } | { kind: 'hand'; raised: boolean }

// A sender is always taken from LiveKit's participant, never from the payload.
export function readPacket(bytes: Uint8Array, topic?: string): RoomPacket | null {
  if (topic !== packetTopic || bytes.length > 4096) return null
  try {
    const data = JSON.parse(new TextDecoder().decode(bytes))
    if (data?.kind === 'hand' && typeof data.raised === 'boolean') return { kind: 'hand', raised: data.raised }
    if (typeof data?.text !== 'string') return null
    if (data.kind === 'chat' && data.text.trim() && data.text.length <= 800) return { kind: 'chat', text: data.text.trim() }
    if (data.kind === 'reaction' && reactions.some(icon => data.text === icon)) return { kind: 'reaction', text: data.text }
  } catch { /* Ignore malformed, untrusted data. */ }
  return null
}

export function roomReady(view: InternalInterviewView | null) {
  return view?.status === 'Live' && !!view.consentAtUtc && view.mediaState === 'Ready'
}

export function canRejoinInterview(view: InternalInterviewView | null, now = Date.now()) {
  return roomReady(view) && !!view?.joinUntilUtc && Date.parse(view.joinUntilUtc) > now
}

export function interviewRoomOptions(serverUrl: string) {
  const options = { adaptiveStream: true, dynacast: true }
  // The IIS /LiveKit proxy rejects the long /rtc/v1 query containing the initial SDP.
  // With the SDK's dual-peer mode the offer travels after the /rtc WebSocket opens.
  try {
    if (/\/livekit\/?$/i.test(new URL(serverUrl).pathname)) return { ...options, singlePeerConnection: false }
  } catch { /* Let room.connect report a malformed endpoint through connectionIssue. */ }
  return options
}

// SDK errors may include the private URL. Map structured reasons to safe, actionable text.
export function connectionIssue(error: unknown) {
  const { reasonName, status } = (error ?? {}) as { reasonName?: string; status?: number }
  if (status === 401 || status === 403 || reasonName === 'NotAllowed') return 'The video server rejected this join. Rejoin for a fresh room pass. If it repeats, contact the organizer.'
  if (status === 404 || reasonName === 'ServiceNotFound') return 'Video endpoint not found. Ask your organizer to check the FrevMeet WebSocket route.'
  if (reasonName === 'Timeout') return 'The media connection timed out. Try another network or ask your organizer to check WebRTC connectivity.'
  if (reasonName === 'WebSocket' || reasonName === 'ServerUnreachable') return 'Could not reach FrevMeet. Check your network and the WebSocket connection, then rejoin.'
  return 'Could not connect to the video room. Check your network and rejoin. If this continues, ask the organizer to check FrevMeet connectivity.'
}

// Both room transports append this display tag. It is not part of the name or an access check.
export function participantLabel(name: string) {
  const trimmed = name.trim()
  const label = trimmed.replace(/\s+\(Guest\)$/i, '')
  return { label, guest: label !== trimmed }
}

export function initials(name: string) {
  const words = participantLabel(name).label.split(/\s+/)
  return [words[0], ...(words.length > 1 ? words.slice(-1) : [])].map(word => Array.from(word)[0]).join('').toLocaleUpperCase() || '?'
}
