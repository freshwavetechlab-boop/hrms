import assert from 'node:assert/strict'
import { test } from 'node:test'
import { replayActivity, activeReplayMarker } from '../src/services/interviewReplayActivity.ts'

const time = n => new Date(Date.UTC(2027, 0, 1) + n * 1000).toISOString().slice(0, -1)
const view = { interviewId: 40, applicationId: 1, status: 'Completed', startedAtUtc: time(0),
  configuration: { mode: 'Hybrid' }, isCandidate: false, transcriptionConsent: true }
const browser = (id, kind, at, extras) => ({ id, kind, interviewId: 40, createdAtUtc: time(at),
  offsetMs: at * 1000, actor: 'candidate', source: 'candidate-reported', text: 'never display', ...extras })
const server = (id, kind, at, extras) => browser(id, kind, at, { actor: 'server', source: 'server', ...extras })
const start = [browser(1, 'questions-accepted', 6), server(2, 'session-ai', 6)]

test('three linked warnings and room closure give four deductions, one per absence', () => {
  const rows = [...start]
  for (let n = 0; n < 4; n++) {
    const t = 10 + n * 10, id = 3 + n * 5
    rows.push(browser(id, 'blur', t), browser(id + 1, n % 2 ? 'question-window' : 'question-hidden', t),
      server(id + 2, n === 3 ? 'tab-limit-reached' : 'tab-warning', t + .1, { eventKey: 'switch:' + (id + 1) }))
    if (n < 3) rows.push(browser(id + 3, 'question-window', t + .2), browser(id + 4, 'focus', t + 3))
  }
  const { markers, score } = replayActivity(rows.reverse(), time(4), view)
  assert.equal(score, 80)
  const switches = markers.filter(m => m.deduction != null)
  assert.deepEqual(switches.map(m => m.at), [6, 16, 26, 36])
  assert.deepEqual(switches.map(m => m.deduction), [5, 5, 5, 5])
  assert.deepEqual(switches.map(m => m.detail), ['Warning 1 of 3', 'Warning 2 of 3', 'Warning 3 of 3', 'Room closed · fourth switch'])
  assert.equal(switches[0].elapsedMs, 3000)
  assert.equal(markers.filter(m => m.tone !== 'activity').length, 4)
  assert.equal(activeReplayMarker(markers, 5.99, 50), undefined)
  assert.equal(activeReplayMarker(markers, 6, 50), switches[0])
  assert.equal(activeReplayMarker(markers, 10, 50), undefined)
  assert.equal(activeReplayMarker(markers, 36, 50)?.tone, 'closed')
  assert.equal(activeReplayMarker(markers, 36, 35), undefined)
})

test('delayed warning uses server time without double counting the candidate switch', () => {
  const rows = [...start, browser(3, 'question-hidden', 20, { createdAtUtc: time(50) }),
    server(4, 'tab-warning', 50, { eventKey: 'switch:3', text: 'Tab hidden. Warning 2 of 3.' }),
    browser(5, 'focus', 23), server(6, 'session-complete', 58, { actor: 'panel:12' })]
  const { markers } = replayActivity(rows, time(10), view)
  assert.equal(activeReplayMarker(markers, 10, 60)?.deduction, 5)
  assert.equal(activeReplayMarker(markers, 40, 60)?.label, 'Warning 2 of 3')
  assert.equal(activeReplayMarker(markers, 40, 60)?.deduction, undefined)
  assert.equal(activeReplayMarker(markers, 48, 60)?.detail, 'Ended by host')
  assert.equal(markers.some(m => m.at < 0), true)
})

test('a framing signal cannot obscure a recent switch warning and a raw blur never creates one', () => {
  const rows = [...start, browser(3, 'blur', 9), browser(4, 'question-window', 10),
    server(5, 'tab-warning', 10.1, { eventKey: 'switch:4' }), browser(6, 'frame-empty', 12)]
  const { markers } = replayActivity(rows, time(0), view)
  assert.equal(activeReplayMarker(markers, 9.1, 60), undefined)
  assert.equal(activeReplayMarker(markers, 13, 60)?.id, 4)
  assert.equal(activeReplayMarker(markers, 14, 60)?.id, 6)
})

test('framing deductions use the same cap and time rules as the session review', () => {
  const rows = [...start, browser(3, 'frame-empty', 7), browser(4, 'frame-empty', 9),
    browser(5, 'frame-multiple', 10), browser(6, 'frame-offset', 15),
    server(7, 'session-human', 38), browser(8, 'frame-check-off', 55),
    browser(9, 'frame-empty', 58), browser(10, 'screen-blocked-window', 59)]
  const { markers, score } = replayActivity(rows, time(0), view)
  assert.deepEqual(markers.map(m => m.deduction).filter(n => n != null), [3, 5, 3])
  assert.equal(score, 89)
  assert.equal(markers.find(m => m.id === 10)?.tone, 'activity')
  assert.equal(markers.some(m => m.id === 4), false)
})

test('untrusted, cross-interview and non-panel activity cannot create warning markers', () => {
  const rows = [...start, browser(3, 'tab-limit-reached', 10), server(4, 'tab-warning', 11, { interviewId: 92 }),
    browser(5, 'question-window', 12, { actor: 'panel:1' }), server(6, 'note', 15)]
  const { markers } = replayActivity(rows, time(0), view)
  assert.deepEqual(markers.map(m => m.id), [1, 2])
  assert.equal(JSON.stringify(markers).includes('never display'), false)
  assert.equal(replayActivity(rows, time(0), { ...view, isCandidate: true }).markers.length, 0)
  assert.equal(replayActivity(rows, 'not-a-date', view).markers.length, 0)
})
