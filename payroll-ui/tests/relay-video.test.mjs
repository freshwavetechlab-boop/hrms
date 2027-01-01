import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const source = readFileSync(new URL('../../shared/RelayVideo.ts', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
})

function camera() {
  const track = { readyState: 'live', stop() { this.readyState = 'ended' } }
  return { track, getTracks: () => [track], getVideoTracks: () => [track] }
}

function harness({ stall = false, display, onCamera, onScreenBlocked } = {}) {
  const stream = camera()
  const player = Object.assign(new EventTarget(), {
    readyState: 2, videoWidth: 2, videoHeight: 2,
    play: () => stall ? new Promise(() => {}) : Promise.resolve(),
  })
  const formats = [], sent = []
  let output, tick
  const states = {}
  const exports = {}
  runInNewContext(outputText, {
    exports, AbortController, performance,
    navigator: { mediaDevices: { getUserMedia: async options => { onCamera?.(options); return stream }, getDisplayMedia: display } },
    document: { createElement: tag => tag === 'video' ? player : { getContext: () => ({}) } },
    window: { clearTimeout, setTimeout, setInterval: fn => { tick = fn; return 1 }, clearInterval: () => {} },
    VideoEncoder: class {
      state = 'configured'
      constructor(options) { output = options.output }
      reset() {}
      configure({ width, height }) { formats.push([width, height]) }
      close() {}
    },
  })
  const video = new exports.RelayVideo({
    canSend: () => true, send: packet => { sent.push(packet); return true },
    onRemote: () => {},
    onScreenBlocked,
    onLocal: (name, state) => { states[name] = state },
  })
  return { video, stream, player, formats, states, sent, tick: () => tick(), encode: chunk => output(chunk), ...exports }
}

test('FrevDesk restores active sources before frames, drops stale frames and respects Stop during recovery', async () => {
  const screen = camera()
  let picks = 0
  const { video, player, stream, states, sent, encode } = harness({ display: async () => { picks++; return screen } })
  player.videoWidth = 1280
  player.videoHeight = 720
  await video.start('camera')
  await video.start('screen')
  video.peerChanged(false)
  assert.equal(screen.track.readyState, 'live')
  assert.equal(states.camera, 'active')
  video.peerChanged(true)
  assert.equal(picks, 1)
  assert.deepEqual(sent.slice(-2).map(p => JSON.parse(p).source), ['camera', 'screen'])
  encode({ type: 'key', timestamp: 1, byteLength: 10, copyTo() {} })
  assert.equal(sent.length, 4)
  video.peerChanged(false)
  video.stop('screen')
  video.peerChanged(true)
  assert.equal(JSON.parse(sent.at(-1)).source, 'camera')
  assert.equal(screen.track.readyState, 'ended')
  video.reset()
  assert.equal(stream.track.readyState, 'ended')
})

test('FrevMeet honors a chosen camera and FrevDesk still uses the system default', async () => {
  for (const id of [undefined, 'second-camera']) {
    let request
    const { video, player } = harness({ onCamera: options => { request = options } })
    player.videoWidth = 640
    player.videoHeight = 480
    await video.start('camera', id)
    assert.equal(request.video.deviceId?.exact, id)
    assert.equal('deviceId' in request.video, !!id)
    video.reset()
  }
})

test('oversize desktop keys downscale within the same capture without restarting the picker', async () => {
  const screen = camera()
  const { video, player, formats, states, encode } = harness({ display: async () => screen })
  player.videoWidth = 1920
  player.videoHeight = 1080
  await video.start('screen')
  encode({ type: 'key', byteLength: 60001 })
  encode({ type: 'key', byteLength: 50000, copyTo() {} })
  assert.deepEqual(formats, [[1280, 720], [960, 540]])
  assert.equal(states.screen, 'active')
  assert.equal(screen.track.readyState, 'live')
  video.reset()
  assert.equal(screen.track.readyState, 'ended')
})

