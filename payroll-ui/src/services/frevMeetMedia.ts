import { playbackCue, readLipCues, type LipCue, type Mouth } from './interviewMotion'
import processorUrl from '../shared/RelayVoice.worklet.js?url&no-inline'
import { RelayVideo, type EntireScreenRequired, type VideoSource } from '../shared/RelayVideo'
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
  screenBlocked: (selection: EntireScreenRequired['selection']) => void
  error: (message: string) => void
  mute: (value: boolean) => void
  speaking: (slot: number, active: boolean) => void
  blocked: (value: boolean) => void
}

// Each sender has a separate jitter buffer and separate VP8 decoders. No relay state
// or WebSocket is shared with FrevDesk. Only the packet codecs are common.
export class FrevMeetMedia {
  private closed = false
  private sound?: AudioContext
  private speaker?: GainNode
  private speakerMuted = false
  private audioReady = false
  private mic?: MediaStream
  private answerTap?: { frame: (pcm: Int16Array) => void; cancel: () => void }
  private input?: AudioWorkletNode
  private camera: RelayVideo
  private tracks = new Map<number, RelayVideo>()
  private players = new Map<number, AudioWorkletNode>()
  private slots = new Set<number>()
  private voices = new Map<number, { last: number; timer?: number }>()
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
        } else if (new Uint8Array(packet)[4] === 1) {
          // FVR1 source 1 is the camera. Never decode our own monitor into the
          // shared page, which would recursively capture the presentation.
          this.decoder(self).receive(packet)
        }
        // The relay requires the active announcement before the first VP8 frame.
        return options.send(packet)
      },
      onLocal: (source, state) => { if (!this.closed) options.capture(source, state) },
      onScreenBlocked: (error, wasSharing) => {
        if (this.closed) return
        options.screenBlocked(error.selection)
        if (wasSharing) options.error(error.message)
      },
      onFailure: () => options.error('Video stopped. Try sharing again.'),
      onRemote: () => {}, draw: () => {},
    })
  }

  async init() {
    try {
      const context = this.sound = new AudioContext({ sampleRate: 16000, latencyHint: 'interactive' })
      this.speaker = context.createGain()
      this.speaker.gain.value = this.speakerMuted ? 0 : 1
      this.speaker.connect(context.destination)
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

  setSpeakerMuted(muted: boolean) {
    this.speakerMuted = muted
    if (this.speaker) this.speaker.gain.value = muted ? 0 : 1
  }

  // Inspect the existing 20 ms PCM frame before transfer. Keep timestamps only.
  // Two audible frames reject isolated clicks. A short hold bridges pauses in speech.
  private measureVoice(slot: number, pcm: Int16Array) {
    let sum = 0, squares = 0
    for (const sample of pcm) {
      sum += sample
      squares += sample * sample
    }
    const variance = squares / pcm.length - (sum / pcm.length) ** 2
    if (variance < 320 ** 2) return
    const now = performance.now()
    const voice = this.voices.get(slot)
    if (!voice) { this.voices.set(slot, { last: now }); return }
    const gap = now - voice.last
    voice.last = now
    if (voice.timer !== undefined || gap > 100) return
    const expire = () => {
      if (this.voices.get(slot) !== voice) return
      const remaining = 380 - (performance.now() - voice.last)
      if (remaining > 0) voice.timer = window.setTimeout(expire, remaining)
      else this.stopSpeaking(slot)
    }
    voice.timer = window.setTimeout(expire, 380)
    this.options.speaking(slot, true)
  }

  stopSpeaking(slot: number) {
    const voice = this.voices.get(slot)
    this.voices.delete(slot)
    if (voice?.timer === undefined) return
    window.clearTimeout(voice.timer)
    if (!this.closed) this.options.speaking(slot, false)
  }

  private node(destination: AudioNode) {
    const node = new AudioWorkletNode(this.sound!, 'frevdesk-voice', { outputChannelCount: [1] })
    node.connect(destination)
    return node
  }

  get microphoneActive() { return !!this.mic?.active && !!this.input && !this.closed }

  async unmute() {
    if (this.closed || this.mic) return
    if (!this.audioReady || !this.sound) throw new DOMException('Meeting audio is unavailable', 'NotSupportedError')
    this.resume()
    const stream = await navigator.mediaDevices.getUserMedia({ video: false, audio: {
      echoCancellation: true, noiseSuppression: true, autoGainControl: true,
      ...(this.devices.microphoneId ? { deviceId: { exact: this.devices.microphoneId } } : {}),
    } })
    if (this.closed) { stream.getTracks().forEach(t => t.stop()); return }
    this.mic = stream
    try {
      const node = this.input = this.node(this.sound.destination)
      node.port.onmessage = e => {
        if (this.closed || this.input !== node) return
        if (e.data.byteLength === 640) {
          const pcm = new Int16Array(e.data)
          this.measureVoice(this.self, pcm)
          this.answerTap?.frame(pcm)
        }
        this.options.send(e.data)
      }
      this.sound.createMediaStreamSource(stream).connect(node)
      stream.getAudioTracks()[0].onended = () => this.mute()
      this.options.mute(false)
    } catch (e) { this.mute(); throw e }
  }

  mute() {
    this.stopSpeaking(this.self)
    this.answerTap?.cancel()
    this.answerTap = undefined
    this.mic?.getTracks().forEach(t => { t.onended = null; t.stop() })
    this.mic = undefined
    this.input?.port.close()
    this.input?.disconnect()
    this.input = undefined
    if (!this.closed) this.options.mute(true)
  }

  // A consented answer borrows the existing sender. Never acquire another microphone,
  // tap received audio or keep a recording alive after the call is muted.
  answerInput() {
    const stream = this.mic
    if (!stream?.active || this.closed || !this.input) throw new Error('Turn on your meeting microphone to speak.')
    return {
      stream,
      observe: (frame: (pcm: Int16Array) => void, cancel: () => void) => {
        if (this.closed || this.mic !== stream || this.answerTap) throw new Error('Microphone changed. Please try again.')
        const tap = this.answerTap = { frame, cancel }
        return () => { if (this.answerTap === tap) this.answerTap = undefined }
      },
    }
  }

  get canUseDeviceVoice() {
    return !this.closed && !this.speakerMuted && this.sound?.state === 'running'
      && (!this.devices.speakerId || this.devices.speakerId === 'default')
  }

  // Observe only local question playback, including mobile's decoded-buffer path.
  private connectQuestion(source: AudioNode, context: AudioContext, cues: LipCue[], position: () => number | null, mouth?: Mouth) {
    if (!mouth) {
      source.connect(this.speaker!)
      return () => source.disconnect()
    }
    const analyser = context.createAnalyser()
    analyser.fftSize = 512
    const samples = new Float32Array(analyser.fftSize)
    source.connect(analyser).connect(this.speaker!)
    let frame = 0, lastAdvance = 0
    let previous: number | null = null
    const animate = (now = 0) => {
      frame = requestAnimationFrame(animate)
      const seconds = position()
      if (seconds !== previous || !lastAdvance) lastAdvance = now
      previous = seconds
      // A suspended context may keep returning its last non-silent block.
      // Allow for browsers that quantize playback time to 100 ms.
      if (seconds === null || context.state !== 'running' || now - lastAdvance > 150) {
        mouth(0, 0)
        return
      }
      analyser.getFloatTimeDomainData(samples)
      const cue = playbackCue(samples, context.sampleRate, cues, seconds * 1000)
      mouth(cue.level, cue.pose)
    }
    animate()
    return () => {
      cancelAnimationFrame(frame)
      mouth(0)
      source.disconnect()
      analyser.disconnect()
    }
  }

  // Use the unlocked meeting speaker and its selected sink. Prompts are local to
  // the candidate, never impersonate their microphone or enter the answer stream.
  async playQuestion(clip: Blob, signal: AbortSignal, rate = 1, mouth?: Mouth) {
    const context = this.sound
    if (this.closed || !context || context.state !== 'running') throw new Error('Enable meeting audio, then replay the question.')
    if (signal.aborted) return
    const bytes = await clip.arrayBuffer()
    if (signal.aborted || this.closed) return
    const cues = mouth ? readLipCues(bytes) : []
    if (typeof Audio !== 'undefined' && typeof context.createMediaElementSource === 'function') {
      const player = new Audio()
      player.preservesPitch = true
      player.playbackRate = rate
      const source = context.createMediaElementSource(player)
      const release = this.connectQuestion(source, context, cues,
        () => player.paused || player.seeking || player.readyState < 2 ? null : player.currentTime, mouth)
      const url = URL.createObjectURL(clip)
      let finish: () => void = () => {}
      try {
        await new Promise<void>((resolve, reject) => {
          player.onended = () => resolve()
          player.onerror = () => reject(new Error('Audio unavailable. Try replaying the question.'))
          finish = resolve
          signal.addEventListener('abort', finish, { once: true })
          player.src = url
          player.play().catch(reject)
        })
        return
      } catch (error) {
        // Some mobile browsers allow the unlocked audio context but block a
        // new media element. Keep their original Web Audio path available.
        if (!(error instanceof DOMException && error.name === 'NotAllowedError')) throw error
      } finally {
        signal.removeEventListener('abort', finish)
        release()
        player.onended = player.onerror = null
        player.pause()
        player.removeAttribute('src')
        URL.revokeObjectURL(url)
      }
    }
    const buffer = await context.decodeAudioData(bytes)
    if (signal.aborted || this.closed) return
    if (context.state !== 'running') throw new Error('Enable meeting audio, then replay the question.')
    const source = context.createBufferSource()
    source.buffer = buffer
    const start = context.currentTime
    const release = this.connectQuestion(source, context, cues, () => context.currentTime - start, mouth)
    return new Promise<void>((resolve, reject) => {
      const finish = () => {
        source.onended = null
        signal.removeEventListener('abort', cancel)
        release()
        resolve()
      }
      const cancel = () => { try { source.stop() } finally { finish() } }
      source.onended = finish
      signal.addEventListener('abort', cancel, { once: true })
      try { source.start() } catch (error) { reject(error); finish() }
    })
  }

  get displaySurface() { return this.camera.displaySurface }
  async start(source: VideoSource, requireMonitor = false) { await this.camera.start(source, this.devices.cameraId, requireMonitor) }
  stop(source: VideoSource) { this.camera.stop(source) }

  roster(peers: Peer[]) {
    const next = new Set(peers.map(p => p.slot))
    for (const p of peers) if (p.muted) this.stopSpeaking(p.slot)
    for (const slot of this.slots) {
      if (next.has(slot)) continue
      this.stopSpeaking(slot)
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
    this.measureVoice(slot, new Int16Array(data))
    if (!this.audioReady || this.sound?.state !== 'running') return
    let player = this.players.get(slot)
    if (!player) { player = this.node(this.speaker!); this.players.set(slot, player) }
    player.port.postMessage(data, [data])
  }

  close() {
    this.closed = true
    this.mute()
    this.camera.reset()
    this.roster([])
    this.tracks.forEach(video => video.reset())
    this.tracks.clear()
    this.speaker?.disconnect()
    if (this.sound) { this.sound.onstatechange = null; void this.sound.close().catch(() => {}) }
  }
}
