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
const sectionEnds = new Set(['session-human', 'questions-finished', 'session-complete', 'session-cancel', 'tab-limit-reached', 'session-closed-by-server'])
const frameChanges = new Set(['frame-empty', 'frame-multiple', 'frame-offset', 'frame-single', 'frame-centered', 'frame-check-on', 'frame-check-off', 'frame-unavailable'])
const frameAlerts = new Set(['frame-empty', 'frame-multiple', 'frame-offset'])
const framingIntervals = new Set(['position', 'check'])
const offsetStepMs = 10_000
const isCommand = (event: InternalInterviewEvent) => event.source === 'server' || event.source === 'panel-section' ||
  (event.source === 'configured-flow' && event.kind === 'questions-finished')
const candidateBrowser = (event: InternalInterviewEvent) => event.actor === 'candidate' && event.source === 'candidate-reported'

type ActivityRow = {
  id: number; kind: string; at: number; received: string; interval?: boolean
  elapsedMs?: number; ongoing?: boolean; endedAt?: number; receiptOnly?: boolean
}

// Panel-only summary of the session conditions. Keep this independent of
// interview marks, the AI evaluator and the server's switch warning limit.
function sessionTrust(coveragePercent: number | undefined, focus: number,
  framing: { empty: number; multiple: number; offset: number }, observed: boolean,
  timeline: ActivityRow[], offsetStarts: Set<number>) {
  let sectionEnd: number | undefined
  let extra = 0
  for (const row of timeline) {
    if (row.kind === 'session-ai') sectionEnd = row.endedAt
    if (!offsetStarts.has(row.id) || row.elapsedMs == null) continue
    // Each sustained episode starts its own clock. Ignore any worker
    // shutdown delay after the panel takes over or questions finish.
    const elapsed = Math.min(row.elapsedMs, (sectionEnd ?? Infinity) - row.at)
    extra += Math.floor(Math.max(0, elapsed) / offsetStepMs)
  }
  const rules = [
    { label: 'Tab / window', count: focus, points: 5, cap: 20 },
    { label: 'No face', count: observed ? framing.empty : null, points: 3, cap: 15 },
    { label: 'Multiple faces', count: observed ? framing.multiple : null, points: 5, cap: 20 },
    { label: 'Off centre', count: observed ? framing.offset : null, points: 1, cap: 10, extra, stepSeconds: offsetStepMs / 1000 },
  ].map(rule => ({
    ...rule, deduction: rule.count == null ? null : Math.min(rule.cap, rule.count * rule.points + (rule.extra ?? 0)),
  }))
  const deductions = rules.reduce((sum, rule) => sum + (rule.deduction ?? 0), 0)
  return { rules, deductions, score: coveragePercent == null ? null : Math.max(0, coveragePercent - deductions) }
}

// The panel sees timings and labels only. Keep raw focus and visibility events
// in the history, even when they represent the same guarded switch.
function activityTimeline(room: InternalInterviewEvent[], origin: number, liveNow?: number) {
  const rows: ActivityRow[] = []
  const pending = new Map<string, ActivityRow>()
  function begin(key: string, row: ActivityRow) {
    row.interval = true
    pending.set(key, row)
  }
  function finish(key: string, row: ActivityRow) {
    const prior = pending.get(key)
    if (prior && !prior.receiptOnly && !row.receiptOnly && row.at >= prior.at) {
      prior.endedAt = row.at
      prior.elapsedMs = row.at - prior.at
    }
    pending.delete(key)
  }
  for (const event of room) {
    const { kind, id, createdAtUtc, questionEventId } = event
    const command = isCommand(event)
    const turn = ['question', 'answer', 'answer-timeout', 'introduction', 'transcript'].includes(kind)
    const browser = !turn && candidateBrowser(event)
    const processing = ['ai-retry', 'ai-error', 'voice-parsing'].includes(kind)
    if ((!browser && !command && !turn && !processing) || ['note', 'media-presence', 'ai-review', 'ai-summary', 'room-transcript', 'transcript-status'].includes(kind)) continue
    const ms = browser ? offset(event) : undefined
    const captureTime = ms != null && ms < 86_400_000 && Number.isFinite(origin) ? origin + ms : undefined
    const row: ActivityRow = { id, kind, at: captureTime ?? utcMs(createdAtUtc), received: createdAtUtc,
      receiptOnly: browser && captureTime == null && !['questions-accepted', 'questions-declined'].includes(kind) }
    rows.push(row)
    if (command && kind === 'session-ai') {
      pending.clear()
      begin('section', row)
    } else if (command && sectionEnds.has(kind)) {
      finish('section', row)
      // The browser stops its worker after receiving "questions finished".
      // Keep the start times for that report, without extending live timers.
      for (const key of pending.keys()) if (!framingIntervals.has(key)) pending.delete(key)
    }
    if (kind === 'question') begin('turn-' + id, row)
    if (questionEventId && (kind === 'answer' || kind === 'answer-timeout')) finish('turn-' + questionEventId, row)
    if (!browser) continue
    if (frameChanges.has(kind)) {
      // Repeated reports of the same position do not restart its clock.
      if (pending.get('position')?.kind === kind) continue
      finish('position', row)
      if (frameAlerts.has(kind)) begin('position', row)
      if (kind === 'frame-check-on') begin('check', row)
      if (kind === 'frame-check-off' || kind === 'frame-unavailable') finish('check', row)
    }
    switch (kind) {
      case 'question-window': case 'question-hidden': case 'visibility-hidden': case 'blur':
      case 'microphone-off': case 'camera-off': case 'connection-lost': begin(kind, row); break
      case 'visibility-visible': case 'focus':
        finish(kind === 'focus' ? 'blur' : 'visibility-hidden', row)
        finish('question-window', row)
        finish('question-hidden', row)
        break
      case 'screen-off': case 'screen-window': case 'screen-tab':
        finish('screen', row)
        begin('screen', row)
        break
      case 'screen-monitor': case 'screen-on': finish('screen', row); break
      case 'camera-on': finish('camera-off', row); break
      case 'microphone-on': finish('microphone-off', row); break
      case 'reconnected': finish('connection-lost', row); break
      case 'page-exit': case 'page-reload': case 'media-connected':
        for (const key of pending.keys()) if (key !== 'section' && !key.startsWith('turn-')) pending.delete(key)
        break
    }
  }
  if (liveNow != null) for (const [key, row] of pending) {
    if (framingIntervals.has(key) && !pending.has('section')) continue
    if (!row.receiptOnly && liveNow >= row.at) {
      row.ongoing = true
      row.elapsedMs = liveNow - row.at
    }
  }
  return rows
}

