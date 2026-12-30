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
    events, states, workers, timers, changes: ctx.exports.framingChanges(),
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

test('a time gap or a different reading breaks the run', () => {
  const { changes } = fixture()
  for (const [count, time] of [[0, 0], [0, 2000], [0, 4000], [0, 8900], [0, 10900], [2, 12900], [0, 14900]]) {
    assert.equal(changes(count, time), undefined)
  }
})

test('capture is serial and hidden tabs, stop and late results respect the activation boundary', async () => {
  const f = fixture()
  const stop = f.start()
  const worker = f.workers[0]
  worker.receive('ready')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(worker.sent, 1)
  assert.equal(f.timers.size, 1) // only a watchdog while the sample is in flight
  for (let i = 0; i < 4; i++) {
    worker.receive(0)
    await f.tick(2000)
  }
  assert.deepEqual(f.events, ['frame-empty'])
  f.hide(true)
  assert.equal(worker.stopped, true)
  assert.equal(f.timers.size, 0)
  f.hide(false)
  worker.receive('failed')
  assert.deepEqual(f.events, ['frame-empty', 'frame-check-off'])
  assert.equal(f.workers.length, 2)
  stop()
  stop()
  f.workers[1].receive(0)
  f.hide(true)
  f.hide(false)
  assert.equal(f.workers.length, 2)
  assert.equal(f.timers.size, 0)
  assert.deepEqual(f.events, ['frame-empty', 'frame-check-off', 'frame-check-off'])
})

test('missing camera preview and a failed worker signal technical unavailability, never a missing face', async () => {
  for (const failure of ['camera', 'worker']) {
    const f = fixture()
    const stop = f.start(() => undefined)
    const worker = f.workers[0]
    if (failure === 'camera') {
      worker.receive('ready')
      await f.tick(1000)
      await f.tick(10000)
    } else worker.onerror()
    assert.equal(worker.sent, 0)
    assert.equal(worker.stopped, true)
    assert.equal(f.states.at(-1), 'unavailable')
    assert.equal(f.timers.size, 0)
    stop()
    assert.deepEqual(f.events, ['frame-unavailable'])
  }
})
