/* Generated from shared/RelayVideo.ts by sync-support-call.mjs */
export type VideoSource = 'camera' | 'screen'
export type CaptureState = 'off' | 'starting' | 'active'

export class EntireScreenRequired extends Error {
  readonly selection: 'tab' | 'window' | 'unverified'
  constructor(surface?: string) {
    const selection = surface === 'browser' ? 'tab' : surface === 'window' ? 'window' : 'unverified'
    const reason = selection === 'unverified' ? 'We couldn’t verify the entire screen.' : `You selected a ${selection}.`
    super(reason + ' Choose Entire Screen, click the screen preview, then click Share.')
    this.selection = selection
  }
}

const headerBytes = 8
const voiceFrameBytes = 640
const maxVideoBytes = 60000
const magic = 0x46565231
const ids = { camera: 1, screen: 2 }
const profiles = {
  camera: { width: 640, height: 360, fps: 10, bitrate: 230000 },
  screen: { width: 1280, height: 720, fps: 8, bitrate: 500000 },
}
const sources: readonly VideoSource[] = ['camera', 'screen']

type Capture = { stream: MediaStream; player: HTMLVideoElement; encoder: VideoEncoder; timer: number; restart: () => void }
type RemoteTrack = { decoder: VideoDecoder; needsKey: boolean; visible: boolean }
type RelayVideoOptions = {
  canSend: () => boolean
  send: (packet: ArrayBuffer | string) => boolean
  onLocal: (source: VideoSource, state: CaptureState) => void
  onRemote: (source: VideoSource, active: boolean) => void
  draw: (source: VideoSource, frame: VideoFrame) => void
  onFailure: (source: VideoSource) => void
  onScreenBlocked?: (error: EntireScreenRequired, wasSharing: boolean) => void
}

// play() can resolve with a 2x2 placeholder before the first real camera frame.
// Wait for usable pixels and let stop/reset interrupt even a stalled play().
function waitForVideo(player: HTMLVideoElement, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const finish = (error?: unknown) => {
      window.clearTimeout(timeout)
      signal.removeEventListener('abort', cancel)
      player.removeEventListener('resize', check)
      player.removeEventListener('loadeddata', check)
      if (error) reject(error)
      else resolve()
    }
    const cancel = () => finish(signal.reason)
    let playing = false
    const check = () => {
      if (playing && player.readyState >= 2 && player.videoWidth > 2 && player.videoHeight > 2) finish()
    }
    const timeout = window.setTimeout(() => finish(new Error('No usable video frame')), 8000)
    signal.addEventListener('abort', cancel, { once: true })
    player.addEventListener('resize', check)
    player.addEventListener('loadeddata', check)
    player.play().then(() => { playing = true; check() }, finish)
  })
}

// A receive-only ESS browser can still show an agent's screen without a local VP8 encoder.
export async function relayVideoCapability() {
  if (typeof VideoDecoder === 'undefined') return 'none'
  try {
    if (!(await VideoDecoder.isConfigSupported({ codec: 'vp8' })).supported) return 'none'
  } catch {
    return 'none'
  }
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') return 'receive'
  try {
    const encoder = await VideoEncoder.isConfigSupported({ codec: 'vp8', width: 640, height: 360 })
    if (encoder.supported) return 'send'
  } catch { /* Receiving remains available. */ }
  return 'receive'
}

export function packVideo(source: VideoSource, chunk: EncodedVideoChunk) {
  if (chunk.byteLength < 1 || chunk.byteLength > maxVideoBytes) return
  const length = headerBytes + chunk.byteLength
  const packet = new ArrayBuffer(length + Number(length === voiceFrameBytes))
  const header = new DataView(packet)
  header.setUint32(0, magic)
  header.setUint8(4, ids[source])
  header.setUint8(5, Number(chunk.type === 'key'))
  header.setUint16(6, chunk.byteLength)
  chunk.copyTo(new Uint8Array(packet, headerBytes, chunk.byteLength))
  return packet
}

export function unpackVideo(packet: ArrayBuffer) {
  if (packet.byteLength <= headerBytes || packet.byteLength === voiceFrameBytes) return
  const header = new DataView(packet)
  const source = sources.find(value => ids[value] === header.getUint8(4))
  const length = header.getUint16(6)
  const combined = headerBytes + length
  const flag = header.getUint8(5)
  if (header.getUint32(0) !== magic || !source || flag > 1 || length < 1 || length > maxVideoBytes ||
    packet.byteLength !== combined + Number(combined === voiceFrameBytes)) return
  return { source, key: flag === 1, data: new Uint8Array(packet, headerBytes, length) }
}