test('a 2x2 camera placeholder must never determine VP8 dimensions', async () => {
  const { video, player, formats } = harness()
  const start = video.start('camera')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(formats.length, 0)
  player.videoWidth = 640
  player.videoHeight = 480
  player.dispatchEvent(new Event('resize'))
  await start
  assert.deepEqual(formats, [[480, 360]])
  video.reset()
})

test('end or disconnect releases a camera even when play never settles', async () => {
  const { video, player, stream, formats } = harness({ stall: true })
  const start = video.start('camera')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(player.srcObject, stream)
  video.reset()
  await start
  assert.equal(stream.track.readyState, 'ended')
  assert.equal(player.srcObject, null)
  assert.equal(formats.length, 0)
})

test('camera can stop during the screen picker and a late screen grant is released', async () => {
  let grant
  const { video, player, states, stream } = harness({
    display: () => new Promise(resolve => { grant = resolve }),
  })
  player.videoWidth = 640
  player.videoHeight = 480
  await video.start('camera')
  const pending = video.start('screen')
  video.stop('camera')
  assert.equal(stream.track.readyState, 'ended')
  assert.equal(states.screen, 'starting')
  video.reset()
  const screen = camera()
  grant(screen)
  await pending
  assert.equal(screen.track.readyState, 'ended')
  assert.equal(states.screen, 'off')
})

test('video packets avoid the 640-byte voice frame size', () => {
  const { packVideo, unpackVideo } = harness()
  const packet = packVideo('screen', { byteLength: 632, type: 'key', copyTo: bytes => bytes.fill(42) })
  assert.equal(packet.byteLength, 641)
  const decoded = unpackVideo(packet)
  assert.equal(decoded.source, 'screen')
  assert.equal(decoded.key, true)
  assert.equal(decoded.data.length, 632)
  assert.equal(decoded.data[631], 42)
  assert.equal(unpackVideo(new ArrayBuffer(640)), undefined)
})

test('a required monitor is checked before publication and rejected tracks are released', async () => {
  for (const surface of ['window', 'browser', undefined, 'monitor']) {
    const stream = camera()
    stream.track.getSettings = () => ({ displaySurface: surface })
    const rejected = []
    const { video, player, formats, states, sent, EntireScreenRequired } = harness({
      onScreenBlocked: (error, active) => rejected.push([error.selection, active]),
      display: async options => {
        assert.equal(options.video.displaySurface, 'monitor')
        assert.equal(options.surfaceSwitching, 'exclude')
        return stream
      },
    })
    player.videoWidth = 960
    player.videoHeight = 540
    if (surface === 'monitor') {
      await video.start('screen', undefined, true)
      assert.equal(states.screen, 'active')
      assert.equal(video.displaySurface, 'monitor')
      assert.deepEqual(rejected, [])
      video.stop('screen')
    } else {
      const choice = surface === 'browser' ? 'tab' : surface ?? 'unverified'
      await assert.rejects(video.start('screen', undefined, true), error => {
        assert.ok(error instanceof EntireScreenRequired)
        if (surface) assert.ok(error.message.includes('You selected a ' + choice))
        else assert.match(error.message, /verify the entire screen/)
        assert.match(error.message, /Entire Screen.*screen preview.*Share/)
        return true
      })
      assert.deepEqual(rejected, [[choice, false]])
      assert.equal(formats.length, 0)
      assert.equal(sent.length, 0)
    }
    assert.equal(states.screen, 'off')
    assert.equal(stream.track.readyState, 'ended')
  }
})

test('switching from a monitor to a window stops the share before the next frame', async () => {
  const stream = camera()
  let surface = 'monitor'
  stream.track.getSettings = () => ({ displaySurface: surface })
  const rejected = []
  const { video, player, states, sent, tick } = harness({
    display: async () => stream, onScreenBlocked: (error, active) => rejected.push([error.selection, active]),
  })
  player.videoWidth = 960
  player.videoHeight = 540
  await video.start('screen', undefined, true)
  surface = 'window'
  tick()
  assert.equal(states.screen, 'off')
  assert.equal(stream.track.readyState, 'ended')
  assert.deepEqual(rejected, [['window', true]])
  assert.deepEqual(sent.map(packet => JSON.parse(packet).active), [true, false])
})
