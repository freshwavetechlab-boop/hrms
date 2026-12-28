import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

const source = readFileSync(new URL('../src/services/frevMeetInterview.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

function load() {
  const stream = { active: true }
  let tap, recorder, timeout
  const results = []
  const media = { answerInput: () => ({ stream, observe(frame, cancel) {
    tap = { frame, cancel }
    return () => { tap = undefined }
  } }) }
  class MediaRecorder {
    static isTypeSupported(type) { return type === 'audio/webm;codecs=opus' }
    constructor(source) { assert.equal(source, stream); recorder = this }
    start() { this.state = 'recording' }
    stop() {
      this.state = 'inactive'
      this.ondataavailable?.({ data: new Blob(['fake audio']) })
      this.onstop?.()
    }
  }
  const context = vm.createContext({ exports: {}, Blob, MediaRecorder, window: {
    setTimeout(fn, delay) { timeout = { fn, delay }; return 1 },
    clearTimeout() { timeout = undefined },
  } })
  vm.runInContext(compiled, context)
  const start = () => context.exports.recordMeetingAnswer(media, 15, result => results.push(result))
  return { ...context.exports, start, results, stream, get tap() { return tap }, get recorder() { return recorder }, get timeout() { return timeout } }
}

test('a follow-up has a separate answer, never counts as a new main question', () => {
  const { interviewTurn } = load()
  const events = [{ id: 1, kind: 'question' }, { id: 2, kind: 'answer', questionEventId: 1 },
    { id: 3, kind: 'question', questionEventId: 1 }, { id: 4, kind: 'answer', questionEventId: 1 }]
  const current = interviewTurn(events)
  assert.equal(current.count, 1)
  assert.equal(current.question.id, 3)
  assert.equal(current.answer, undefined)
  events.push({ id: 5, kind: 'answer', questionEventId: 3 }, { id: 6, kind: 'ai-error' })
  assert.equal(interviewTurn(events).answer.id, 5)
  assert.equal(interviewTurn(events).failed, true)
  events.push({ id: 7, kind: 'ai-retry' }, { id: 8, kind: 'questions-finished' })
  assert.equal(interviewTurn(events).failed, false)
  assert.equal(interviewTurn(events).finished, true)
  events.push({ id: 9, kind: 'session-ai' }, { id: 10, kind: 'question' }, { id: 11, kind: 'answer-timeout', questionEventId: 10 })
  assert.equal(interviewTurn(events).timedOut, true)
  assert.equal(interviewTurn(events).finished, false)
  assert.equal(interviewTurn(events).count, 2)
})

test('room audio tap waits through silence and short pauses then produces one reviewable draft', () => {
  const t = load(), turn = t.start()
  const feed = (n, value) => { for (let i = 0; i < n; ++i) t.tap.frame(new Int16Array(320).fill(value)) }
  feed(180, 0); feed(3, 5000); feed(130, 20)
  feed(20, 3600); feed(60, 20); feed(20, 1800); feed(119, 20)
  assert.equal(t.results.length, 0)
  feed(1, 0)
  turn.finish()
  assert.equal(t.results.length, 1)
  assert.equal(t.results[0].type, 'audio/webm;codecs=opus')
  assert.equal(t.tap, undefined)
  assert.equal(t.timeout, undefined)
  assert.equal(t.stream.active, true)
})

test('mute discards the current clip, cancellation cannot deliver late audio, time limit finishes once', () => {
  const t = load()
  t.start()
  t.tap.cancel()
  assert.match(t.results[0].message, /discarded/)
  assert.equal(t.recorder.state, 'inactive')
  const abandoned = t.start()
  abandoned.cancel()
  assert.equal(t.results.length, 1)
  assert.equal(t.tap, undefined)
  const current = t.start()
  assert.equal(t.timeout.delay, 15000)
  t.timeout.fn()
  current.finish()
  assert.equal(t.results.length, 2)
  assert.ok(t.results[1] instanceof Blob)
})
