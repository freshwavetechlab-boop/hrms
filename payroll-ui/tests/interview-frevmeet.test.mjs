import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import { playbackCue, readLipCues } from '../src/services/interviewMotion.ts'

const source = readFileSync(new URL('../src/services/frevMeetMedia.ts', import.meta.url), 'utf8')
const peer = slot => ({ slot, name: 'Guest ' + slot, muted: false, hand: false })
function voiceFrame(volume = 1600) {
  return Int16Array.from({ length: 320 }, (_, i) => i % 2 === 0 ? volume : -volume)
}
const createSpeaker = () => ({ gain: { value: 1 }, connect(dest) { this.destination = dest }, disconnect() {} })
function load(overrides = {}) {
  const audio = [], video = []
  class RelayVideo {
    constructor(options) { this.options = options; this.packets = []; video.push(this) }
    async start(source) {
      if (this.options.send(JSON.stringify({ type: 'video-state', source, active: true })))
        this.options.send(Uint8Array.of(70, 86, 82, 49, source === 'screen' ? 2 : 1).buffer)
    }
    stop(source) { this.options.send(JSON.stringify({ type: 'video-state', source, active: false })) }
    clearRemote() {}
    receive(b) { this.packets.push(b) }
    reset() { this.closed = true }
  }
  class AudioContext {
    createGain = createSpeaker
    state = 'running'
    audioWorklet = { addModule: async () => {} }
    async resume() {}
    async close() {}
  }
  class AudioWorkletNode {
    constructor() { this.packets = []; audio.push(this) }
    port = { postMessage: b => this.packets.push(b), close: () => { this.closed = true } }
    connect(output) { this.output = output }
    disconnect() {}
  }
  const context = vm.createContext({ exports: {}, AudioContext, AudioWorkletNode, require: () => ({ RelayVideo, playbackCue, readLipCues }), ...overrides })
  vm.runInContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, context)
  return { ...context.exports, audio, video }
}
test('the AI only taps the active local mic and cancels on mute without opening another device', async () => {
  let opens = 0, frames = 0, stopped = 0, cancelled = 0
  const track = { stop() { stopped++ } }
  const stream = { active: true, getAudioTracks: () => [track], getTracks: () => [track] }
  class AudioContext {
    destination = {}
    createGain = createSpeaker
    state = 'running'
    audioWorklet = { addModule: async () => {} }
    async resume() {}
    async close() {}
    createMediaStreamSource() { return { connect() {} } }
  }
  const { FrevMeetMedia, audio } = load({ AudioContext, window: { setTimeout, clearTimeout }, performance, navigator: { mediaDevices: { getUserMedia: async () => { opens++; return stream } } } })
  const changes = []
  const media = new FrevMeetMedia(1, { send() {}, mute() {}, blocked() {}, error: assert.fail, speaking: (...args) => changes.push(args) }, {})
  media.setSpeakerMuted(true) // retained when a socket is replaced
  await media.init()
  assert.equal(media.microphoneActive, false)
  assert.throws(() => media.answerInput(), /microphone/)
  await media.unmute()
  assert.equal(media.microphoneActive, true)
  await media.unmute()
  assert.equal(opens, 1)
  const input = media.answerInput()
  assert.equal(input.stream, stream)
  input.observe(() => frames++, () => cancelled++)
  media.roster([peer(1), peer(2)])
  const remote = new Uint8Array(641)
  remote[0] = 2
  media.receive(remote.buffer)
  assert.equal(audio[1].output.gain.value, 0)
  assert.equal(audio[1].output.destination, audio[0].output)
  media.setSpeakerMuted(false)
  assert.equal(audio[1].output.gain.value, 1)
  media.setSpeakerMuted(true)
  assert.equal(audio[1].output.gain.value, 0)
  assert.equal(cancelled, 0)
  assert.equal(frames, 0)
  audio[0].port.onmessage({ data: voiceFrame().buffer })
  audio[0].port.onmessage({ data: voiceFrame().buffer })
  assert.deepEqual(changes, [[1, true]])
  audio[0].port.onmessage({ data: new ArrayBuffer(640) })
  media.mute()
  assert.equal(media.microphoneActive, false)
  assert.deepEqual(changes, [[1, true], [1, false]])
  audio[0].port.onmessage({ data: new ArrayBuffer(640) })
  assert.throws(() => media.answerInput(), /microphone/)
  media.close()
  assert.deepEqual({ opens, frames, stopped, cancelled }, { opens: 1, frames: 3, stopped: 1, cancelled: 1 })
})

