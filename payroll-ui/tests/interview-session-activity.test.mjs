import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

const context = vm.createContext({ exports: {} })
vm.runInContext(ts.transpileModule(readFileSync(new URL('../src/services/interviewSessionActivity.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, context)
const { interviewSessionActivity } = context.exports
const at = ms => new Date(Date.UTC(2026, 0, 1) + ms).toISOString().slice(0, -1)
const view = { applicationId: 2, interviewId: 4, status: 'Completed', startedAtUtc: at(0), isCandidate: false,
  transcriptionConsent: true, configuration: { mode: 'Hybrid' } }
const event = (id, kind, offsetMs, overrides) => ({ id, interviewId: 4, actor: 'candidate', source: 'candidate-reported',
  kind, offsetMs, createdAtUtc: at(offsetMs), ...overrides })
const command = (id, kind, ms) => event(id, kind, ms, { actor: 'panel:2', source: 'server' })
const accepted = event(1, 'questions-accepted', 10000)
const start = command(2, 'session-ai', 10000)
const end = command(19, 'session-human', 30000)
const review = (...rows) => interviewSessionActivity(view, [accepted, start, ...rows, end])

test('activity stays private to the consented interview and excludes human sessions and other participants', () => {
  for (const change of [{ isCandidate: true }, { applicationId: 0 }, { transcriptionConsent: false }, { configuration: { mode: 'Human' } }])
    assert.equal(interviewSessionActivity({ ...view, ...change }, [accepted, start, end]), null)
  const result = review(event(0, 'camera-off', 100), event(3, 'camera-off', 15000, { interviewId: 22 }),
    event(4, 'camera-off', 16000, { actor: 'panel:5' }), event(5, 'screen-off', 17000, { source: 'other' }),
    event(20, 'screen-off', 40000))
  assert.equal(result.reports.length, 0)
  assert.equal(result.coverage.percent, 100)
})

test('tab plus window changes count once until return and never reduce device coverage', () => {
  const result = review(event(3, 'blur', 10100), event(4, 'question-hidden', 10200), event(5, 'question-window', 10300),
    command(6, 'tab-warning', 10400), event(7, 'visibility-visible', 15200), event(8, 'focus', 15300),
    event(9, 'question-window', 16000), event(10, 'focus', 20000))
  assert.equal(result.reports.length, 2)
  assert.equal(result.counts.focus, 2)
  assert.equal(result.reports[0].elapsedMs, 5000)
  assert.equal(result.coverage.percent, 100)
  assert.equal(result.trust.score, 90)
  assert.deepEqual(Array.from(result.trust.rules, r => r.deduction), [10, null, null, null])
})

test('session trust replays a camera interruption and all three observed framing conditions', () => {
  const result = interviewSessionActivity(view, [
    accepted, start, event(3, 'frame-check-on', 30000),
    event(4, 'frame-multiple', 36000), event(5, 'frame-empty', 46000),
    event(6, 'frame-offset', 62000), event(7, 'frame-centered', 74000),
    event(8, 'camera-off', 113000), event(9, 'frame-check-off', 113000),
    event(10, 'camera-on', 129000), event(11, 'frame-check-on', 130000),
    { ...command(12, 'questions-finished', 149000), source: 'configured-flow' },
    event(13, 'frame-check-off', 149000), command(14, 'session-complete', 178000),
  ])
  assert.equal(result.coverage.percent, 88)
  assert.deepEqual(Array.from(result.trust.rules, r => r.deduction), [0, 3, 5, 2])
  assert.equal(result.trust.score, 78)
})

test('a connection gap keeps observed deductions available without guessing the overall score', () => {
  const result = review(event(3, 'frame-check-on', 11000), event(4, 'frame-multiple', 12000),
    event(5, 'frame-single', 13000), event(6, 'question-window', 15000), event(7, 'focus', 16000),
    event(8, 'connection-lost', 17000), event(9, 'reconnected', 18000))
  assert.equal(result.trust.deductions, 10)
  assert.equal(result.coverage, null)
  assert.equal(result.trust.score, null)
})

test('a sustained off-centre report ticks live, ignores duplicates and stops accruing at handoff', () => {
  const rows = [accepted, start, event(3, 'frame-check-on', 11000),
    event(4, 'frame-offset', 12000), event(5, 'frame-offset', 18000)]
  const live = ms => interviewSessionActivity({ ...view, status: 'Live' }, rows, Date.parse(at(ms) + 'Z'))
  assert.equal(live(21999).trust.score, 99)
  assert.equal(live(22000).trust.score, 98)
  assert.equal(live(30000).trust.score, 98)
  const complete = interviewSessionActivity(view, [...rows, end, event(20, 'frame-check-off', 61000)])
  assert.equal(complete.trust.score, 98)
  assert.equal(complete.framing.offset, 1)
  assert.equal(complete.trust.rules[3].extra, 1)
})

test('separate brief episodes do not pool time or infer durations from missing endpoints', () => {
  const result = review(event(3, 'frame-offset', 11000), event(4, 'frame-centered', 17000),
    event(5, 'frame-offset', 18000), event(6, 'frame-single', 24000),
    event(7, 'frame-offset', 25000, { offsetMs: null }))
  assert.equal(result.trust.rules[3].extra, 0)
  assert.equal(result.trust.score, 97)
})

test('optional framing, device picker blur, non-candidate events and other rooms incur no deductions', () => {
  const result = review(event(3, 'frame-unavailable', 12000), event(4, 'blur', 13000),
    event(5, 'visibility-hidden', 13500), event(6, 'frame-empty', 14000, { interviewId: 9 }),
    event(7, 'frame-offset', 15000, { actor: 'panel:1' }), event(8, 'frame-multiple', 16000, { source: 'other' }),
    event(20, 'frame-offset', 31000), event(21, 'question-window', 32000), event(22, 'frame-centered', 45000))
  assert.equal(result.trust.score, 100)
  assert.equal(result.observed, false)
  assert.equal(review(event(3, 'camera-off', 12000), event(4, 'question-hidden', 14500)).trust.score, null)
  assert.equal(review(event(3, 'connection-lost', 12000)).trust.score, null)
})

test('deductions cap per signal, and cannot take a session below zero', () => {
  const rows = [accepted, start]
  const add = (kind, time) => rows.push(event(rows.length + 1, kind, time))
  for (let n = 0; n < 6; n++) {
    const t = 12000 + n * 40000
    add('question-window', t)
    add('focus', t + 1000)
    add('frame-empty', t + 12000)
    add('frame-multiple', t + 20000)
    add('frame-offset', t + 28000)
    add('frame-centered', t + 39000)
  }
  const close = time => command(99, 'session-complete', time)
  const result = interviewSessionActivity(view, [...rows, close(260000)])
  assert.deepEqual(Array.from(result.trust.rules, r => r.deduction), [20, 15, 20, 10])
  assert.equal(result.trust.score, 35)
  add('camera-off', 260000)
  add('camera-on', 830000)
  assert.equal(interviewSessionActivity(view, [...rows, close(840000)]).trust.score, 0)
})

test('optional frame reports remain separate and have no effect on device coverage', () => {
  const kinds = ['frame-empty', 'frame-single', 'frame-multiple', 'frame-check-off', 'frame-unavailable']
  const result = review(...kinds.map((kind, i) => event(i + 3, kind, 13000 + i * 1000, { text: 'Do not show' })),
    event(8, 'frame-multiple', 21000, { actor: 'panel:2' }), event(20, 'frame-single', 36000))
  assert.deepEqual(Array.from(result.frames, row => row.kind), kinds)
  assert.equal(result.frames.some(row => 'text' in row), false)
  assert.equal(result.reports.length, 0)
  assert.equal(result.coverage.percent, 100)
})

test('a blocked picker choice is neither a switch nor a published partial screen', () => {
  const result = review(event(3, 'screen-blocked-tab', 12000), event(4, 'screen-blocked-window', 13000),
    event(5, 'screen-blocked-unverified', 15000), event(6, 'screen-monitor', 16000))
  assert.equal(result.counts.screen, 0)
  assert.equal(result.counts.focus, 0)
  assert.equal(result.coverage.percent, 100)
  assert.equal(result.timeline.filter(row => row.kind.startsWith('screen-blocked-')).length, 3)
})

test('overlapping camera and screen interruptions are deducted once even if delivery was delayed or duplicated', () => {
  const result = review(event(6, 'camera-on', 17000, { createdAtUtc: at(25000) }), event(7, 'screen-monitor', 20000),
    event(5, 'screen-window', 14000), event(4, 'screen-off', 13000), event(3, 'camera-off', 12000),
    event(8, 'screen-tab', 23000), event(9, 'screen-monitor', 25000))
  assert.equal(result.reports.length, 3)
  assert.equal(result.counts.screen, 2)
  assert.equal(result.reports[0].elapsedMs, 5000)
  assert.equal(result.coverage.totalMs, 20000)
  assert.equal(result.coverage.coveredMs, 10000)
  assert.equal(result.coverage.percent, 50)
})

test('multiple guided sections are weighted by duration and omit panel conversation', () => {
  const result = review(event(3, 'camera-off', 12000), event(4, 'camera-on', 22000),
    event(20, 'questions-accepted', 50000), { ...command(21, 'session-ai', 50000), source: 'panel-section' },
    { ...command(22, 'questions-finished', 80000), source: 'configured-flow' }, command(23, 'session-complete', 90000))
  assert.equal(result.coverage.totalMs, 50000)
  assert.equal(result.coverage.coveredMs, 40000)
  assert.equal(result.coverage.percent, 80)
})

test('coverage stays unknown without both endpoints or an explicit acceptance for each guided section', () => {
  for (const rows of [[start, end], [accepted, start], [accepted, start, { ...end, createdAtUtc: '' }],
    [{ ...accepted, actor: 'panel:3' }, start, end], [accepted, start, end, command(20, 'session-ai', 50000), command(21, 'session-complete', 60000)]])
    assert.equal(interviewSessionActivity(view, rows).coverage, null)
  assert.equal(interviewSessionActivity({ ...view, status: 'Live' }, [accepted, start, end]).coverage, null)
  const interrupted = review(event(3, 'camera-off', 18000))
  assert.equal(interrupted.coverage, null)
  assert.equal(interrupted.reports[0].elapsedMs, undefined)
})

test('connection gaps, partial sharing and invalid offsets cannot invent covered time', () => {
  for (const kind of ['connection-lost', 'page-reload', 'media-connected', 'device-disconnected', 'screen-on', 'screen-tab'])
    assert.equal(review(event(3, kind, 15000)).coverage, null)
  for (const offsetMs of [0, null, 5000, 17000, 31000, 86_400_000])
    assert.equal(review(event(3, 'screen-off', 17000), event(4, 'screen-monitor', 20000, { offsetMs })).coverage, null)
  const restored = review(event(3, 'connection-lost', 15000), event(4, 'reconnected', 18000))
  assert.equal(restored.reports[0].elapsedMs, 3000)
  assert.equal(restored.coverage, null)
  assert.equal(review(event(20, 'screen-off', 28000, { createdAtUtc: at(32000) })).coverage, null)
})

test('live estimates include the open gap once, framing and switches stay separate', () => {
  const activity = interviewSessionActivity({ ...view, status: 'Live' }, [
    accepted, start, event(3, 'frame-check-on', 10500), event(4, 'question-window', 11000),
    event(5, 'focus', 12000), event(6, 'frame-multiple', 13000), event(7, 'camera-off', 15000),
    event(8, 'screen-off', 16000),
  ], Date.parse(at(20000) + 'Z'))
  assert.equal(activity.coverage.percent, 50)
  assert.equal(activity.framing.multiple, 1)
  assert.equal(activity.observed, true)
  assert.equal(activity.frameState, 'frame-multiple')
  assert.equal(activity.timeline.find(row => row.id === 4).elapsedMs, 1000)
  const multiple = activity.timeline.find(row => row.id === 6)
  assert.equal(multiple.ongoing, true)
  assert.equal(multiple.elapsedMs, 7000)
})

test('frame episodes use capture times and stop on recovery, pause or failure', () => {
  const result = review(event(3, 'frame-check-on', 11000), event(4, 'frame-offset', 12000, { createdAtUtc: at(19000) }),
    event(5, 'frame-centered', 16000), event(6, 'frame-multiple', 17000), event(7, 'frame-empty', 21000),
    event(8, 'frame-check-off', 25500), event(9, 'frame-unavailable', 26000))
  const row = id => result.timeline.find(r => r.id === id)
  assert.equal(row(3).elapsedMs, 14500)
  assert.equal(row(4).elapsedMs, 4000)
  assert.equal(row(6).elapsedMs, 4000)
  assert.equal(row(7).elapsedMs, 4500)
  assert.equal(result.framing.offset, 1)
  assert.equal(result.framing.empty, 1)
  assert.equal(result.coverage.percent, 100)
  assert.equal(review(event(3, 'frame-unavailable', 12000)).observed, false)
})

test('camera recovery followed by a late framing stop retains both intervals after questions finish', () => {
  const rows = [accepted, start, event(3, 'frame-check-on', 11000), event(4, 'camera-off', 14000),
    event(5, 'frame-check-off', 14000), event(6, 'camera-on', 16000), event(7, 'frame-check-on', 17000),
    event(8, 'frame-offset', 25000), { ...command(9, 'questions-finished', 36000), source: 'configured-flow' }]
  const beforeStop = interviewSessionActivity({ ...view, status: 'Live' }, rows, Date.parse(at(37000) + 'Z'))
  assert.equal(beforeStop.timeline.some(row => row.ongoing), false)
  assert.equal(beforeStop.timeline.find(row => row.id === 7).elapsedMs, undefined)
  const afterStop = interviewSessionActivity(view, [...rows,
    event(10, 'frame-check-off', 36000, { createdAtUtc: at(38000) }), command(11, 'session-complete', 42000)])
  const row = id => afterStop.timeline.find(r => r.id === id)
  assert.equal(row(3).elapsedMs, 3000)
  assert.equal(row(7).elapsedMs, 19000)
  assert.equal(row(8).elapsedMs, 11000)
  assert.equal(afterStop.coverage.coveredMs, 24000)
  assert.equal(afterStop.coverage.percent, beforeStop.coverage.percent)
})

test('a missing framing stop cannot be supplied by another page, participant or guided section', () => {
  const rows = [accepted, start, event(3, 'frame-check-on', 16000), end]
  for (const later of [
    [event(20, 'frame-check-off', 31000, { actor: 'panel:5' })],
    [event(20, 'frame-check-off', 31000, { offsetMs: null })],
    [event(20, 'page-reload', 31000), event(21, 'frame-check-off', 32000)],
    [event(20, 'questions-accepted', 31000), command(21, 'session-ai', 31000), event(22, 'frame-check-off', 32000)],
  ]) {
    const result = interviewSessionActivity(view, [...rows, ...later])
    assert.equal(result.timeline.find(row => row.id === 3).elapsedMs, undefined)
  }
})

test('timeline shows instantaneous events, turn timings and unknown durations without any text or foreign events', () => {
  const result = review(event(3, 'copy', 11000, { text: 'private' }), event(4, 'blur', 12000, { offsetMs: null }),
    event(5, 'focus', 15000), event(6, 'frame-multiple', 15500, { actor: 'panel:2' }),
    event(7, 'question', 16000, { source: 'bank:1', actor: 'ai-assistant' }),
    event(8, 'answer', 22000, { questionEventId: 7, offsetMs: null, text: 'private' }),
    event(9, 'frame-offset', 23000), event(10, 'focus', 24000, { interviewId: 321 }))
  assert.deepEqual(Array.from(result.timeline, row => row.id), [1, 2, 3, 4, 5, 7, 8, 9, 19])
  assert.equal(result.timeline.some(row => 'text' in row), false)
  assert.equal(result.timeline.find(row => row.id === 3).interval, undefined)
  assert.equal(result.timeline.find(row => row.id === 4).elapsedMs, undefined)
  assert.equal(result.timeline.find(row => row.id === 7).elapsedMs, 6000)
  assert.equal(result.timeline.find(row => row.id === 9).elapsedMs, undefined)
})
