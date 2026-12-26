/* Generated from shared/SupportCall.tsx by sync-support-call.mjs */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Alert, Button, Modal, Space, Tag, message } from 'antd'
import { AudioMutedOutlined, AudioOutlined, DesktopOutlined, MinusOutlined, PhoneFilled, PhoneOutlined, SyncOutlined, VideoCameraOutlined } from '@ant-design/icons'
import type { RemoteTrack, Room } from 'livekit-client'
import ringtone from '../assets/support-ticket.wav'
import { RelayVoice, relayName, type RelayGrant } from './RelayVoice'
import './SupportCall.css'

type Grant = { transport?: 'LiveKit'; url: string; token: string }
type Call = { id: string; ticketNumber: string; direct?: boolean; incoming?: boolean; transport?: 'LiveKit' | typeof relayName; state: 'ringing' | 'connecting' | 'connected' | 'missed'; grant?: Grant | RelayGrant; startedAt?: string }
type Request = (path: string, init: RequestInit) => Promise<Response>
type Props = { request: Request; children?: ReactNode }
type CallTarget = { employee?: string; onMinimize?: () => void } & (
  { ticketId: number; employeeId?: never; adminId?: never }
  | { employeeId: number; clientId: number; ticketId?: never; adminId?: never }
  | { adminId: number; employeeId?: never; ticketId?: never }
)
const AdminCall = createContext<{
  start: (target: CallTarget) => void; busy: boolean; active: boolean; target?: CallTarget; error: string
} | null>(null)

export function SupportCallButton(target: CallTarget) {
  const session = useContext(AdminCall)
  if (!session) return null
  const own = session.target?.ticketId === target.ticketId && session.target?.employeeId === target.employeeId && session.target?.adminId === target.adminId
  return <>
    <Button size={target.employeeId ? 'large' : 'small'} className="frev-call-start" icon={<PhoneOutlined />} loading={own && session.busy}
      disabled={session.active || session.busy} onClick={() => session.start(target)}>{target.employeeId ? 'Call on ESS' : 'Call'}</Button>
    {own && session.error && <Alert type="error" showIcon message={session.error} />}
  </>
}

