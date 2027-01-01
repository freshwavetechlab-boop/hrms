import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

const source = readFileSync(new URL('../src/services/interviewFrameCheck.ts', import.meta.url), 'utf8')
const js = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

function fixture() {
  const events = [], states = [], workers = [], timers = new Map()
  const doc = Object.assign(new EventTarget(), { hidden: false })
  let time = 0, id = 0
  const ctx = vm.createContext({
    exports: {}, document: doc, performance: { now: () => time },
    window: {
      setTimeout(fn, delay) { timers.set(++id, { fn, delay }); return id },
      clearTimeout(id) { timers.delete(id) },
    },
    createImageBitmap: async () => ({ close() {} }),
  })
  vm.runInContext(js, ctx)
  return {
    events, states, workers, timers, changes: ctx.exports.framingChanges(), reading: ctx.exports.frameReading, merge: ctx.exports.mergeFrameFaces,
    start(camera = () => ({ width: 640, height: 360 })) {
      return ctx.exports.startFrameCheck(camera, kind => events.push(kind), state => states.push(state), () => {
        const worker = {
          stopped: false, sent: 0,
          postMessage() { this.sent++ },
          terminate() { this.stopped = true },
          receive(data) { this.onmessage({ data }) },
        }
        workers.push(worker)
        return worker
      })
    },
    hide(hidden) { doc.hidden = hidden; doc.dispatchEvent(new Event('visibilitychange')) },
    async tick(delay) {
      const [id, timer] = [...timers].find(([, value]) => value.delay === delay)
      timers.delete(id)
      time += delay
      await timer.fn()
    },
  }
}

test('sustained observations only, no continual reports, recovery only after an episode', () => {
  const { changes } = fixture()
  const counts = [1, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 1, 1, 1, 2, 2, 2, 2, 2, 1, 1]
  const events = counts.map((n, i) => changes(n, 2000 * i)).filter(Boolean)
  assert.deepEqual(events, ['frame-empty', 'frame-single', 'frame-multiple', 'frame-single'])
})

test('a single off-centre face ends missing or multiple before the position grace period', () => {
  for (const count of [0, 2]) {
    const { changes } = fixture()
    const counts = [count, count, count, 1, ...Array(9).fill('offset')]
    const events = counts.map((n, i) => changes(n, i * 750))
    assert.equal(events[2], count === 0 ? 'frame-empty' : 'frame-multiple')
    assert.equal(events[4], 'frame-single')
    assert.equal(events[12], 'frame-offset')
    assert.equal(events.filter(Boolean).length, 3)
  }
})
test('a time gap or a different reading breaks the run', () => {
  const { changes } = fixture()
  for (const [count, time] of [[0, 0], [0, 750], [0, 4900], [0, 5650], [2, 6400], [0, 7150]]) {
    assert.equal(changes(count, time), undefined)
  }
})

test('only sustained off-centre observations produce a position report, at any resolution', () => {
  const { reading, changes } = fixture()
  const face = (x, y) => ({ boundingBox: { originX: x - 20, originY: y - 20, width: 40, height: 40 } })
  assert.equal(reading(800, 600, []), 0)
  assert.equal(reading(800, 600, [face(10, 100), face(300, 300)]), 2)
  assert.equal(reading(800, 600, [face(200, 150)]), 1)
  assert.equal(reading(800, 600, [face(650, 300)]), 'offset')
  assert.equal(reading(400, 300, [face(200, 240)]), 'offset')
  const readings = [1, 'offset', 'offset', 1, 'offset', 'offset', 'offset', 'offset', 'offset', 1, 1]
  assert.deepEqual(readings.map((n, i) => changes(n, i * 2000)).filter(Boolean), ['frame-offset', 'frame-centered'])
})

test('overlapping crops merge repeats of one face while preserving a smaller second face', () => {
  const { merge } = fixture()
  const faces = []
  const face = (x, y, size) => ({ boundingBox: { originX: x, originY: y, width: size, height: size } })
  merge(faces, [face(290, 100, 100)], 0, 0)
  merge(faces, [face(20, 104, 96)], 280, 0)
  assert.equal(faces.length, 1)
  merge(faces, [face(32, 18, 56)], 0, 50)
  assert.equal(faces.length, 2)
  assert.equal(faces[1].originY, 68)
})

test('brief movement stays unreported, with longer grace for off-centre than for empty frames', () => {
  const { changes } = fixture()
  for (let i = 0; i < 8; i++) assert.equal(changes('offset', i * 750), undefined)
  assert.equal(changes('offset', 6000), 'frame-offset')
  assert.equal(changes(0, 6750), undefined)
  assert.equal(changes(0, 7500), undefined)
  assert.equal(changes(0, 8250), 'frame-empty')
})

test('a hidden tab with a fresh camera still reports framing, and stop cancels late results', async () => {
  const f = fixture()
  const stop = f.start()
  const worker = f.workers[0]
  worker.receive('ready')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(worker.sent, 1)
  assert.equal(f.timers.size, 1) // only a watchdog while the sample is in flight
  f.hide(true)
  for (const reading of [2, 2, 2, 1, 1, 0, 0, 0]) {
    worker.receive(reading)
    await f.tick(750)
  }
  assert.deepEqual(f.events, ['frame-check-on', 'frame-multiple', 'frame-single', 'frame-empty'])
  assert.equal(worker.stopped, false)
  f.hide(false)
  stop()
  stop()
  worker.receive(0)
  f.hide(true)
  f.hide(false)
  assert.equal(worker.stopped, true)
  assert.equal(f.workers.length, 1)
  assert.equal(f.timers.size, 0)
  assert.deepEqual(f.events, ['frame-check-on', 'frame-multiple', 'frame-single', 'frame-empty', 'frame-check-off'])
})

test('stale previews pause checks until fresh data returns without reporting a missing face', async () => {
  const f = fixture()
  let fresh = true
  const stop = f.start(() => fresh ? { width: 640, height: 360 } : undefined)
  const worker = f.workers[0]
  worker.receive('ready')
  await new Promise(resolve => setImmediate(resolve))
  worker.receive(0)
  fresh = false
  await f.tick(750)
  for (let i = 0; i < 12; i++) await f.tick(1000)
  assert.equal(worker.sent, 1)
  assert.equal(f.states.at(-1), 'paused')
  fresh = true
  await f.tick(1000)
  worker.receive(1)
  assert.deepEqual(f.events, ['frame-check-on', 'frame-check-off', 'frame-check-on'])
  stop()
})

test('failed or stalled workers report unavailability, never a missing face', async () => {
  for (const failure of ['stalled', 'worker']) {
    const f = fixture()
    const stop = f.start()
    const worker = f.workers[0]
    if (failure === 'stalled') {
      worker.receive('ready')
      await f.tick(10000)
    } else worker.onerror()
    assert.equal(worker.stopped, true)
    assert.equal(f.states.at(-1), 'unavailable')
    assert.equal(f.timers.size, 0)
    stop()
    assert.deepEqual(f.events, ['frame-unavailable'])
  }
})
