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
  return { ...context.exports, media, start, results, stream, get tap() { return tap }, get recorder() { return recorder }, get timeout() { return timeout } }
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

test('interruption ignores short clicks, hum, hiss and low echo, then preserves the first syllable in a mono WAV', async () => {
  const t = load()
  let recording
  const release = t.interruptOnSpeech(t.media, () => .68, frames => {
    recording = t.recordMeetingAnswer(t.media, 15, clip => t.results.push(clip), frames)
  })
  const send = (amp, hz = 200) => {
    const pcm = Int16Array.from({length: 320}, (_, i) => amp * Math.sin(i * Math.PI * hz / 8000))
    t.tap.frame(pcm)
    pcm.fill(0) // the actual sender transfers and detaches its source buffer
  }
  for (let i = 0; i < 18; i++) send(640, 280)
  for (let i = 0; i < 18; i++) send(3800, 50)
  for (let i = 0; i < 18; i++) send(2800, 4800)
  for (let i = 0; i < 3; i++) send(3800)
  for (let i = 0; i < 12; i++) send(0)
  assert.equal(recording, undefined)
  for (let i = 0; i < 8; i++) send(1900 + i * 180)
  assert.ok(recording)
  release()
  assert.equal(t.timeout.delay, 14760)
  for (let i = 0; i < 16; i++) send(2900)
  for (let i = 0; i < 70; i++) send(0)
  recording.finish()
  assert.equal(t.results.length, 1)
  assert.equal(t.results[0].type, 'audio/wav')
  const wav = new DataView(await t.results[0].arrayBuffer())
  assert.equal(wav.getUint32(24, true), 16000)
  assert.equal(wav.getUint16(22, true), 1)
  assert.equal(wav.getUint32(40, true), 98 * 640)
  assert.equal(wav.getInt16(44 + 4 * 640 + 40, true), 1900)
  assert.equal(t.timeout, undefined)
  assert.equal(t.tap, undefined)
})

test('cancelling the interruption monitor or muting mid-answer never delivers audio', () => {
  const t = load()
  const release = t.interruptOnSpeech(t.media, () => 0, assert.fail)
  t.tap.frame(new Int16Array(320))
  release()
  assert.equal(t.tap, undefined)
  const answer = t.recordMeetingAnswer(t.media, 30, value => t.results.push(value), [new Int16Array(320)])
  t.tap.cancel()
  answer.finish()
  assert.equal(t.tap, undefined)
  assert.equal(t.timeout, undefined)
  assert.equal(t.results.length, 1)
  assert.match(t.results[0].message, /discarded/)
})

test('interrupted answers can use the entire 15-minute allowance under the speech upload cap', async () => {
  const t = load()
  const pcm = new Int16Array(320).fill(3500)
  t.recordMeetingAnswer(t.media, 900, value => t.results.push(value), [pcm])
  for (let i = 1; i < 45000; i++) t.tap.frame(pcm)
  assert.equal(t.results.length, 1)
  assert.ok(t.results[0].size < 12 * 1024 * 1024)
  const header = new DataView(await t.results[0].slice(0, 44).arrayBuffer())
  assert.equal(header.getUint32(40, true) / header.getUint32(28, true), 900)
})