export class RelayVideo {
  private captures = new Map<VideoSource, Capture>()
  private remote = new Map<VideoSource, RemoteTrack>()
  private requests = new Map<VideoSource, AbortController>()
  private readonly options: RelayVideoOptions

  constructor(options: RelayVideoOptions) {
    this.options = options
  }

  get displaySurface() {
    return this.captures.get('screen')?.stream.getVideoTracks()[0]?.getSettings().displaySurface
  }

  // A new FrevDesk socket has no registered sources. Keep already-approved live
  // tracks during a short outage and register them before sending any VP8 data.
  peerChanged(available: boolean) {
    for (const source of sources) {
      if (!available) { this.clearRemote(source); continue }
      const capture = this.captures.get(source)
      if (!capture) continue
      const track = capture.stream.getVideoTracks()[0]
      if (!track || track.readyState !== 'live') { this.stop(source); continue }
      if (this.options.send(JSON.stringify({ type: 'video-state', source, active: true }))) capture.restart()
    }
  }

  async start(source: VideoSource, cameraId?: string, requireMonitor = false) {
    if (!this.options.canSend() || this.captures.has(source) || this.requests.has(source)) return
    const request = new AbortController()
    this.requests.set(source, request)
    this.options.onLocal(source, 'starting')
    const stillWanted = () => this.requests.get(source) === request && this.options.canSend()
    const profile = profiles[source]
    let stream: MediaStream | undefined
    let player: HTMLVideoElement | undefined
    let encoder: VideoEncoder | undefined
    try {
      stream = source === 'camera'
        ? await navigator.mediaDevices.getUserMedia({ audio: false, video: {
          width: { ideal: profile.width }, frameRate: { ideal: profile.fps },
          ...(cameraId ? { deviceId: { exact: cameraId } } : {}),
        } })
        : await navigator.mediaDevices.getDisplayMedia({
          audio: false,
          video: { frameRate: { ideal: profile.fps }, ...(requireMonitor ? { displaySurface: 'monitor' } : {}) },
          ...(requireMonitor ? { selfBrowserSurface: 'exclude', surfaceSwitching: 'exclude', monitorTypeSurfaces: 'include' } : {}),
        })
      if (!stillWanted()) return
      const track = stream.getVideoTracks()[0]
      if (!track || track.readyState === 'ended') throw new Error('No live video track')
      // Picker hints alone do not restrict the source. Verify before publishing even one frame.
      const verifySource = () => {
        if (source !== 'screen' || !requireMonitor) return
        const surface = track.getSettings?.().displaySurface
        if (surface !== 'monitor') throw new EntireScreenRequired(surface)
      }
      verifySource()
      track.onended = () => {
        if (this.requests.get(source) === request || this.captures.get(source)?.stream === stream) this.stop(source)
      }
      track.contentHint = source === 'screen' ? 'detail' : 'motion'
      player = document.createElement('video')
      player.muted = true
      player.playsInline = true
      player.srcObject = stream
      await waitForVideo(player, request.signal)
      if (!stillWanted()) return
      verifySource()

      const scale = Math.min(1, profile.width / player.videoWidth, profile.height / player.videoHeight)
      let width = Math.floor(player.videoWidth * scale / 2) * 2
      let height = Math.floor(player.videoHeight * scale / 2) * 2
      if (!(width > 2 && height > 2)) throw new Error('Invalid capture dimensions')
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext('2d', { alpha: false })
      if (!context) throw new Error('Video canvas is unavailable')

      const capturePlayer = player
      let lastKey = -Infinity
      let validFrom = -Infinity
      const config = () => ({ codec: 'vp8', width, height, framerate: profile.fps, bitrate: profile.bitrate, latencyMode: 'realtime' as const })
      const videoEncoder = new VideoEncoder({
        output: (encoded) => {
          if (this.captures.get(source)?.encoder !== videoEncoder || encoded.timestamp < validFrom) return
          // A dense desktop can exceed the relay limit on every VP8 key frame.
          // Discard queued deltas and start a smaller stream within the same capture.
          if (encoded.type === 'key' && encoded.byteLength > maxVideoBytes) {
            if (width * height <= 320 * 180) {
              this.stop(source)
              this.options.onFailure(source)
              return
            }
            canvas.width = width = Math.max(4, Math.floor(width * 0.375) * 2)
            canvas.height = height = Math.max(4, Math.floor(height * 0.375) * 2)
            videoEncoder.reset()
            videoEncoder.configure(config())
            lastKey = -Infinity
            return
          }
          const packet = packVideo(source, encoded)
          if (!packet || !this.options.send(packet)) lastKey = -Infinity
        },
        error: () => {
          if (this.captures.get(source)?.encoder !== videoEncoder) return
          this.stop(source)
          this.options.onFailure(source)
        },
      })
      encoder = videoEncoder
      encoder.configure(config())
      if (!this.options.send(JSON.stringify({ type: 'video-state', source, active: true }))) return
      const timer = window.setInterval(() => {
        if (!this.options.canSend() || videoEncoder.state !== 'configured' || videoEncoder.encodeQueueSize > 1) return
        try { verifySource() } catch (error) {
          this.stop(source)
          if (error instanceof EntireScreenRequired) this.options.onScreenBlocked?.(error, true)
          else this.options.onFailure(source)
          return
        }
        const now = performance.now()
        const keyFrame = now - lastKey >= 1000
        try {
          context.drawImage(capturePlayer, 0, 0, width, height)
          const frame = new VideoFrame(canvas, { timestamp: Math.round(now * 1000) })
          try { videoEncoder.encode(frame, { keyFrame }) } finally { frame.close() }
          if (keyFrame) lastKey = now
        } catch {
          this.stop(source)
          this.options.onFailure(source)
        }
      }, 1000 / profile.fps)
      this.captures.set(source, { stream, player, encoder, timer, restart: () => {
        validFrom = Math.round(performance.now() * 1000)
        lastKey = -Infinity
      } })
      this.options.onLocal(source, 'active')
    } catch (error) {
      if (!request.signal.aborted) {
        if (error instanceof EntireScreenRequired) this.options.onScreenBlocked?.(error, false)
        throw error
      }
    } finally {
      if (this.requests.get(source) === request) {
        this.requests.delete(source)
        if (!this.captures.has(source)) this.options.onLocal(source, 'off')
      }
      if (stream && this.captures.get(source)?.stream !== stream) {
        stream.getTracks().forEach(track => { track.onended = null; track.stop() })
        if (player) player.srcObject = null
        if (encoder && encoder.state !== 'closed') encoder.close()
      }
    }
  }

