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
