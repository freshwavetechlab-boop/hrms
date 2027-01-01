import type { InternalInterviewEvent, InternalInterviewView } from '../types/internalInterviews'
import { activityLabel, interviewActivity } from './interviewActivity.ts'
import { interviewSessionActivity } from './interviewSessionActivity.ts'

const utc = (s: string) => Date.parse(/Z$|[+-]\d\d:\d\d$/.test(s) ? s : s + 'Z')
const switches = new Set(['question-window', 'question-hidden'])
const closed = new Set(['tab-limit-reached', 'session-complete', 'session-cancel', 'session-closed-by-server'])
const section = new Set(['session-ai', 'session-human', 'questions-finished', 'time-extended', 'answer-timeout'])
const frameRules = new Map([['frame-empty', 'No face'], ['frame-multiple', 'Multiple faces'], ['frame-offset', 'Off centre']])

export type ReplayMarker = {
  id: number; at: number; label: string; detail?: string; deduction?: number; elapsedMs?: number
  tone: 'closed' | 'warning' | 'signal' | 'activity'
}

function closureReason(event: InternalInterviewEvent) {
  if (event.kind === 'session-complete' && event.actor.startsWith('panel:')) return 'Ended by host'
  if (event.kind !== 'session-closed-by-server') return
  if (event.text.startsWith('Internal interview service disabled')) return 'Interview service disabled'
  if (event.text.startsWith('Interview with Frevo One switched off')) return 'Internal meeting switched off'
  if (event.text.startsWith('Scheduled window ended during')) return 'Admission paused at scheduled end'
  if (event.text.startsWith('Scheduled window ended or')) return 'Schedule ended or changed'
}

// The recording can start after admission. Browser offsets refer to session start,
// while the server's warning timestamp records receipt, sometimes after a retry.
export function replayActivity(events: InternalInterviewEvent[], start: string, view?: InternalInterviewView) {
  const base = utc(start)
  const markers: ReplayMarker[] = []
  if (!Number.isFinite(base) || view?.isCandidate) return { markers, score: null }
  const roomId = view?.interviewId ?? events[0]?.interviewId
  const room = events.filter(e => e.interviewId === roomId).sort((a, b) => a.id - b.id)
  const activity = view && interviewSessionActivity(view, room)
  const timeline = new Map(activity?.timeline.map(row => [row.id, row]))
  const reports = new Map(activity?.reports.map(row => [row.id, row]))
  const frames = new Set(activity?.frames.map(row => row.id))
  const browser = new Set(interviewActivity(room, true).browser.filter(e =>
    e.actor === 'candidate' && e.source === 'candidate-reported').map(e => e.id))
  const labels = new Map<number, string>()
  const warnings = new Map<number, InternalInterviewEvent>()
  const linked = new Set<number>()
  let count = 0
  const byId = new Map(room.map(e => [e.id, e]))
  for (const e of room) {
    if (e.source !== 'server' || (e.kind !== 'tab-warning' && e.kind !== 'tab-limit-reached')) continue
    if (e.kind === 'tab-warning') {
      count++
      const number = e.text?.match(/Warning ([1-3]) of 3\b/)?.[1] ?? count
      labels.set(e.id, 'Warning ' + number + ' of 3')
    } else labels.set(e.id, 'Room closed · fourth switch')
    // Only combine a server action with its exact originating switch.
    const trigger = byId.get(Number(/^switch:(\d+)$/.exec(e.eventKey)?.[1]))
    if (trigger && browser.has(trigger.id) && switches.has(trigger.kind)) {
      warnings.set(trigger.id, e)
      linked.add(e.id)
    }
  }

  // Apply the report's capped rules, once per episode. Never estimate an
  // interview grade or a running score from playback duration.
  const rules = new Map(activity?.trust.rules.map(r => [r.label, { ...r, left: r.deduction ?? 0 }]))
  let previousFrame = '', sectionEnd: number | undefined
  for (const e of room) {
    const row = timeline.get(e.id)
    const candidate = browser.has(e.id)
    const action = labels.has(e.id)
    const command = e.source === 'server' || e.source === 'panel-section' ||
      (e.kind === 'questions-finished' && e.source === 'configured-flow')
    if (command && e.kind === 'session-ai') sectionEnd = row?.endedAt
    if ((command && e.kind === 'session-ai') || (candidate && ['media-connected','page-exit','page-reload'].includes(e.kind)))
      previousFrame = ''
    if (!candidate && !action && !(command && (section.has(e.kind) || closed.has(e.kind)))) continue
    if (linked.has(e.id)) continue
    const warning = warnings.get(e.id)
    const report = reports.get(e.id)
    const guarded = switches.has(e.kind)
    // Unfiltered focus events include device pickers. The session history
    // already shows those, and the guarded report carries the full absence.
    if (candidate && (['blur','focus','visibility-visible','window-resized'].includes(e.kind) ||
      (guarded && activity && !report && !warning))) continue
    if (frames.has(e.id)) {
      if (previousFrame === e.kind) continue
      previousFrame = e.kind
    }
    const rule = rules.get(guarded && report ? 'Tab / window' : frames.has(e.id) ? frameRules.get(e.kind) ?? '' : '')
    let deduction: number | undefined
    if (rule && row) {
      const elapsed = Math.max(0, Math.min(row.elapsedMs ?? 0, (sectionEnd ?? Infinity) - row.at))
      const extra = rule.stepSeconds ? Math.floor(elapsed / (1000 * rule.stepSeconds)) : 0
      deduction = Math.min(rule.left, rule.points + extra)
      rule.left -= deduction
    }
    const received = utc(e.createdAtUtc)
    const captured = row && Number.isFinite(row.at) && row.at <= received ? row.at : received
    if (!Number.isFinite(captured)) continue
    const at = (captured - base) / 1000
    const issued = warning && (utc(warning.createdAtUtc) - base) / 1000
    const delayed = issued != null && Number.isFinite(issued) && issued - at >= 4
    const combined = delayed ? undefined : warning
    const end = closed.has(e.kind) || combined?.kind === 'tab-limit-reached'
    markers.push({
      id: e.id, at, label: labels.get(e.id) ?? activityLabel(e.kind), deduction, elapsedMs: report?.elapsedMs ?? row?.elapsedMs,
      detail: combined ? labels.get(combined.id) : closureReason(e),
      tone: end ? 'closed' : action || combined ? 'warning' : guarded || rule ? 'signal' : 'activity',
    })
    if (warning && delayed) markers.push({
      id: warning.id, at: issued, label: labels.get(warning.id)!, detail: 'Delayed browser report',
      tone: closed.has(warning.kind) ? 'closed' : 'warning',
    })
  }
  markers.sort((a, b) => a.at - b.at || a.id - b.id)
  return { markers, score: activity?.trust.score ?? null }
}

export function activeReplayMarker(markers: ReplayMarker[], current: number, duration: number) {
  // An unrelated frame update must not hide a warning or a room closure.
  const visible = (m: ReplayMarker) => m.at >= 0 && m.at <= duration && m.at <= current && current - m.at < 4
  return markers.findLast(m => visible(m) && (m.tone === 'closed' || m.tone === 'warning'))
    ?? markers.findLast(m => visible(m) && m.tone === 'signal')
}
