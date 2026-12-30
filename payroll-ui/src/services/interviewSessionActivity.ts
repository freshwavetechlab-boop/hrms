import type { InternalInterviewEvent, InternalInterviewView } from '../types/internalInterviews'

type Channel = 'focus' | 'camera' | 'screen' | 'connection'
type Report = {
  id: number; label: string; received: string; offsetMs?: number
  restored?: boolean; elapsedMs?: number
}

function offset({ offsetMs }: InternalInterviewEvent) {
  return offsetMs != null && Number.isInteger(offsetMs) && offsetMs >= 0 && offsetMs <= 86_400_000 ? offsetMs : undefined
}

const utcMs = (value?: string | null) => value ? Date.parse(/Z$|[+-]\d\d:\d\d$/.test(value) ? value : value + 'Z') : NaN
const unknownState = new Set(['connection-lost', 'device-disconnected', 'media-connected', 'reconnected', 'page-reload', 'page-exit', 'screen-on'])
const interruptions = new Set(['camera-off', 'screen-off', 'screen-tab', 'screen-window'])

// Browser reports can sync in a burst. Use their offsets for intervals, never the
// spacing between writes. A missing endpoint stays unknown, even at room close.
export function interviewSessionActivity(view: InternalInterviewView, events: InternalInterviewEvent[]) {
  if (view.isCandidate || !view.transcriptionConsent || !(view.applicationId > 0) || view.configuration.mode === 'Human') return null
  const reports: Report[] = []
  const frames: Pick<InternalInterviewEvent, 'id' | 'kind' | 'createdAtUtc'>[] = []
  const counts = { focus: 0, camera: 0, screen: 0, connection: 0 }
  const open = new Map<Channel, Report>()
  let guided = false
  let started = false
  const origin = utcMs(view.startedAtUtc)
  let measurable = view.status === 'Completed' && Number.isFinite(origin)
  let sectionStart = 0, lastChange = 0, totalMs = 0, interruptedMs = 0
  // Count the union of camera and display gaps. Tab visibility, speech and
  // human feedback are deliberately independent from technical coverage.
  function markChange(event: InternalInterviewEvent) {
    const at = offset(event)
    if (at == null || at <= 0 || at >= 86_400_000 || at < lastChange) { measurable = false; return }
    if (open.has('camera') || open.has('screen')) interruptedMs += at - lastChange
    lastChange = at
  }
  function start(channel: Channel, event: InternalInterviewEvent, label: string) {
    if (open.has(channel)) return
    if (channel === 'camera' || channel === 'screen') markChange(event)
    const row = { id: event.id, label, received: event.createdAtUtc, offsetMs: offset(event) }
    reports.push(row)
    open.set(channel, row)
    counts[channel]++
  }
  function restore(channel: Channel, event: InternalInterviewEvent) {
    const row = open.get(channel)
    if (!row) return
    if (channel === 'camera' || channel === 'screen') markChange(event)
    row.restored = true
    const end = offset(event)
    if (end != null && row.offsetMs != null && end > row.offsetMs) row.elapsedMs = end - row.offsetMs
    else if (channel === 'camera' || channel === 'screen') measurable = false
    open.delete(channel)
  }

  const room = events.filter(event => event.interviewId === view.interviewId).sort((a, b) => a.id - b.id)
  for (const [index, event] of room.entries()) {
    if (event.source === 'server' || event.source === 'panel-section' ||
      (event.source === 'configured-flow' && event.kind === 'questions-finished')) {
      if (event.kind === 'session-ai') {
        // VerifyQuestionAccess requires camera and monitor sharing. Acceptance
        // and handoff are written together, before the first guided question.
        const ready = room[index - 1]
        const at = utcMs(event.createdAtUtc) - origin
        if (guided || ready?.kind !== 'questions-accepted' || ready.source !== 'candidate-reported'
          || ready.actor !== 'candidate' || !Number.isFinite(at) || at < lastChange) measurable = false
        sectionStart = lastChange = at
        open.clear()
        guided = true
        started = true
      } else if (guided && ['session-human', 'questions-finished', 'session-complete', 'session-cancel', 'tab-limit-reached',
        'session-closed-by-server'].includes(event.kind)) {
        const end = utcMs(event.createdAtUtc) - origin
        if (!Number.isFinite(end) || end <= sectionStart || end < lastChange || open.has('camera') || open.has('screen')) measurable = false
        totalMs += end - sectionStart
        lastChange = end
        guided = false
      }
      continue
    }
    if (event.actor !== 'candidate' || event.source !== 'candidate-reported') continue
    if (!guided) {
      // An offline report may arrive after handoff. Do not display complete
      // coverage if a device gap may have fallen inside the guided section.
      if (started && (unknownState.has(event.kind) || interruptions.has(event.kind))
        && (offset(event) ?? Infinity) < lastChange) measurable = false
      continue
    }
    if (unknownState.has(event.kind)) measurable = false
    // Raw blur can also come from the browser's device picker. Only the guarded
    // question events count, once per absence, regardless of server warnings.
    switch (event.kind) {
      case 'frame-empty': case 'frame-multiple': case 'frame-single': case 'frame-check-off': case 'frame-unavailable':
        frames.push({ id: event.id, kind: event.kind, createdAtUtc: event.createdAtUtc })
        break
      case 'question-hidden': start('focus', event, 'Tab hidden'); break
      case 'question-window': start('focus', event, 'Window lost focus'); break
      case 'visibility-visible': case 'focus': restore('focus', event); break
      case 'camera-off': start('camera', event, 'Camera off'); break
      case 'camera-on': restore('camera', event); break
      case 'screen-off': start('screen', event, 'Screen sharing stopped'); break
      case 'screen-window': start('screen', event, 'Window shared'); break
      case 'screen-tab': start('screen', event, 'Tab shared'); break
      case 'screen-monitor': restore('screen', event); break
      case 'connection-lost': start('connection', event, 'Connection interrupted'); break
      case 'reconnected': restore('connection', event); break
      case 'media-connected': case 'page-reload': case 'page-exit':
        // A replacement page cannot confirm the previous camera or screen state.
        open.delete('focus')
        open.delete('camera')
        open.delete('screen')
        break
    }
  }
  const coveredMs = totalMs - interruptedMs
  const coverage = measurable && !guided && totalMs > 0 && coveredMs >= 0
    ? { totalMs, coveredMs, percent: Math.floor(coveredMs * 100 / totalMs) } : null
  return { started, reports, counts, coverage, frames }
}
