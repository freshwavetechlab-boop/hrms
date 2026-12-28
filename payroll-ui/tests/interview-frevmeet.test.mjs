import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

const source = readFileSync(new URL('../src/services/frevMeetMedia.ts', import.meta.url), 'utf8')
const peer = slot => ({ slot, name: 'Guest ' + slot, muted: false, hand: false })
function load() {
  const audio = [], video = []
  class RelayVideo {
    constructor(options) { this.options = options; this.packets = []; video.push(this) }
    async start(source) {
      if (this.options.send(JSON.stringify({ type: 'video-state', source, active: true })))
        this.options.send(new ArrayBuffer(32))
    }
    stop(source) { this.options.send(JSON.stringify({ type: 'video-state', source, active: false })) }
    clearRemote() {}
    receive(b) { this.packets.push(b) }
    reset() { this.closed = true }
  }
  class AudioContext {
    state = 'running'
    audioWorklet = { addModule: async () => {} }
    async resume() {}
    async close() {}
  }
  class AudioWorkletNode {
    constructor() { this.packets = []; audio.push(this) }
    port = { postMessage: b => this.packets.push(b), close: () => { this.closed = true } }
    connect() {}
    disconnect() {}
  }
  const context = vm.createContext({ exports: {}, AudioContext, AudioWorkletNode, require: () => ({ RelayVideo }) })
  vm.runInContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, context)
  return { ...context.exports, audio, video }
}
test('FrevMeet only accepts bounded rosters with unique slots and typed status', () => {
  const { readPeers } = load()
  const peers = [peer(1), peer(15)]
  assert.equal(readPeers(peers), peers)
  for (const bad of [null, [], [peer(1), peer(1)], [peer(0)], [peer(16)], [peer(1.5)],
    [{ ...peer(2), name: ' ' }], [{ ...peer(1), muted: 'yes' }]]) assert.equal(readPeers(bad), null)
})
test('FrevMeet announces each video source before media, including after a restart', async () => {
  const { FrevMeetMedia } = load()
  const sent = []
  const media = new FrevMeetMedia(1, {
    send(packet) {
      sent.push(typeof packet === 'string' ? JSON.parse(packet) : 'frame')
      return true
    },
  }, {})
  for (const source of ['camera', 'screen', 'camera']) {
    await media.start(source)
    media.stop(source)
    assert.deepEqual(sent.splice(0), [
      { type: 'video-state', source, active: true },
      'frame',
      { type: 'video-state', source, active: false },
    ])
  }
  media.close()
})
test('FrevMeet separates each remote audio and video stream and disposes departed slots', async () => {
  const { FrevMeetMedia, audio, video } = load()
  const media = new FrevMeetMedia(1, { blocked() {}, error: assert.fail }, {})
  await media.init()
  const packet = (slot, size) => { const bytes = new Uint8Array(size + 1); bytes[0] = slot; return bytes.buffer }
  media.roster([peer(1), peer(2), peer(3)])
  for (const slot of [0, 1, 2, 3, 3, 4]) {
    media.receive(packet(slot, 640))
    media.receive(packet(slot, 32))
  }
  media.receive(packet(3, 60009))
  assert.deepEqual(audio.map(n => n.packets.length), [1, 2])
  assert.deepEqual(video.map(n => n.packets.length), [0, 1, 2])
  assert.equal(audio[0].packets[0].byteLength, 640)
  assert.equal(video[1].packets[0].byteLength, 32)
  media.roster([peer(1), peer(3)])
  assert.ok(audio[0].closed && video[1].closed)
  media.receive(packet(2, 640))
  media.close()
  media.receive(packet(3, 640))
  assert.ok(audio.every(n => n.closed) && video.every(n => n.closed))
  assert.deepEqual(audio.map(n => n.packets.length), [1, 2])
})