test('only the speaking slot lights up and silence, departure and reconnect clear its timer', () => {
  let now = 0, next = 0
  const timers = new Map(), changes = []
  const { FrevMeetMedia } = load({
    performance: { now: () => now },
    window: {
      setTimeout(fn, ms) { timers.set(++next, { fn, at: now + ms }); return next },
      clearTimeout(id) { timers.delete(id) },
    },
  })
  const advance = ms => {
    now += ms
    for (const [id, { fn, at }] of timers) if (at <= now) { timers.delete(id); fn() }
  }
  const media = new FrevMeetMedia(1, { speaking: (...args) => changes.push(args) }, {})
  media.roster([peer(1), peer(2), peer(3)])
  const packet = (slot, volume) => {
    const data = new Uint8Array(641)
    data[0] = slot
    data.set(new Uint8Array(voiceFrame(volume).buffer), 1)
    media.receive(data.buffer)
  }
  for (const slot of [1, 4, 3]) { packet(slot); packet(slot, slot === 3 ? 12 : 1000) }
  advance(200)
  packet(2); packet(3, 0)
  assert.deepEqual(changes, [])
  advance(20); packet(2)
  advance(300); packet(2)
  advance(100)
  assert.deepEqual(changes, [[2, true]])
  advance(280)
  assert.deepEqual(changes, [[2, true], [2, false]])
  packet(3); packet(3)
  media.roster([peer(1), peer(2)])
  assert.deepEqual(changes.slice(-2), [[3, true], [3, false]])
  packet(2); packet(2)
  media.close()
  assert.equal(timers.size, 0)
})

for (const animated of [false, true]) test('decoded AI playback stops on takeover, with motion ' + animated, async () => {
  const speaker = createSpeaker()
  const levels = []
  const analyser = {
    connect: dest => assert.equal(dest, speaker),
    getFloatTimeDomainData: samples => samples.fill(.1),
    disconnect() { this.released = true },
  }
  let started = 0, stopped = 0, released = 0, onStart
  const ready = new Promise(resolve => { onStart = resolve })
  class AudioContext {
    createGain = () => speaker
    state = 'running'
    destination = {}
    audioWorklet = { addModule: async () => {} }
    async resume() {}
    async close() {}
    async decodeAudioData() { return {} }
    sampleRate = 48000
    createAnalyser() { return analyser }
    createBufferSource() {
      return {
        connect(dest) { assert.equal(dest, animated ? analyser : speaker); return dest },
        start() { started++; onStart() },
        stop() { stopped++ }, disconnect() { released++ },
      }
    }
  }
  let queued = false
  const { FrevMeetMedia } = load({ AudioContext,
    requestAnimationFrame() { queued = true; return 12 },
    cancelAnimationFrame(id) { assert.equal(id, 12); queued = false },
  })
  const media = new FrevMeetMedia(1, { send: assert.fail, blocked() {}, error: assert.fail }, {})
  await media.init()
  const abort = new AbortController()
  const play = media.playQuestion(new Blob(['test']), abort.signal, 1, animated ? level => levels.push(level) : undefined)
  await ready
  assert.equal(queued, animated)
  media.setSpeakerMuted(true)
  assert.equal(speaker.gain.value, 0)
  media.setSpeakerMuted(false)
  assert.equal(speaker.gain.value, 1)
  abort.abort()
  await play
  await media.playQuestion(new Blob(['late']), abort.signal)
  assert.deepEqual([started, stopped, released], [1, 1, 1])
  assert.equal(queued, false)
  if (animated) {
    assert.ok(levels[0] > .8)
    assert.equal(levels.at(-1), 0)
    assert.equal(analyser.released, true)
  }
  media.close()
})
test('FrevMeet only accepts bounded rosters with unique slots and typed status', () => {
  const { readPeers } = load()
  const peers = [peer(1), peer(15)]
  assert.equal(readPeers(peers), peers)
  for (const bad of [null, [], [peer(1), peer(1)], [peer(0)], [peer(16)], [peer(1.5)],
    [{ ...peer(2), name: ' ' }], [{ ...peer(1), muted: 'yes' }]]) assert.equal(readPeers(bad), null)
})
test('FrevMeet announces each video source before media, including after a restart', async () => {
  const { FrevMeetMedia, video } = load()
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
  assert.deepEqual(video[1].packets.map(packet => new Uint8Array(packet)[4]), [1, 1], 'only camera frames are previewed locally')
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