// The portal selects the API. The invitation determines which admin answers.
export function SupportCall({ request, children }: Props) {
  const admin = children !== undefined
  const [target, setTarget] = useState<CallTarget>()
  const [minimized, setMinimized] = useState(false)
  const [activity, setActivity] = useState('Connecting')
  const path = admin ? '/api/communications/frevoone-support' : '/api/ess/chat/support'
  const [call, setCall] = useState<Call | null>(null)
  const answering = !admin || !!call?.incoming
  const [busy, setBusy] = useState(false)
  const [startError, setStartError] = useState('')
  const [missed, setMissed] = useState<Call | null>(null)
  const [responding, setResponding] = useState(false)
  const current = useRef<Call | null>(null)
  const generation = useRef(0)
  const setCurrent = useCallback((value: Call | null) => {
    current.current = value
    setCall(value)
    if (!value) {
      setMinimized(false)
      setActivity('Connecting')
    }
  }, [])
  const send = useCallback(async (action: string, id?: string, signal?: AbortSignal, direct = current.current?.direct) => {
    const incoming = action === 'incoming'
    const target = incoming ? '/calls' : action === 'start' ? id : `/calls/${id}/${action}`
    const base = admin && (incoming || direct) ? '/api/communications/admin-calls' : path
    const response = await request(base + target, {
      method: incoming ? 'GET' : 'POST', signal, cache: 'no-store', keepalive: action === 'end' || action === 'decline',
    })
    if (action !== 'start' && [401, 403, 404].includes(response.status)) return null
    const data = await response.json().catch(() => null)
    if (!response.ok) {
      const fallback = response.status === 403 ? 'You do not have access to call this ticket.'
        : response.status === 401 ? 'Sign in again to call this employee.'
        : response.status === 404 ? 'The ticket or support calling endpoint could not be found.'
        : 'Support call unavailable.'
      const reason = data?.error || data?.message || fallback
      if (action === 'ticket' && (response.status === 408 || response.status === 429 || response.status >= 500))
        throw new TypeError(reason)
      throw new Error(reason)
    }
    return data?.id ? data as Call : null
  }, [path, request])

  const hangUp = useCallback(() => {
    const active = current.current
    generation.current++
    setCurrent(null)
    setBusy(false)
    if (active) void send((!admin || active.incoming) && !active.grant ? 'decline' : 'end', active.id, undefined, active.direct).catch(() => {})
  }, [admin, send, setCurrent])

  useEffect(() => {
    const leave = () => {
      generation.current++
      const active = current.current
      if (active && ((admin && !active.incoming) || active.grant)) void send('end', active.id).catch(() => {})
      current.current = null
    }
    window.addEventListener('pagehide', leave)
    return () => { window.removeEventListener('pagehide', leave); leave() }
  }, [admin, send])

  const connected = !!call?.grant
  const id = call?.id
  useEffect(() => {
    if (busy || responding) return
    const controller = new AbortController()
    let timeout = 0
    let lastSuccess = Date.now()
    let failures = 0
    const poll = async () => {
      try {
        const next = await send(connected ? 'heartbeat' : id && !answering ? 'status' : 'incoming', id,
          AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]))
        if (controller.signal.aborted || current.current?.id !== id) return
        lastSuccess = Date.now()
        failures = 0
        if (!admin && !connected) setMissed(next?.state === 'missed' ? next : null)
        if (next?.state === 'missed') {
          setCurrent(null)
        } else if (!next && id) {
          setCurrent(null)
          void message.info(connected ? 'Call ended.' : 'Call declined, cancelled or unanswered.')
        } else if (next && !connected) {
          if (next.incoming && !id) { setTarget(undefined); setStartError('') }
          setCurrent(next)
        }
      } catch {
        if (controller.signal.aborted) return
        failures++
        // The API keeps an accepted invitation alive for 65 seconds between heartbeats.
        if (id && (connected ? Date.now() - lastSuccess >= 55000 : failures >= 3)) {
          hangUp()
          void message.error('Lost the support call connection.')
          return
        }
      }
      if (!controller.signal.aborted) timeout = window.setTimeout(poll, failures && id ? 2000 : connected ? 6000 : id ? 2000 : 6000)
    }
    void poll()
    return () => { controller.abort(); window.clearTimeout(timeout) }
  }, [admin, answering, busy, responding, connected, hangUp, id, send, setCurrent])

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
    if (!answering || !id || connected || busy) return
    const sound = new Audio(ringtone)
    const ring = () => { void sound.play().catch(() => {}) }
    ring()
    const timer = window.setInterval(ring, 4000)
    return () => { window.clearInterval(timer); sound.pause() }
  }, [answering, id, connected, busy])

  const begin = async (destination?: CallTarget) => {
    if (busy || (destination ? !admin || current.current : !answering || !id)) return
    setTarget(destination)
    setStartError('')
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      void message.error('Open the portal over HTTPS in a browser with microphone access.')
      return
    }
    setBusy(true)
    const attempt = ++generation.current
    try {
      const startPath = destination?.adminId ? `/users/${destination.adminId}/calls` : destination?.employeeId !== undefined
        ? `/employees/${destination.employeeId}/calls?clientId=${destination.clientId}`
        : `/${destination?.ticketId}/calls`
      const next = await send(destination ? 'start' : 'accept', destination ? startPath : id, AbortSignal.timeout(15000),
        !!destination?.adminId || !!call?.direct)
      if (generation.current !== attempt) {
        if (next) void send('end', next.id, undefined, next.direct).catch(() => {})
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
      if (destination) setStartError(reason)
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
    {admin && <AdminCall.Provider value={{ start: begin, busy, active: !!call, target, error: startError }}>
      {children}
    </AdminCall.Provider>}
    {minimized && call && createPortal(<CallBubble activity={activity} ticket={call.ticketNumber}
      restore={() => setMinimized(false)} />, document.body)}
    {call && <Modal open={!minimized} forceRender centered title={<div className="frev-call-title">
      <span>{call.direct ? 'Admin call' : 'FrevDesk Support'} · {call.ticketNumber}</span>
      {connected && <Button type="text" title="Minimize call" aria-label="Minimize call" icon={<MinusOutlined />}
        onClick={() => { setMinimized(true); target?.onMinimize?.() }} />}
    </div>} width={connected ? 860 : 410}
      footer={null} maskClosable={false} keyboard={false} closable={false} zIndex={1500}>
      <div className="frev-call">
        {call.grant?.transport === relayName ? <RelayVoice grant={call.grant} requestTicket={voiceTicket} onEnd={hangUp} onJoined={joined} onActivity={setActivity} />
          : call.grant ? <CallMedia grant={call.grant} cameraAllowed={!!call.direct} onEnd={hangUp} onJoined={joined} onActivity={setActivity} /> : <>
          <div className="frev-call-ring"><PhoneFilled /></div>
          <strong>{!answering ? call.state === 'connecting' ? 'Connecting…' : `Calling ${target?.employee || 'employee'}…` : call.direct ? `${call.ticketNumber} is calling` : 'Incoming support call'}</strong>
          <span>{!answering ? call.direct ? 'Waiting for an answer in the admin portal.' : 'Waiting for an answer in the employee portal.' : call.direct || call.transport === relayName
            ? 'Accept to talk using your microphone. Camera and screen sharing are optional.' : 'Accept to talk using your microphone. Screen sharing is optional.'}</span>
        </>}
        <Space wrap>
          {answering && !connected && <Button type="primary" icon={<PhoneFilled />} loading={busy} onClick={() => void begin()}>Accept</Button>}
          <Button danger type="primary" icon={<PhoneFilled />} onClick={hangUp}>{connected ? 'End call' : answering ? 'Decline' : 'Cancel call'}</Button>
        </Space>
      </div>
    </Modal>}
  </>
}

function CallBubble({ activity, ticket, restore }: { activity: string; ticket: string; restore: () => void }) {
  const drag = useRef<{ start: number; offset: number; moved: boolean } | null>(null)
  const waiting = activity === 'Reconnecting' || activity === 'Connecting'
  return <button type="button" className="frev-call-bubble" data-waiting={waiting}
    aria-label={`Restore call · ${activity} · ${ticket}`} title={`${activity} · Restore call · ${ticket}`}
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0) return
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { start: event.clientY, offset: event.clientY - event.currentTarget.getBoundingClientRect().top, moved: false }
    }}
    onPointerMove={event => {
      const point = drag.current
      if (!point || !event.currentTarget.hasPointerCapture(event.pointerId) || Math.abs(event.clientY - point.start) < 5) return
      point.moved = true
      event.currentTarget.style.top = `clamp(14px, ${event.clientY - point.offset}px, 100dvh - 80px)`
    }}
    onClick={event => { if (!event.detail || !drag.current?.moved) restore() }}>
    <PhoneFilled />
    <span>{waiting ? <SyncOutlined spin /> : activity === 'Sharing screen' ? <DesktopOutlined />
      : activity === 'Camera on' ? <VideoCameraOutlined /> : activity === 'Muted' ? <AudioMutedOutlined /> : '✓'}</span>
  </button>
}

