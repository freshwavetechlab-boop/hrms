/* Generated from shared/RelayVoice.tsx by sync-support-call.mjs */
import { useEffect, useRef, useState } from 'react'
import { AudioMutedOutlined, AudioOutlined } from '@ant-design/icons'
import { Button, Tag, message } from 'antd'
// AudioWorkletGlobalScope needs a plain module, without Vite's Web Worker bootstrap.
import processorUrl from './RelayVoice.worklet.js?url&no-inline'

export const relayName = 'devsetu-websocket'
export type RelayGrant = { transport: typeof relayName; url: string; ticket?: string }

export function RelayVoice({ grant, requestTicket, onEnd, onJoined }: {
  grant: RelayGrant; requestTicket: (signal: AbortSignal) => Promise<string>; onEnd: () => void; onJoined: () => void
}) {
  const [phase, setPhase] = useState<'starting' | 'waiting' | 'connected' | 'reconnecting'>('starting')
  const [blocked, setBlocked] = useState(false)
  const [muted, setMuted] = useState(false)
  const audio = useRef<AudioContext | null>(null)
  const mic = useRef<MediaStreamTrack | null>(null)

  useEffect(() => {
    let ended = false
    let joined = false
    let paired = false
    let retries = 0
    let retryTimer = 0
    let handshakeTimer = 0
    const controller = new AbortController()
    let socket: WebSocket | undefined
    let node: AudioWorkletNode | undefined
    let stream: MediaStream | undefined
    const cleanup = () => {
      ended = true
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
    const peer = (connected: boolean) => {
      paired = connected
      if (!connected && !joined) { setPhase('waiting'); return }
      window.clearTimeout(timeout)
      if (!connected) {
        setPhase('reconnecting')
        timeout = window.setTimeout(() => finish('The other participant disconnected.'), 30000)
        return
      }
      setPhase('connected')
      if (!joined) { joined = true; onJoined() }
    }
    function retry() {
      if (ended) return
      peer(false)
      if (retries >= 3) { finish('Could not reconnect to the voice relay.'); return }
      setPhase('reconnecting')
      retryTimer = window.setTimeout(() => void dial(), 750 * 2 ** retries++)
    }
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
      handshakeTimer = window.setTimeout(() => ws.close(), 10000)
      ws.onopen = () => {
        if (!ended) ws.send(JSON.stringify({ type: 'auth', ticket }))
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
            if (!joined) setPhase('waiting')
          } else if (event?.type === 'peer' && ready && typeof event.connected === 'boolean') peer(event.connected)
          else if (event?.type === 'error') finish('Voice relay rejected the connection.')
        } else if (ready && paired && data instanceof ArrayBuffer && data.byteLength === 640) {
          node?.port.postMessage(data, [data])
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
      processor.port.onmessage = ({ data }) => {
        if (paired && !ended && track.enabled && socket?.readyState === WebSocket.OPEN && socket.bufferedAmount < 6400)
          socket.send(data)
      }
      await dial()
    }
    void connect().catch(error => finish(error?.name === 'NotAllowedError'
      ? 'Allow microphone access to join the voice call.' : 'Could not start voice. Check your microphone and relay settings.'))
    return cleanup
  }, [grant, requestTicket, onEnd, onJoined])

  return <>
    <Tag color={phase === 'connected' ? 'green' : 'blue'}>
      {phase === 'starting' ? 'Connecting…' : phase === 'reconnecting' ? 'Reconnecting…' : phase === 'waiting' ? 'Waiting for the other participant…' : 'Voice call connected'}
    </Tag>
    {blocked && <Button onClick={() => void audio.current?.resume()}>Enable speaker</Button>}
    <Button disabled={phase === 'starting'} icon={muted ? <AudioMutedOutlined /> : <AudioOutlined />} onClick={() => {
      if (!mic.current) return
      mic.current.enabled = muted
      setMuted(!muted)
    }}>{muted ? 'Unmute' : 'Mute mic'}</Button>
  </>
}
