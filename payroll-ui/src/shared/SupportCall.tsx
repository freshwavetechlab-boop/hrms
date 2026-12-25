/* Generated from shared/SupportCall.tsx by sync-support-call.mjs */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, Button, Modal, Space, Tag, message } from 'antd'
import { AudioMutedOutlined, AudioOutlined, DesktopOutlined, PhoneFilled, PhoneOutlined } from '@ant-design/icons'
import type { RemoteTrack, Room } from 'livekit-client'
import ringtone from '../assets/support-ticket.wav'
import { RelayVoice, relayName, type RelayGrant } from './RelayVoice'
import './SupportCall.css'

type Grant = { transport?: 'LiveKit'; url: string; token: string }
type Call = { id: string; ticketNumber: string; transport?: 'LiveKit' | typeof relayName; state: 'ringing' | 'connecting' | 'connected' | 'missed'; grant?: Grant | RelayGrant; startedAt?: string }
type Request = (path: string, init: RequestInit) => Promise<Response>
type Props = { request: Request; ticketId?: number; employee?: string }

// Both clients use their authenticated API transport. Only the ticket owner can answer.
export function SupportCall({ request, ticketId, employee }: Props) {
  const admin = ticketId !== undefined
  const path = admin ? '/api/communications/frevoone-support' : '/api/ess/chat/support'
  const [call, setCall] = useState<Call | null>(null)
  const [busy, setBusy] = useState(false)
  const [startError, setStartError] = useState('')
  const [missed, setMissed] = useState<Call | null>(null)
  const [responding, setResponding] = useState(false)
  const current = useRef<Call | null>(null)
  const generation = useRef(0)
  const setCurrent = useCallback((value: Call | null) => {
    current.current = value
    setCall(value)
  }, [])
  const send = useCallback(async (action: string, id?: string, signal?: AbortSignal) => {
    const incoming = action === 'incoming'
    const target = incoming ? '/calls' : action === 'start' ? `/${ticketId}/calls` : `/calls/${id}/${action}`
    const response = await request(path + target, {
      method: incoming ? 'GET' : 'POST', signal, cache: 'no-store', keepalive: action === 'end' || action === 'decline',
    })
    if (action !== 'start' && [401, 403, 404].includes(response.status)) return null
    const data = await response.json().catch(() => null)
    if (!response.ok) {
      const fallback = response.status === 403 ? 'You do not have access to call this ticket.'
        : response.status === 401 ? 'Sign in again to call this employee.'
        : response.status === 404 ? 'The ticket or support calling endpoint could not be found.'
        : 'Support call unavailable.'
      throw new Error(data?.error || data?.message || fallback)
    }
    return data?.id ? data as Call : null
  }, [path, request, ticketId])

  const hangUp = useCallback(() => {
    const active = current.current
    generation.current++
    setCurrent(null)
    setBusy(false)
    if (active) void send(!admin && !active.grant ? 'decline' : 'end', active.id).catch(() => {})
  }, [admin, send, setCurrent])

  useEffect(() => {
    const leave = () => {
      generation.current++
      const active = current.current
      if (active && (admin || active.grant)) void send('end', active.id).catch(() => {})
      current.current = null
    }
    window.addEventListener('pagehide', leave)
    return () => { window.removeEventListener('pagehide', leave); leave() }
  }, [admin, send])

  const connected = !!call?.grant
  const id = call?.id
  useEffect(() => {
    if (busy || responding || (admin && !id)) return
    const controller = new AbortController()
    let timeout = 0
    let failures = 0
    const poll = async () => {
      try {
        const next = await send(connected ? 'heartbeat' : admin ? 'status' : 'incoming', id,
          AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]))
        if (controller.signal.aborted || current.current?.id !== id) return
        failures = 0
        if (!admin && !connected) setMissed(next?.state === 'missed' ? next : null)
        if (next?.state === 'missed') {
          setCurrent(null)
        } else if (!next && id) {
          setCurrent(null)
          void message.info(connected ? 'Call ended.' : 'Call declined, cancelled or unanswered.')
        } else if (next && !connected) setCurrent(next)
      } catch {
        if (controller.signal.aborted) return
        if (id && ++failures >= 3) {
          hangUp()
          void message.error('Lost the support call connection.')
          return
        }
      }
      if (!controller.signal.aborted) timeout = window.setTimeout(poll, connected ? 6000 : id ? 2000 : 6000)
    }
    void poll()
    return () => { controller.abort(); window.clearTimeout(timeout) }
  }, [admin, busy, responding, connected, hangUp, id, send, setCurrent])

  const joined = useCallback(() => {
    if (id) void send('joined', id).catch(() => {})
  }, [id, send])

  const voiceTicket = useCallback(async (signal: AbortSignal) => {
    const next = await send('ticket', id, signal)
    if (!next || next.id !== id || next.grant?.transport !== relayName || !next.grant.ticket)
      throw new Error('Voice ticket unavailable.')
    return next.grant.ticket
  }, [id, send])

  const resolveMissed = async (action: 'dismiss' | 'notify') => {
    if (!missed || responding) return
    setResponding(true)
    try {
      const result = await request(path + '/missed/' + missed.id + '/' + action, {
        method: 'POST', signal: AbortSignal.timeout(15000),
      })
      if (result.status === 404) void message.info('This missed call has already been handled.')
      else if (!result.ok) throw new Error()
      else if (action === 'notify') void message.success('Callback requested in ' + missed.ticketNumber)
      setMissed(null)
    } catch {
      void message.error('Could not update the missed call. Please try again.')
    } finally { setResponding(false) }
  }

  useEffect(() => {
    if (admin || !id || connected || busy) return
    const sound = new Audio(ringtone)
    const ring = () => { void sound.play().catch(() => {}) }
    ring()
    const timer = window.setInterval(ring, 4000)
    return () => { window.clearInterval(timer); sound.pause() }
  }, [admin, id, connected, busy])

  const begin = async () => {
    if (busy) return
    setStartError('')
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      void message.error('Open the portal over HTTPS in a browser with microphone access.')
      return
    }
    setBusy(true)
    const attempt = ++generation.current
    try {
      const next = await send(admin ? 'start' : 'accept', id, AbortSignal.timeout(15000))
      if (generation.current !== attempt) {
        if (next) void send('end', next.id).catch(() => {})
        return
      }
      if (!next) throw new Error('This call is no longer available.')
      setCurrent(next)
    } catch (error) {
      if (generation.current !== attempt) return
      setCurrent(null)
      const reason = error instanceof Error && error.name === 'TimeoutError'
        ? 'The support call request timed out. Refresh the ticket before trying again.'
        : error instanceof Error ? error.message : 'Unable to start this call.'
      if (admin) setStartError(reason)
      else void message.error(reason)
    } finally { if (generation.current === attempt) setBusy(false) }
  }

  return <>
    {!admin && missed && !call && <Modal open centered width={410} title={'FrevDesk Support · ' + missed.ticketNumber}
      footer={null} maskClosable={false} closable={false} keyboard={false} zIndex={1500}>
      <div className="frev-call">
        <div className="frev-call-ring frev-call-missed"><PhoneFilled /></div>
        <strong>You have a missed call</strong>
        <time dateTime={missed.startedAt}>{new Date(missed.startedAt!).toLocaleString('en-IN', {
          dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata',
        })} IST</time>
        <span>Notify support to request a call back on this ticket.</span>
        <Space>
          <Button disabled={responding} onClick={() => void resolveMissed('dismiss')}>Dismiss</Button>
          <Button type="primary" disabled={responding} onClick={() => void resolveMissed('notify')}>Notify support</Button>
        </Space>
      </div>
    </Modal>}
    {admin && <Button size="small" className="frev-call-start" icon={<PhoneOutlined />} loading={busy} disabled={!!call} onClick={begin}>Call</Button>}
    {admin && startError && <Alert type="error" showIcon message={startError} />}
    {call && <Modal open centered title={`FrevDesk Support · ${call.ticketNumber}`} width={connected && call.transport !== relayName ? 860 : 410}
      footer={null} maskClosable={false} keyboard={false} closable={false} zIndex={1500}>
      <div className="frev-call">
        {call.grant?.transport === relayName ? <RelayVoice grant={call.grant} requestTicket={voiceTicket} onEnd={hangUp} onJoined={joined} />
          : call.grant ? <CallMedia grant={call.grant} onEnd={hangUp} onJoined={joined} /> : <>
          <div className="frev-call-ring"><PhoneFilled /></div>
          <strong>{admin ? call.state === 'connecting' ? 'Connecting…' : `Calling ${employee || 'employee'}…` : 'Incoming support call'}</strong>
          <span>{admin ? 'Waiting for an answer in the employee portal.' : call.transport === relayName
            ? 'Accept to join a voice-only call using your microphone.' : 'Accept to talk using your microphone. Screen sharing is optional.'}</span>
        </>}
        <Space wrap>
          {!admin && !connected && <Button type="primary" icon={<PhoneFilled />} loading={busy} onClick={begin}>Accept</Button>}
          <Button danger type="primary" icon={<PhoneFilled />} onClick={hangUp}>{connected ? 'End call' : admin ? 'Cancel call' : 'Decline'}</Button>
        </Space>
      </div>
    </Modal>}
  </>
}

