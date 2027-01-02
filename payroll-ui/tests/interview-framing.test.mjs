import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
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
    events, states, workers, timers, changes: ctx.exports.framingChanges(), reading: ctx.exports.frameReading,
    merge: ctx.exports.mergeFrameFaces, crops: ctx.exports.frameCrops,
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

test('a bounded set of overlapping tiles covers landscape, portrait, wide and square previews', () => {
  const { crops } = fixture()
  assert.equal(crops(100, 60).length, 0)
  for (const [width, height] of [[640, 360], [360, 640], [480, 480], [641, 481], [1440, 480]]) {
    const tiles = crops(width, height)
    assert.ok(tiles.length <= 6)
    const { side } = tiles[0]
    for (const [key, length] of [['x', width], ['y', height]]) {
      const starts = [...new Set(tiles.map(tile => tile[key]))]
      assert.equal(starts[0], 0)
      assert.equal(starts.at(-1) + side, length)
      for (let i = 1; i < starts.length; i++) assert.ok(starts[i] - starts[i - 1] < side)
    }
  }
})

test('an incomplete detection on a tile edge or invalid geometry cannot create a second face', () => {
  const { merge } = fixture()
  const faces = [{ originX: 250, originY: 150, width: 100, height: 100 }]
  for (const [originX, originY] of [[-20, 60], [80, 115], [110, 70], [70, -25], [50, NaN]]) {
    merge(faces, [{ boundingBox: { originX, originY, width: 40, height: 40 } }], 0, 0, 128)
  }
  assert.equal(faces.length, 1)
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

test('the bundled detector finds a small second portrait without double-counting the first', {
  skip: !process.env.FREVO_PLAYWRIGHT_MODULE, timeout: 45000,
}, async t => {
  const { chromium } = await import(pathToFileURL(process.env.FREVO_PLAYWRIGHT_MODULE).href)
  const { build } = await import('vite')
  // Compile the actual worker in memory. Serve only this bundle and the local
  // FrevoPilot artwork to a blank browser, with no live camera or network.
  const { output } = await build({
    configFile: false, publicDir: false, logLevel: 'error', root: fileURLToPath(new URL('../', import.meta.url)),
    build: { write: false, rollupOptions: { input: fileURLToPath(new URL('../src/services/interviewFrame.worker.ts', import.meta.url)),
      output: { entryFileNames: 'worker.js' } } },
  })
  const browser = await chromium.launch({ headless: true, executablePath: process.env.FREVO_CHROMIUM_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const origin = 'https://framing.test/'
  await page.route('**/*', route => {
    const url = route.request().url()
    if (url === origin) return route.fulfill({ contentType: 'text/html', body: '<body></body>' })
    if (url === origin + 'face.webp') return route.fulfill({
      contentType: 'image/webp', body: readFileSync(new URL('../public/assets/frevopilot-face.webp', import.meta.url)),
    })
    const entry = output.find(item => origin + item.fileName === url)
    if (!entry) return route.abort()
    const contentType = url.endsWith('.js') ? 'text/javascript' : url.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream'
    return route.fulfill({ contentType, body: entry.type === 'chunk' ? entry.code : Buffer.from(entry.source) })
  })
  await page.goto(origin)
  const readings = await page.evaluate(async () => {
    const worker = new Worker('/worker.js', { type: 'module' })
    const next = () => new Promise((resolve, reject) => {
      worker.onmessage = event => resolve(event.data)
      worker.onerror = event => reject(new Error(event.message))
    })
    if (await next() !== 'ready') throw new Error('Framing worker failed to load')
    const image = new Image()
    image.src = '/face.webp'
    await image.decode()
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    const results = []
    for (const [width, height, size] of [[640, 360, 50], [320, 180, 25], [202, 360, 28], [400, 400, 55]]) {
      canvas.width = width
      canvas.height = height
      const main = Math.min(width, height) < 320 ? 72 : 130
      const readings = []
      for (const x of [null, 0, 0.15, 0.29, 0.71, 0.85]) {
        ctx.fillStyle = '#8194a2'
        ctx.fillRect(0, 0, width, height)
        if (x !== null) ctx.drawImage(image, 0, 0, 362, 362, (width - main) / 2, (height - main) / 2, main, main)
        if (x) ctx.drawImage(image, 0, 362, 362, 362, x * width - size / 2, height * 0.42 - size / 2, size, size)
        const data = await createImageBitmap(canvas)
        const message = next()
        worker.postMessage(data, [data])
        readings.push(await message)
      }
      results.push(readings)
    }
    worker.terminate()
    return results
  })
  for (const result of readings) assert.deepEqual(result, [0, 1, 2, 2, 2, 2])
})