  stop(source: VideoSource) {
    const request = this.requests.get(source)
    if (request) {
      this.requests.delete(source)
      request.abort()
      this.options.onLocal(source, 'off')
    }
    const capture = this.captures.get(source)
    if (!capture) return
    this.captures.delete(source)
    window.clearInterval(capture.timer)
    if (capture.encoder.state !== 'closed') capture.encoder.close()
    capture.stream.getTracks().forEach(track => { track.onended = null; track.stop() })
    capture.player.srcObject = null
    this.options.send(JSON.stringify({ type: 'video-state', source, active: false }))
    this.options.onLocal(source, 'off')
  }

  receive(packet: ArrayBuffer) {
    const video = unpackVideo(packet)
    if (!video) return
    let remote = this.remote.get(video.source)
    if (!remote || remote.decoder.state === 'closed' || remote.decoder.decodeQueueSize > 4) {
      this.clearRemote(video.source)
      if (!video.key) return
      const source = video.source
      const decoder = new VideoDecoder({
        output: (frame) => {
          try {
            const track = this.remote.get(source)
            if (track?.decoder === decoder) {
              if (!track.visible) {
                track.visible = true
                this.options.onRemote(source, true)
              }
              this.options.draw(source, frame)
            }
          } finally { frame.close() }
        },
        error: () => { if (this.remote.get(source)?.decoder === decoder) this.clearRemote(source) },
      })
      try { decoder.configure({ codec: 'vp8', optimizeForLatency: true }) }
      catch { if (decoder.state !== 'closed') decoder.close(); return }
      remote = { decoder, needsKey: true, visible: false }
      this.remote.set(video.source, remote)
    }
    if (remote.needsKey && !video.key) return
    try {
      remote.decoder.decode(new EncodedVideoChunk({
        type: video.key ? 'key' : 'delta', timestamp: Math.round(performance.now() * 1000), data: video.data,
      }))
      remote.needsKey = false
    } catch { this.clearRemote(video.source) }
  }

  clearRemote(source: VideoSource) {
    const remote = this.remote.get(source)
    if (!remote) return
    this.remote.delete(source)
    if (remote.decoder.state !== 'closed') remote.decoder.close()
    this.options.onRemote(source, false)
  }

  reset() {
    for (const source of sources) {
      this.stop(source)
      this.clearRemote(source)
    }
  }
}