// Browser reports can sync in a burst. Use their offsets for intervals, never the
// spacing between writes. A missing endpoint stays unknown, even at room close.
export function interviewSessionActivity(view: InternalInterviewView, events: InternalInterviewEvent[], now?: number) {
  if (view.isCandidate || !view.transcriptionConsent || !(view.applicationId > 0) || view.configuration.mode === 'Human') return null
  const reports: Report[] = []
  const frames: Pick<InternalInterviewEvent, 'id' | 'kind' | 'createdAtUtc'>[] = []
  const counts = { focus: 0, camera: 0, screen: 0, connection: 0 }
  const open = new Map<Channel, Report>()
  let guided = false
  let started = false
  const origin = utcMs(view.startedAtUtc)
  const liveNow = view.status === 'Live' && Number.isFinite(now) ? now : undefined
  let measurable = (view.status === 'Completed' || liveNow != null) && Number.isFinite(origin)
  let frameState = ''
  const framing = { empty: 0, multiple: 0, offset: 0 }
  const offsetStarts = new Set<number>()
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
    if (isCommand(event)) {
      if (event.kind === 'session-ai') {
        // VerifyQuestionAccess requires camera and monitor sharing. Acceptance
        // and handoff are written together, before the first guided question.
        const ready = room[index - 1]
        const at = utcMs(event.createdAtUtc) - origin
        if (guided || ready?.kind !== 'questions-accepted' || ready.source !== 'candidate-reported'
          || ready.actor !== 'candidate' || !Number.isFinite(at) || at < lastChange) measurable = false
        sectionStart = lastChange = at
        open.clear()
        frameState = ''
        guided = true
        started = true
      } else if (guided && sectionEnds.has(event.kind)) {
        const end = utcMs(event.createdAtUtc) - origin
        if (!Number.isFinite(end) || end <= sectionStart || end < lastChange || open.has('camera') || open.has('screen')) measurable = false
        totalMs += end - sectionStart
        lastChange = end
        guided = false
      }
      continue
    }
    if (!candidateBrowser(event)) continue
    if (!guided) {
      // An offline report may arrive after handoff. Do not display complete
      // coverage if a device gap may have fallen inside the guided section.
      if (started && (unknownState.has(event.kind) || interruptions.has(event.kind))
        && (offset(event) ?? Infinity) < lastChange) measurable = false
      continue
    }
    if (unknownState.has(event.kind)) measurable = false
    if (frameChanges.has(event.kind)) {
      frames.push({ id: event.id, kind: event.kind, createdAtUtc: event.createdAtUtc })
      if (event.kind !== frameState) {
        if (event.kind === 'frame-empty') framing.empty++
        if (event.kind === 'frame-multiple') framing.multiple++
        if (event.kind === 'frame-offset') {
          framing.offset++
          offsetStarts.add(event.id)
        }
      }
      frameState = event.kind
      continue
    }
    // Raw blur can also come from the browser's device picker. Only the guarded
    // question events count, once per absence, regardless of server warnings.
    switch (event.kind) {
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
        frameState = ''
        break
    }
  }
  if (guided && liveNow != null) {
    const end = liveNow - origin
    if (end < lastChange || end >= 86_400_000) measurable = false
    if (open.has('camera') || open.has('screen')) interruptedMs += end - lastChange
    totalMs += end - sectionStart
  }
  const coveredMs = totalMs - interruptedMs
  const coverage = measurable && (!guided || liveNow != null) && totalMs > 0 && coveredMs >= 0
    ? { totalMs, coveredMs, percent: Math.floor(coveredMs * 100 / totalMs) } : null
  const timeline = activityTimeline(room, origin, liveNow)
  const observed = frames.some(row => !['frame-unavailable', 'frame-check-off'].includes(row.kind))
  const trust = sessionTrust(coverage?.percent, counts.focus, framing, observed, timeline, offsetStarts)
  return { started, guided, reports, counts, coverage, trust, frames, framing, observed, frameState: guided ? frameState : '', timeline }
}
