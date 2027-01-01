import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

const context = vm.createContext({ exports: {} })
for (const file of ['frevMeetGuide', 'interviewEventBuffer']) {
  vm.runInContext(ts.transpileModule(readFileSync(new URL('../src/services/' + file + '.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, context)
}
const { guidedActivity, timeLeft, InterviewEventBuffer } = context.exports
const candidate = kind => ({ kind, actor: 'candidate', source: 'candidate-reported', createdAtUtc: '2026-01-01T00:00:00Z' })
const server = kind => ({ kind, source: 'server' })
test('only confirmed switches count and intro, panel, blur and resize never produce warnings', () => {
  const events = [candidate('blur'), candidate('window-resized'), candidate('tab-warning'), server('session-ai'),
    { ...candidate('camera-off'), actor: 'panel:1' }, candidate('screen-window'), candidate('blur'), candidate('window-resized')]
  const status = guidedActivity(events)
  assert.equal(status.warnings, 0)
  assert.equal(status.camera, '')
  assert.equal(status.focus, 'Focus lost')
  assert.equal(status.screen, 'Window only')
  assert.ok(status.lastChange)
  events.push(candidate('focus'), candidate('screen-monitor'), server('tab-warning'), server('tab-warning'), server('session-human'), server('session-ai'))
  assert.equal(guidedActivity(events).warnings, 2)
  assert.equal(guidedActivity(events).screen, 'Full screen')
  assert.equal(guidedActivity(events).focus, '')
})
test('rejected picker choices are visible while waiting and clear on a valid share without a switch warning', () => {
  const events = [server('questions-requested')]
  for (const [choice, label] of [['tab', 'Tab blocked'], ['window', 'Window blocked'], ['unverified', 'Unverified share blocked']]) {
    events.push(candidate('screen-blocked-' + choice))
    assert.equal(guidedActivity(events).screen, label)
    assert.equal(guidedActivity(events).warnings, 0)
  }
  events.push(candidate('screen-monitor'), server('session-ai'))
  assert.equal(guidedActivity(events).screen, 'Full screen')
  assert.equal(guidedActivity(events).warnings, 0)
})
test('the confirmed deadline drives countdown including after extension', () => {
  const now = Date.now()
  const end = s => new Date(now + s * 1000).toISOString()
  assert.equal(timeLeft(end(120), now).text, '2:00')
  assert.equal(timeLeft(end(120 + 600), now).text, '12:00')
  assert.equal(timeLeft(end(-1), now).text, '0:00')
})
test('a terminal switch suppresses late focus reports when the server ends the room', async () => {
  const sent = [], storage = {getItem(){},setItem(){},removeItem(){}}
  const q = new InterviewEventBuffer({ storage, uuid: () => '0'.repeat(36), onStatus: value => assert.equal(value,''),
    send: async e => { sent.push(e.kind); q.endRoom() } })
  q.enqueue('question-hidden')
  q.enqueue('visibility-visible')
  await q.flush(true, true)
  q.enqueue('focus')
  await q.flush(true, true)
  assert.deepEqual(sent, ['question-hidden'])
})

test('guided questions issue one report per away period across window blur, tab hiding and minimize', () => {
  let focused = true, work
  const doc = Object.assign(new EventTarget(), { hidden: false, hasFocus: () => focused })
  const win = Object.assign(new EventTarget(), {
    clearTimeout() { work = undefined }, setTimeout(fn) { work = fn; return 1 },
  })
  context.window = win
  context.document = doc
  const sent = []
  const stop = context.exports.watchInterviewSwitches(kind => sent.push(kind))
  function focus(value) {
    focused = value
    win.dispatchEvent(new Event(value ? 'focus' : 'blur'))
  }
  function hide(value) {
    doc.hidden = value
    doc.dispatchEvent(new Event('visibilitychange'))
  }
  focus(false); focus(true); work?.()
  assert.deepEqual(sent, [])
  focus(false); work()
  hide(true); hide(false); focus(true)
  assert.deepEqual(sent, ['question-window'])
  focus(false); hide(true); work?.()
  hide(false); focus(true)
  assert.deepEqual(sent, ['question-window', 'question-hidden'])
  focus(false); stop(); work?.(); hide(true)
  assert.equal(sent.length, 2)
  const warning = { ...server('tab-warning'), text: 'Window focus lost. Warning 1 of 3.' }
  const state = guidedActivity([server('session-ai'), candidate('question-window'), warning])
  assert.equal(state.focus, 'Window focus lost')
  assert.equal(state.warningText, warning.text)
  assert.equal(state.warnings, 1)
})
