import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
const context = vm.createContext({ exports: {}, Date, Error, Number, String, JSON, Set })
vm.runInContext(ts.transpileModule(readFileSync(new URL('../src/services/interviewEventBuffer.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, context)
const { InterviewEventBuffer } = context.exports
const id = '00000000-0000-4000-8000-000000000001'
function fixture(send = async () => {}) {
  let now = 1000, message = ''
  const values = new Map(), storage = { getItem: k => values.get(k), setItem: (k,v) => values.set(k,v), removeItem: k => values.delete(k) }
  const options = { key: 'fingerprint', storage, send, now: () => now, uuid: () => id, onStatus: m => { message = m } }
  return { queue: new InterviewEventBuffer(options), options, values, advance: ms => { now += ms }, message: () => message }
}
test('an older API rejecting framing or blocked picker events cannot stop the browser queue', async () => {
  const sent = []
  const f = fixture(async e => {
    sent.push(e.kind)
    if (e.kind === 'frame-check-on' || e.kind.startsWith('screen-blocked-')) throw { status: 400 }
  })
  const events = ['screen-blocked-tab', 'screen-blocked-window', 'screen-blocked-unverified', 'screen-monitor', 'frame-check-on', 'frame-offset', 'frame-centered', 'question-hidden']
  for (const kind of events) {
    f.queue.enqueue(kind)
    await f.queue.flush()
    f.advance(1000)
  }
  assert.deepEqual(sent, events)
  assert.equal(f.message(), '')
})
test('a late optional framing status after a human handoff does not disable future device reports', async () => {
  const sent = []
  const f = fixture(async e => {
    sent.push(e.kind)
    if (e.kind === 'frame-check-off') throw { status: 403 }
  })
  f.queue.enqueue('frame-check-off')
  f.queue.enqueue('camera-off')
  await f.queue.flush()
  f.advance(1000)
  await f.queue.flush()
  assert.deepEqual(sent, ['frame-check-off', 'camera-off'])
  assert.equal(f.message(), '')
})
test('normal focus and device events drain silently without a countdown', async () => {
  const sent = []
  const f = fixture(async e => sent.push(e.kind))
  const events = ['blur', 'visibility-hidden', 'focus']
  for (const kind of events) {
    f.queue.enqueue(kind)
    assert.equal(f.message(), '')
  }
  for (let i = 1; i <= events.length; i++) {
    await f.queue.flush()
    assert.equal(f.message(), '')
    assert.deepEqual(sent, events.slice(0, i))
    f.advance(1000)
  }
  assert.equal(f.values.size, 0)
})
test('an acknowledged in-flight event is not reported lost when the host ends the call', async () => {
  let confirm
  const f = fixture(() => new Promise(resolve => { confirm = resolve }))
  f.queue.enqueue('blur')
  const flight = f.queue.flush(true, true)
  f.queue.close()
  f.queue.close()
  f.queue.enqueue('connection-lost')
  assert.equal(f.message(), '')
  confirm()
  await flight
  assert.equal(f.message(), '')
  assert.equal(f.values.size, 0)
})
test('close counts only unacknowledged browser activity and never sends more events', async () => {
  let confirm, sent = 0
  const f = fixture(() => new Promise(resolve => { sent++; confirm = resolve }))
  f.queue.enqueue('focus')
  f.queue.enqueue('visibility-visible')
  const flight = f.queue.flush(true, true)
  f.queue.close()
  confirm()
  await flight
  assert.equal(sent, 1)
  assert.match(f.message(), /^1 browser activity event could not be confirmed/)
  assert.match(f.message(), /answers are saved separately/)
  assert.equal(f.values.size, 0)
})
test('bursts drain promptly in order, with sustained traffic capped below the API limit', async () => {
  const sent = []
  const f = fixture(async e => sent.push(e.kind))
  f.advance(5000)
  const events = ['visibility-hidden', 'blur', 'focus', 'visibility-visible', 'microphone-on']
  events.forEach(e => f.queue.enqueue(e))
  await f.queue.flush(true, true)
  assert.deepEqual(sent, events.slice(0, 4))
  f.advance(600)
  await f.queue.flush(true, true)
  assert.deepEqual(sent, events)
  f.queue.close()
  assert.equal(f.message(), '')
})
test('offline activity shows a stable notice and resumes delivery when online', async () => {
  let calls = 0
  const f = fixture(async () => { calls++ })
  f.queue.enqueue('connection-lost')
  await f.queue.flush(false)
  const notice = f.message()
  assert.match(notice, /pending sync/)
  f.queue.enqueue('blur')
  await f.queue.flush(false)
  assert.equal(f.message(), notice)
  assert.equal(calls, 0)
  await f.queue.flush(true)
  assert.equal(f.message(), '')
  f.advance(1000)
  await f.queue.flush(true)
  assert.equal(calls, 2)
  assert.equal(f.values.size, 0)
})
test('network failure and reload retry the same saved id without answer or token data', async () => {
  const sent = []; let fail = true
  const f = fixture(async e => { sent.push(e); if (fail) throw Error('offline') })
  f.queue.enqueue('blur', 200); f.queue.enqueue('answer'); await f.queue.flush()
  assert.equal(sent.length, 1); assert.match(f.message(), /pending sync/)
  const persisted = f.values.get('fingerprint')
  assert(!/answer|token|text/i.test(persisted))
  f.queue.dispose(); fail = false; f.advance(6000)
  const reloaded = new InterviewEventBuffer(f.options); await reloaded.flush()
  assert.equal(sent[1].eventKey, sent[0].eventKey); assert.equal(f.values.size, 0)
})
test('429 backs off a full minute and duplicate flush calls cannot race', async () => {
  let calls = 0
  const f = fixture(async () => { calls++; throw Object.assign(Error(), { status: 429 }) })
  f.queue.enqueue('focus'); await Promise.all([f.queue.flush(), f.queue.flush()])
  f.advance(59000); await f.queue.flush(); assert.equal(calls, 1)
  f.advance(1001); await f.queue.flush(); assert.equal(calls, 2)
})
test('revoked links and closed sessions drop pending events and stop retrying visibly', async () => {
  for (const status of [401, 403, 404, 409, 410]) {
    let calls = 0; const f = fixture(async () => { calls++; throw { status } })
    f.queue.enqueue('blur'); await f.queue.flush(); f.advance(120000); await f.queue.flush()
    assert.equal(calls, 1); assert.equal(f.values.size, 0); assert.match(f.message(), /could not be confirmed/)
  }
})
test('queue and lifetime are bounded and storage errors preserve memory-only warnings', async () => {
  const f = fixture(); for (let i = 0; i < 101; i++) f.queue.enqueue('paste')
  assert.equal(JSON.parse(f.values.get('fingerprint')).length, 100); assert.match(f.message(), /could not be confirmed/)
  f.advance(4 * 60 * 60 * 1000 + 1); new InterviewEventBuffer(f.options); assert.equal(f.values.size, 0)
  const q = new InterviewEventBuffer({ ...f.options, storage: undefined }); q.enqueue('copy')
  assert.match(f.message(), /Temporary memory only/)
})
test('persisted browser storage is untrusted and arbitrary extra payloads are stripped', () => {
  const f = fixture()
  f.values.set('fingerprint', JSON.stringify([{ eventKey: id, kind: 'blur', capturedAt: 1000, token: 'secret', text: 'clipboard' }, { eventKey: id, kind: 'answer', capturedAt: 1000 }]))
  new InterviewEventBuffer(f.options)
  const persisted = f.values.get('fingerprint'); assert(!/secret|clipboard|answer/.test(persisted)); assert.equal(JSON.parse(persisted).length, 1)
})
