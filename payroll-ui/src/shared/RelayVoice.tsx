/* Generated from shared/RelayVoice.tsx by sync-support-call.mjs */
import { useEffect, useRef, useState } from 'react'
import { AudioMutedOutlined, AudioOutlined, DesktopOutlined, ReloadOutlined, VideoCameraOutlined } from '@ant-design/icons'
import { Button, Tag, message } from 'antd'
// AudioWorkletGlobalScope needs a plain module, without Vite's Web Worker bootstrap.
import processorUrl from './RelayVoice.worklet.js?url&no-inline'
import { RelayVideo, relayVideoCapability, type CaptureState, type VideoSource } from './RelayVideo'

export const relayName = 'devsetu-websocket'
export type RelayGrant = { transport: typeof relayName; url: string; ticket?: string }

export function RelayVoice({ grant, requestTicket, onEnd, onJoined, onActivity }: {
  onActivity: (activity: string) => void
  grant: RelayGrant; requestTicket: (signal: AbortSignal) => Promise<string>; onEnd: () => void; onJoined: () => void
}) {
  const [phase, setPhase] = useState<'starting' | 'waiting' | 'connected' | 'reconnecting'>('starting')
  const [blocked, setBlocked] = useState(false)
  const [muted, setMuted] = useState(false)
  const [canVideo, setCanVideo] = useState(false)
  const [localVideo, setLocalVideo] = useState<Record<VideoSource, CaptureState>>({ camera: 'off', screen: 'off' })
  const [remoteVideo, setRemoteVideo] = useState({ camera: false, screen: false })
  const audio = useRef<AudioContext | null>(null)
  const mic = useRef<MediaStreamTrack | null>(null)
  const pictures = useRef<RelayVideo | null>(null)
  const cameraCanvas = useRef<HTMLCanvasElement>(null)
  const screenCanvas = useRef<HTMLCanvasElement>(null)
  const retryNow = useRef<() => void>(() => {})
  useEffect(() => {
    onActivity(phase === 'reconnecting' ? 'Reconnecting' : phase !== 'connected' ? 'Connecting'
      : localVideo.screen === 'active' ? 'Sharing screen' : localVideo.camera === 'active' ? 'Camera on' : muted ? 'Muted' : 'In call')
  }, [phase, muted, localVideo, onActivity])

  useEffect(() => {
    let ended = false
    let joined = false
    let paired = false
    let videoPaired = false
    let retries = 0
    let recovering = false
    let retryTimer = 0
    let handshakeTimer = 0
    const controller = new AbortController()
    let socket: WebSocket | undefined
    let node: AudioWorkletNode | undefined
    let stream: MediaStream | undefined
    const compatibility = relayVideoCapability()
    let canEncode = false
    const relayVideo = new RelayVideo({
      canSend: () => !ended && videoPaired && socket?.readyState === WebSocket.OPEN,
      send: (packet) => {
        if (ended || !videoPaired || socket?.readyState !== WebSocket.OPEN || (typeof packet !== 'string' && socket.bufferedAmount >= 1280)) return false
        socket.send(packet)
        return true
      },
      onLocal: (source, state) => { if (!ended) setLocalVideo(previous => ({ ...previous, [source]: state })) },
      onRemote: (source, active) => { if (!ended) setRemoteVideo(previous => ({ ...previous, [source]: active })) },
      draw: (source, frame) => {
        const canvas = (source === 'camera' ? cameraCanvas : screenCanvas).current
        if (!canvas) return
        if (canvas.width !== frame.displayWidth) canvas.width = frame.displayWidth
        if (canvas.height !== frame.displayHeight) canvas.height = frame.displayHeight
        canvas.getContext('2d', { alpha: false })?.drawImage(frame, 0, 0)
      },
      onFailure: (source) => { if (!ended) void message.error(source === 'camera' ? 'Camera video stopped.' : 'Screen sharing stopped.') },
    })
    pictures.current = relayVideo
    const cleanup = () => {
      if (ended) return
      ended = true
      window.removeEventListener('online', resume)
      window.removeEventListener('offline', drop)
      relayVideo.reset()
      pictures.current = null
      controller.abort()
      window.clearTimeout(timeout)
      window.clearTimeout(retryTimer)
      window.clearTimeout(handshakeTimer)
      stream?.getTracks().forEach(track => track.stop())
      mic.current = null
      node?.port.close()
      node?.disconnect()
      socket?.close()
      void audio.current?.close()
      audio.current = null
    }
    const finish = (error?: string) => {
      if (ended) return
      cleanup()
      if (error) void message.error(error)
      onEnd()
    }
    let timeout = window.setTimeout(() => finish('Voice relay timed out. Please try again.'), 60000)
    const peer = (connected: boolean, videoAvailable = false) => {
      paired = connected
      const hadVideo = videoPaired
      videoPaired = connected && videoAvailable
      setCanVideo(videoPaired && canEncode)
      if (hadVideo !== videoPaired) relayVideo.peerChanged(videoPaired)
      if (!connected) {
        if (!joined && !recovering) { setPhase('waiting'); return }
        setPhase('reconnecting')
        if (!recovering) {
          recovering = true
          window.clearTimeout(timeout)
          timeout = window.setTimeout(() => finish('Could not restore the support call.'), 55000)
        }
        return
      }
      window.clearTimeout(timeout)
      recovering = false
      retries = 0
      setPhase('connected')
      if (!joined) { joined = true; onJoined() }
    }
    function retry() {
      if (ended) return
      peer(false)
      setPhase('reconnecting')
      retryTimer = window.setTimeout(resume, Math.min(4000, 750 * 2 ** retries++) + Math.random() * 250)
    }
    // Only redial the disconnected socket. A healthy peer can wait in the same room.
    function resume() {
      if (ended || !retryTimer) return
      window.clearTimeout(retryTimer)
      retryTimer = 0
      void dial()
    }
    function drop() {
      if (ended || !socket) return
      const previous = socket
      socket = undefined
      window.clearTimeout(handshakeTimer)
      previous.close()
      retry()
    }
    retryNow.current = () => {
      if (socket?.readyState === WebSocket.OPEN && !paired) drop()
      resume()
    }
    window.addEventListener('online', resume)
    window.addEventListener('offline', drop)
    async function dial() {
      if (ended) return
      let ticket: string
      try {
        ticket = await requestTicket(AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]))
      } catch (error) {
        if (ended) return
        if (error instanceof TypeError || (error instanceof Error && error.name === 'TimeoutError')) retry()
        else finish(error instanceof Error ? error.message : 'Could not request a voice ticket.')
        return
      }
      if (ended) return
      let ws: WebSocket
      try { ws = new WebSocket(grant.url) }
      catch { finish('Check the DevSetu WebSocket URL.'); return }
      socket = ws
      ws.binaryType = 'arraybuffer'
      handshakeTimer = window.setTimeout(() => { if (socket === ws) drop() }, 10000)
      ws.onopen = () => {
        if (!ended && socket === ws) ws.send(JSON.stringify({ type: 'auth', ticket }))
      }
      let ready = false
      ws.onmessage = ({ data }) => {
        if (ended || socket !== ws) return
        if (typeof data === 'string') {
          let event
          try { event = JSON.parse(data) } catch { finish('Invalid voice relay response.'); return }
          if (event?.type === 'ready') {
            const format = event.media
            if (format?.codec !== 'pcm_s16le' || format.sampleRate !== 16000 || format.channels !== 1
              || format.frameMs !== 20 || format.frameBytes !== 640) {
              finish('Unsupported DevSetu voice format.')
              return
            }
            window.clearTimeout(handshakeTimer)
            ready = true
            if (!joined && !recovering) setPhase('waiting')
            if (event.video?.codec === 'vp8' && event.video?.maxFrameBytes === 60000) {
              void compatibility.then((capability) => {
                if (ended || socket !== ws || ws.readyState !== WebSocket.OPEN || capability === 'none') return
                canEncode = capability === 'send'
                ws.send(JSON.stringify({ type: 'video-capable' }))
              })
            }
          } else if (event?.type === 'peer' && ready && typeof event.connected === 'boolean') peer(event.connected, event.canVideo === true)
          else if (event?.type === 'video-state' && !event.active && (event.source === 'camera' || event.source === 'screen'))
            relayVideo.clearRemote(event.source)
          else if (event?.type === 'error') finish('Voice relay rejected the connection.')
        } else if (ready && paired && data instanceof ArrayBuffer && data.byteLength === 640) {
          node?.port.postMessage(data, [data])
        } else if (ready && videoPaired && data instanceof ArrayBuffer) {
          relayVideo.receive(data)
        }
      }
      ws.onclose = event => {
        if (ended || socket !== ws) return
        window.clearTimeout(handshakeTimer)
        socket = undefined
        if (event.code === 1003 || event.reason === 'frame-rate-limit' || event.reason === 'invalid-auth')
          finish('DevSetu rejected the voice stream.')
        else retry()
      }
    }
    async function connect() {
      const context = new AudioContext({ sampleRate: 16000, latencyHint: 'interactive' })
      audio.current = context
      const checkSpeaker = () => { if (!ended) setBlocked(context.state === 'suspended') }
      context.onstatechange = checkSpeaker
      checkSpeaker()
      void context.resume().catch(checkSpeaker)
      await context.audioWorklet.addModule(processorUrl)
      if (ended) return
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }, video: false,
      })
      if (ended) { stream.getTracks().forEach(track => track.stop()); return }
      const track = stream.getAudioTracks()[0]
      mic.current = track
      track.onended = () => finish('Microphone disconnected.')
      const processor = new AudioWorkletNode(context, 'frevdesk-voice', { outputChannelCount: [1] })
      node = processor
      processor.onprocessorerror = () => finish('Voice processing stopped.')
      context.createMediaStreamSource(stream).connect(processor)
      processor.connect(context.destination)
      // After a long main-thread stall, don't flush a burst of stale PCM into
      // the relay's 20-frame limit. Preserve small scheduling jitter.
      let nextFrame = 0
      processor.port.onmessage = ({ data }) => {
        const now = performance.now()
        if (nextFrame - now > 100) return
        if (paired && !ended && track.enabled && socket?.readyState === WebSocket.OPEN &&
          socket.bufferedAmount < (videoPaired ? 66400 : 6400)) {
          nextFrame = Math.max(now, nextFrame) + 19
          socket.send(data)
        }
      }
      await dial()
    }
    void connect().catch(error => finish(error?.name === 'NotAllowedError'
      ? 'Allow microphone access to join the voice call.' : 'Could not start voice. Check your microphone and relay settings.'))
    return cleanup
  }, [grant, requestTicket, onEnd, onJoined])

  const toggleVideo = async (source: VideoSource) => {
    const relay = pictures.current
    if (!relay) return
    if (localVideo[source] !== 'off') { relay.stop(source); return }
    if (!canVideo) return
    try { await relay.start(source) }
    catch (error) {
      if (pictures.current !== relay) return
      void message.error(source === 'camera' ? 'Check camera permissions.'
        : error instanceof Error && error.name === 'NotAllowedError' ? 'Select a screen or window and allow sharing in your browser.'
        : 'Cannot capture this screen. Check screen recording permissions or try a different window.')
    }
  }

  return <>
    <Tag color={phase === 'connected' ? 'green' : 'blue'}>
      {phase === 'starting' ? 'Connecting…' : phase === 'reconnecting' ? 'Reconnecting…' : phase === 'waiting' ? 'Waiting for the other participant…' : 'Voice call connected'}
    </Tag>
    {phase === 'reconnecting' && <Button icon={<ReloadOutlined />} onClick={() => retryNow.current()}>Retry now</Button>}
    {blocked && <Button onClick={() => void audio.current?.resume()}>Enable speaker</Button>}
    <Button disabled={phase === 'starting'} icon={muted ? <AudioMutedOutlined /> : <AudioOutlined />} onClick={() => {
      if (!mic.current) return
      mic.current.enabled = muted
      setMuted(!muted)
    }}>{muted ? 'Unmute' : 'Mute mic'}</Button>
    {phase === 'connected' && !canVideo && <span>Camera and screen sharing need compatible browsers on both sides.</span>}
    {(canVideo || localVideo.camera !== 'off' || localVideo.screen !== 'off') && <div className="frev-relay-video-controls">
      {!canVideo && <span>Video paused. Live sources will resume when the other person reconnects.</span>}
      <Button disabled={!canVideo && localVideo.camera === 'off'} icon={<VideoCameraOutlined />} onClick={() => void toggleVideo('camera')}>
        {localVideo.camera === 'starting' ? 'Cancel camera' : localVideo.camera === 'active' ? 'Turn camera off' : 'Turn camera on'}
      </Button>
      {typeof navigator.mediaDevices?.getDisplayMedia === 'function' ?
        <Button disabled={!canVideo && localVideo.screen === 'off'} icon={<DesktopOutlined />} onClick={() => void toggleVideo('screen')}>
          {localVideo.screen === 'starting' ? 'Cancel sharing' : localVideo.screen === 'active' ? 'Stop sharing' : 'Share screen'}
        </Button> : <span>Use a desktop browser to share your screen.</span>}
    </div>}
    <div className="frev-relay-pictures" hidden={!remoteVideo.camera && !remoteVideo.screen}>
      <canvas ref={cameraCanvas} role="img" aria-label="Other participant’s camera" hidden={!remoteVideo.camera} />
      <canvas ref={screenCanvas} role="img" aria-label="Other participant’s shared screen" hidden={!remoteVideo.screen} />
    </div>
  </>
}