function CallMedia({ grant, cameraAllowed, onEnd, onJoined, onActivity }: { grant: Grant; cameraAllowed: boolean; onEnd: () => void; onJoined: () => void; onActivity: (value: string) => void }) {
  const room = useRef<Room | null>(null)
  const media = useRef<HTMLDivElement>(null)
  const [ready, setReady] = useState(false)
  const [joined, setJoined] = useState(false)
  useEffect(() => { if (joined) onJoined() }, [joined, onJoined])
  const [mic, setMic] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [camera, setCamera] = useState(false)
  useEffect(() => {
    onActivity(sharing ? 'Sharing screen' : !joined ? 'Connecting' : camera ? 'Camera on' : mic ? 'In call' : 'Muted')
  }, [sharing, camera, joined, mic, onActivity])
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
        setCamera(session.localParticipant.isCameraEnabled)
        setBlocked(!session.canPlaybackAudio)
      }
      session.on(RoomEvent.TrackSubscribed, (track, publication) => {
        if (track.source !== Track.Source.Microphone && track.source !== Track.Source.ScreenShare && !(cameraAllowed && track.source === Track.Source.Camera)) return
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
  }, [grant, cameraAllowed, onEnd])
  const toggle = async (source: 'camera' | 'screen' | 'mic') => {
    const session = room.current
    if (!session || pending) return
    setError('')
    setPending(true)
    try {
      const publication = source === 'camera' ? await session.localParticipant.setCameraEnabled(!camera) : source === 'screen'
        ? await session.localParticipant.setScreenShareEnabled(!sharing, { audio: false })
        : await session.localParticipant.setMicrophoneEnabled(!mic)
      if (room.current !== session) publication?.track?.stop()
    } catch {
      setError(source === 'screen' ? 'Screen sharing cancelled or unavailable.' : source === 'camera' ? 'Check your camera permissions.' : 'Check your microphone permissions.')
    } finally {
      setMic(session.localParticipant.isMicrophoneEnabled)
      setCamera(session.localParticipant.isCameraEnabled)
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
      <Button disabled={!ready || pending} icon={mic ? <AudioOutlined /> : <AudioMutedOutlined />} onClick={() => void toggle('mic')}>{mic ? 'Mute mic' : 'Unmute'}</Button>
      {cameraAllowed && <Button disabled={!ready || pending} icon={<VideoCameraOutlined />} onClick={() => void toggle('camera')}>{camera ? 'Turn camera off' : 'Turn camera on'}</Button>}
      <Button disabled={!ready || pending || !navigator.mediaDevices?.getDisplayMedia} danger={sharing}
        icon={<DesktopOutlined />} onClick={() => void toggle('screen')}>{sharing ? 'Stop sharing' : 'Share screen'}</Button>
    </Space>
  </>
}