function CallMedia({ grant, onEnd, onJoined }: { grant: Grant; onEnd: () => void; onJoined: () => void }) {
  const room = useRef<Room | null>(null)
  const media = useRef<HTMLDivElement>(null)
  const [ready, setReady] = useState(false)
  const [joined, setJoined] = useState(false)
  useEffect(() => { if (joined) onJoined() }, [joined, onJoined])
  const [mic, setMic] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [blocked, setBlocked] = useState(false)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  useEffect(() => {
    let active = true
    const target = media.current!
    const attached = new Map<string, { track: RemoteTrack; element: HTMLMediaElement }>()
    const detach = (sid: string) => {
      const item = attached.get(sid)
      if (!item) return
      // The SDK may have detached the stream already. Its DOM node still belongs to us.
      item.track.detach(item.element)
      item.element.remove()
      attached.delete(sid)
    }
    const connect = async () => {
      const { Room, RoomEvent, Track } = await import('livekit-client')
      if (!active) return
      const session = new Room({ adaptiveStream: true })
      room.current = session
      const refresh = () => {
        setJoined(session.remoteParticipants.size > 0)
        setMic(session.localParticipant.isMicrophoneEnabled)
        setSharing(session.localParticipant.isScreenShareEnabled)
        setBlocked(!session.canPlaybackAudio)
      }
      session.on(RoomEvent.TrackSubscribed, (track, publication) => {
        if (track.source !== Track.Source.Microphone && track.source !== Track.Source.ScreenShare) return
        detach(publication.trackSid)
        const element = track.attach()
        attached.set(publication.trackSid, { track, element })
        element.autoplay = true
        if (element instanceof HTMLVideoElement) { element.playsInline = true; element.controls = true }
        target.appendChild(element)
      }).on(RoomEvent.TrackUnsubscribed, (track, publication) => {
        if (attached.get(publication.trackSid)?.track === track) detach(publication.trackSid)
      }).on(RoomEvent.TrackUnpublished, publication => detach(publication.trackSid))
        .on(RoomEvent.AudioPlaybackStatusChanged, refresh).on(RoomEvent.LocalTrackUnpublished, refresh)
        .on(RoomEvent.LocalTrackPublished, refresh).on(RoomEvent.ParticipantConnected, refresh)
        .on(RoomEvent.ParticipantDisconnected, onEnd).on(RoomEvent.Disconnected, onEnd)
      await session.connect(grant.url, grant.token)
      if (!active) { await session.disconnect(); return }
      refresh()
      try { await session.localParticipant.setMicrophoneEnabled(true) }
      catch { setError('Microphone is off. Allow microphone access, then select Unmute.') }
      if (active) { setReady(true); refresh() }
      else await session.disconnect()
    }
    void connect().catch(() => {
      if (active) { void message.error('Cannot connect to the LiveKit media server.'); onEnd() }
    })
    return () => {
      active = false
      room.current?.removeAllListeners()
      for (const sid of attached.keys()) detach(sid)
      void room.current?.disconnect()
      room.current = null
      target.replaceChildren()
    }
  }, [grant, onEnd])
  const toggle = async (screen: boolean) => {
    const session = room.current
    if (!session || pending) return
    setError('')
    setPending(true)
    try {
      const publication = screen
        ? await session.localParticipant.setScreenShareEnabled(!sharing, { audio: false })
        : await session.localParticipant.setMicrophoneEnabled(!mic)
      if (room.current !== session) publication?.track?.stop()
    } catch {
      setError(screen ? 'Screen sharing cancelled or unavailable.' : 'Check your microphone permissions.')
    } finally {
      setMic(session.localParticipant.isMicrophoneEnabled)
      setSharing(session.localParticipant.isScreenShareEnabled)
      setPending(false)
    }
  }
  return <>
    <Tag color={joined ? 'green' : 'blue'}>{!ready ? 'Connecting…' : joined ? 'Voice call connected' : 'Waiting for the other participant…'}</Tag>
    <div className="frev-call-media" ref={media} />
    {error && <Alert type="warning" showIcon message={error} />}
    {blocked && <Button onClick={() => void room.current?.startAudio()}>Enable speaker</Button>}
    <Space wrap>
      <Button disabled={!ready || pending} icon={mic ? <AudioOutlined /> : <AudioMutedOutlined />} onClick={() => void toggle(false)}>{mic ? 'Mute mic' : 'Unmute'}</Button>
      <Button disabled={!ready || pending || !navigator.mediaDevices?.getDisplayMedia} danger={sharing}
        icon={<DesktopOutlined />} onClick={() => void toggle(true)}>{sharing ? 'Stop sharing' : 'Share screen'}</Button>
    </Space>
  </>
}
