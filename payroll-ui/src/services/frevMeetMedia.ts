import processorUrl from '../shared/RelayVoice.worklet.js?url&no-inline'
import { RelayVideo, type VideoSource } from '../shared/RelayVideo'
import type { InterviewDevicePreferences } from './interviewDeviceCheck'

export type Peer = { slot: number; name: string; muted: boolean; hand: boolean }
export function readPeers(value: unknown): Peer[] | null {
  if (!Array.isArray(value) || !value.length || value.length > 15) return null
  const ids = new Set<number>()
  for (const p of value) {
    if (!p || !Number.isInteger(p.slot) || p.slot < 1 || p.slot > 15 || ids.has(p.slot) ||
      typeof p.name !== 'string' || !p.name.trim() || p.name.length > 100 ||
      typeof p.muted !== 'boolean' || typeof p.hand !== 'boolean') return null
    ids.add(p.slot)
  }
  return value
}

type Callbacks = {
  send: (packet: string | ArrayBuffer) => boolean
  canvas: (slot: number, source: VideoSource) => HTMLCanvasElement | undefined
  video: (slot: number, source: VideoSource, active: boolean) => void
  capture: (source: VideoSource, state: 'off' | 'starting' | 'active') => void
  error: (message: string) => void
  mute: (value: boolean) => void
  blocked: (value: boolean) => void
}

// Each sender has a separate jitter buffer and separate VP8 decoders. No relay state
// or WebSocket is shared with FrevDesk. Only the packet codecs are common.
export class FrevMeetMedia {
  private closed = false
  private sound?: AudioContext
  private audioReady = false
  private mic?: MediaStream
  private input?: AudioWorkletNode
  private camera: RelayVideo
  private tracks = new Map<number, RelayVideo>()
  private players = new Map<number, AudioWorkletNode>()
  private slots = new Set<number>()
  private self: number
  private options: Callbacks
  private devices: InterviewDevicePreferences

  constructor(self: number, options: Callbacks, devices: InterviewDevicePreferences) {
    this.self = self
    this.options = options
    this.devices = devices
    this.camera = new RelayVideo({
      canSend: () => !this.closed,
      send: packet => {
        if (this.closed) return false
        if (typeof packet === 'string') {
          const state = JSON.parse(packet)
          if (!state.active) this.stopVideo(self, state.source)
        } else this.decoder(self).receive(packet)
        // The relay requires the active announcement before the first VP8 frame.
        return options.send(packet)
      },
      onLocal: (source, state) => { if (!this.closed) options.capture(source, state) },
      onFailure: () => options.error('Video stopped. Try sharing again.'),
      onRemote: () => {}, draw: () => {},
    })
  }

  async init() {
    try {
      const context = this.sound = new AudioContext({ sampleRate: 16000, latencyHint: 'interactive' })
      await context.audioWorklet.addModule(processorUrl)
      if (this.closed) return
      this.audioReady = true
      if (this.devices.speakerId && 'setSinkId' in context) {
        try { await (context as AudioContext & { setSinkId: (id: string) => Promise<void> }).setSinkId(this.devices.speakerId) }
        catch { this.options.error('Using the default speaker.') }
      }
      if (this.closed) return
      context.onstatechange = () => { if (!this.closed) this.options.blocked(context.state !== 'running') }
      this.options.blocked(context.state !== 'running')
      void context.resume().catch(() => {})
    } catch { if (!this.closed) this.options.error('Audio unavailable. Open FrevMeet over HTTPS in a supported browser.') }
  }

  resume() { void this.sound?.resume().catch(() => this.options.error('Allow audio playback in this browser.')) }

  private node() {
    const node = new AudioWorkletNode(this.sound!, 'frevdesk-voice', { outputChannelCount: [1] })
    node.connect(this.sound!.destination)
    return node
  }

  async unmute() {
    if (this.closed || this.mic || !this.audioReady || !this.sound) return
    this.resume()
    const stream = await navigator.mediaDevices.getUserMedia({ video: false, audio: {
      echoCancellation: true, noiseSuppression: true, autoGainControl: true,
      ...(this.devices.microphoneId ? { deviceId: { exact: this.devices.microphoneId } } : {}),
    } })
    if (this.closed) { stream.getTracks().forEach(t => t.stop()); return }
    this.mic = stream
    try {
      const node = this.input = this.node()
      node.port.onmessage = e => { if (!this.closed && this.input === node) this.options.send(e.data) }
      this.sound.createMediaStreamSource(stream).connect(node)
      stream.getAudioTracks()[0].onended = () => this.mute()
      this.options.mute(false)
    } catch (e) { this.mute(); throw e }
  }

  mute() {
    this.mic?.getTracks().forEach(t => { t.onended = null; t.stop() })
    this.mic = undefined
    this.input?.port.close()
    this.input?.disconnect()
    this.input = undefined
    if (!this.closed) this.options.mute(true)
  }

  async start(source: VideoSource) { await this.camera.start(source, this.devices.cameraId) }
  stop(source: VideoSource) { this.camera.stop(source) }

  roster(peers: Peer[]) {
    const next = new Set(peers.map(p => p.slot))
    for (const slot of this.slots) {
      if (next.has(slot)) continue
      this.tracks.get(slot)?.reset()
      this.tracks.delete(slot)
      this.players.get(slot)?.port.close()
      this.players.get(slot)?.disconnect()
      this.players.delete(slot)
    }
    this.slots = next
  }

  stopVideo(slot: number, source: VideoSource) { this.tracks.get(slot)?.clearRemote(source) }

  private decoder(slot: number) {
    let video = this.tracks.get(slot)
    if (!video) {
      video = new RelayVideo({
        canSend: () => false, send: () => false, onLocal: () => {}, onFailure: () => {},
        onRemote: (source, active) => { if (!this.closed) this.options.video(slot, source, active) },
        draw: (source, frame) => {
          const el = this.options.canvas(slot, source)
          if (this.closed || !el || frame.displayWidth > 1920 || frame.displayHeight > 1080) return
          if (el.width !== frame.displayWidth) el.width = frame.displayWidth
          if (el.height !== frame.displayHeight) el.height = frame.displayHeight
          el.getContext('2d')?.drawImage(frame, 0, 0)
        },
      })
      this.tracks.set(slot, video)
    }
    return video
  }

  receive(packet: ArrayBuffer) {
    if (this.closed || packet.byteLength < 10 || packet.byteLength > 60009) return
    const slot = new Uint8Array(packet)[0]
    if (!this.slots.has(slot) || slot === this.self) return
    const data = packet.slice(1)
    if (data.byteLength !== 640) return this.decoder(slot).receive(data)
    if (!this.audioReady || this.sound?.state !== 'running') return
    let player = this.players.get(slot)
    if (!player) { player = this.node(); this.players.set(slot, player) }
    player.port.postMessage(data, [data])
  }

  close() {
    this.closed = true
    this.mute()
    this.camera.reset()
    this.roster([])
    this.tracks.forEach(video => video.reset())
    this.tracks.clear()
    if (this.sound) { this.sound.onstatechange = null; void this.sound.close().catch(() => {}) }
  }
}
