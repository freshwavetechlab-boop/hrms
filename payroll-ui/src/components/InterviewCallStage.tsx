import { useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Button, Input } from 'antd'
import { SendOutlined, SettingOutlined, AppstoreOutlined } from '@ant-design/icons'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import { ParticipantKind, RoomEvent, Track, type Participant, type Room } from 'livekit-client'
import { isInterviewMicrophone } from '../services/interviewVoicePlayback'
import type { InterviewDevicePreferences, InterviewInputKind, MeetingAccessIssue } from '../services/interviewDeviceCheck'
import MeetingAccessHelp from './MeetingAccessHelp'
import { initials, packetTopic, readPacket, reactions, type RoomPacket } from '../services/interviewCall'
import { InterviewDeviceSelectors } from './InterviewDeviceCheck'
import { CallButton, CallIcon, ParticipantName, RoomSpeaker, SpeakerButton, VoiceRipples } from './InterviewControls'
import './InterviewCallStage.css'

function MediaTrack({ track, local }: { track: Track; local: boolean }) {
  const target = useRef<HTMLDivElement>(null)
  const { muted } = useContext(RoomSpeaker)
  useLayoutEffect(() => {
    const element = track.attach()
    element.autoplay = true
    if (element instanceof HTMLVideoElement) { element.playsInline = true; element.muted = local }
    target.current?.appendChild(element)
    return () => { track.detach(element); element.remove() }
  }, [track, local])
  useLayoutEffect(() => {
    const output = target.current?.querySelector('audio')
    if (output) output.muted = muted
  }, [track, muted])
  return <div ref={target} style={{ display: 'contents' }} />
}

const displayName = (p: Participant) => p.isLocal ? 'You' : p.name || (p.identity === 'candidate' ? 'Candidate' : p.identity.startsWith('guest-') ? 'Guest' : 'Panel member')
const micEnabled = (p: Participant) => [...p.trackPublications.values()].some(pub => isInterviewMicrophone(pub) && !pub.isMuted)
const panels = { people: 'People', chat: 'In-call messages', devices: 'Audio & video', info: 'Meeting details', tools: 'Interview tools', more: 'More options' }
const panelIcons = { people: 'employees', chat: 'smsChat', devices: 'settings', info: 'calendarCheck', tools: 'jobBag', more: 'dropdown' } as const
type Panel = keyof typeof panels
type Chat = { name: string; time: string; text: string }
type Props = {
  room: Room; connection: string; interactive: boolean; micOn: boolean; busy: boolean; audioBlocked: boolean
  devices: InterviewDevicePreferences; availableDevices: MediaDeviceInfo[]; onSelect: (kind: MediaDeviceKind, id: string) => void
  onToggle: (kind: InterviewInputKind) => Promise<void>; onError: (error: string) => void; onLeave: () => void
  onEnd?: () => void; details?: ReactNode; tools?: ReactNode; label?: string; onTools?: () => void; recording?: boolean; questionPending?: boolean
}

export default function InterviewCallStage({ room, connection, interactive, devices, availableDevices, onSelect, onToggle, micOn, busy, audioBlocked, onError, onLeave, onEnd, details, tools, label, onTools, recording, questionPending }: Props) {
  const [panel, changePanel] = useState<Panel | null>(null)
  const [grid, setGrid] = useState(false)
  const [pin, setPin] = useState('')
  const [hands, setHands] = useState<Set<string>>(() => new Set())
  const [messages, setMessages] = useState<Chat[]>([])
  const [seen, setSeen] = useState<Chat>()
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [issue, setIssue] = useState<MeetingAccessIssue>()
  const [emoji, setEmoji] = useState(false)
  const [reaction, setReaction] = useState<{ icon: string; name: string }>()
  const scroll = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLElement>(null)
  const me = room.localParticipant
  const connected = connection === 'connected'
  const people = [me, ...room.remoteParticipants.values()].filter(p => p.kind !== ParticipantKind.EGRESS)
  const unread = messages.length > 0 && messages.at(-1) !== seen && panel !== 'chat'
  const setPanel = (next: Panel | null) => {
    if (panel === 'chat') setSeen(messages.at(-1))
    changePanel(next)
  }
  const togglePanel = (next: Panel) => {
    setEmoji(false)
    if (next === 'tools') onTools?.()
    setPanel(panel === next ? null : next)
  }
  const supported = typeof navigator.mediaDevices?.getDisplayMedia === 'function'
  const toggleDevice = (kind: InterviewInputKind) => {
    void onToggle(kind).catch(error => setIssue({ kind, error }))
  }
  const receive = (p: Participant, packet: RoomPacket) => {
    const name = displayName(p)
    if (packet.kind === 'hand') {
      setHands(prev => { const copy = new Set(prev); if (packet.raised) copy.add(p.identity); else copy.delete(p.identity); return copy })
    } else if (packet.kind === 'reaction') setReaction({ icon: packet.text, name })
    else setMessages(prev => [...prev.slice(-99), { name, text: packet.text, time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }])
  }
  useEffect(() => {
    if (!interactive) return
    const receiveData = (bytes: Uint8Array, p?: Participant, _kind?: unknown, topic?: string) => {
      const packet = readPacket(bytes, topic)
      if (p && packet && room.remoteParticipants.has(p.identity)) receive(p, packet)
    }
    const left = (p: Participant) => {
      setHands(prev => { const copy = new Set(prev); copy.delete(p.identity); return copy })
      setPin(current => current === p.identity || current === p.identity + ':screen' ? '' : current)
    }
    room.on(RoomEvent.DataReceived, receiveData).on(RoomEvent.ParticipantDisconnected, left)
    return () => { room.off(RoomEvent.DataReceived, receiveData).off(RoomEvent.ParticipantDisconnected, left) }
  }, [room, interactive])
  useEffect(() => {
    if (!reaction) return
    const timer = window.setTimeout(() => setReaction(undefined), 3500)
    return () => window.clearTimeout(timer)
  }, [reaction])
  useEffect(() => {
    if (panel === 'chat') {
      if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight
    }
  }, [panel, messages])
  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector('[role="dialog"],dialog[open]')) return
      if (e.key === 'Escape') { setPanel(null); setEmoji(false); return }
      if (!connected || busy || e.altKey || e.shiftKey || !(e.metaKey || e.ctrlKey)) return
      if (e.target instanceof HTMLElement && e.target.closest('input,textarea,select,[contenteditable]')) return
      const key = e.key.toLowerCase()
      if (key !== 'd' && key !== 'e') return
      e.preventDefault()
      if (!e.repeat) toggleDevice(key === 'd' ? 'microphone' : 'camera')
    }
    document.addEventListener('keydown', shortcut)
    return () => document.removeEventListener('keydown', shortcut)
  })
  async function send(packet: RoomPacket) {
    if (!connected || !interactive) return
    setEmoji(false)
    if (packet.kind === 'chat') setSending(true)
    try {
      await me.publishData(new TextEncoder().encode(JSON.stringify(packet)), { reliable: true, topic: packetTopic })
      receive(me, packet)
      if (packet.kind === 'chat') setDraft('')
    } catch { onError('Could not send to the room. Check the call connection and retry.') }
    finally { if (packet.kind === 'chat') setSending(false) }
  }
  const present = async () => {
    if (!connected || sharing) return
    if (!supported && !me.isScreenShareEnabled) { setIssue({ kind: 'screen' }); return }
    setSharing(true)
    try {
      const start = !me.isScreenShareEnabled
      await me.setScreenShareEnabled(start, { audio: true, contentHint: 'detail' })
      if (start && !stage.current) await me.setScreenShareEnabled(false)
      else if (start) { setGrid(false); setPin(''); setPanel(null) }
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) setIssue({ kind: 'screen', error })
    } finally { setSharing(false) }
  }
  const fullscreen = async () => {
    setPanel(null)
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await (stage.current?.closest('main') ?? document.documentElement).requestFullscreen()
    } catch { onError('Fullscreen is unavailable in this browser.') }
  }
  const presenting = people.filter(p => p.isScreenShareEnabled && p.getTrackPublication(Track.Source.ScreenShare)?.track)
  const participants = people.map(p => ({ p, screen: false, id: p.identity }))
  const tiles = [...presenting.map(p => ({ p, screen: true, id: p.identity + ':screen' })), ...participants]
  const focus = tiles.length < 2 ? undefined : tiles.find(tile => tile.id === pin) || (!grid && presenting.length ? tiles[0] : undefined)
  const duo = !grid && !focus && tiles.length === 2
  const cols = Math.ceil(Math.sqrt(tiles.length))
  const style = { '--iv-cols': cols, '--iv-rows': Math.ceil(tiles.length / cols) } as CSSProperties
  const tileView = ({ p, screen, id }: typeof tiles[number]) => {
    const pub = p.getTrackPublication(screen ? Track.Source.ScreenShare : Track.Source.Camera)
    const name = displayName(p)
    const liveVideo = pub?.track && !pub.isMuted
    const tone = p.isLocal ? 'self' : p.identity === 'candidate' ? 'candidate' : 'panel'
    return <article key={id} className={'iv-tile ' + tone + (screen ? ' presentation' : '') + (p.isSpeaking && !screen ? ' speaking' : '')}>
      {liveVideo && pub.track ? <MediaTrack track={pub.track} local={p.isLocal} /> : <span className="iv-avatar">{p.isSpeaking && !screen && <VoiceRipples/>}{initials(p.name || name)}</span>}
      <div className="iv-name">{!screen && hands.has(p.identity) && <CallIcon icon="hand" />}
        <ParticipantName name={p.name || name} localLabel={p.isLocal ? (screen ? 'Your screen' : 'You') : undefined} suffix={screen && !p.isLocal ? ' is presenting' : undefined}/>
      </div>
      <div className="iv-indicators">
        {tiles.length > 1 && <CallButton label={(pin === id ? 'Unpin ' : 'Pin ') + name + (screen ? ' presentation' : '')} icon="pin" tone={pin === id ? 'active' : ''} onClick={() => setPin(pin === id ? '' : id)} />}
        {!screen && !micEnabled(p) && <span title="Muted"><CallIcon icon="micOff" /></span>}
        {!screen && p.isSpeaking && <span className="iv-speaking" aria-label="Speaking"><i/><i/><i/></span>}
      </div>
    </article>
  }
  const reactionPicker = <div className="iv-reactions">{reactions.map(icon => <button type="button" key={icon} aria-label={'React ' + icon} onClick={() => void send({ kind: 'reaction', text: icon })}>{icon}</button>)}</div>
  const handButton = <CallButton icon="hand" label={hands.has(me.identity) ? 'Lower hand' : 'Raise hand'} disabled={!connected} tone={hands.has(me.identity) ? 'active' : ''} pressed={hands.has(me.identity)} onClick={() => void send({ kind: 'hand', raised: !hands.has(me.identity) })} />
  const clock = <CallClock />
  const rail = (key: Panel, icon: 'info' | 'people' | 'chat' | 'notes', badge?: ReactNode) =>
    <CallButton icon={icon} label={panels[key]} tone={panel === key ? 'active' : 'plain'} onClick={() => togglePanel(key)}>{badge}</CallButton>
  const leave = <CallButton icon="hangup" label="Leave call" tone="end" onClick={onLeave} />
  return <section className="iv-call" aria-label="Video meeting" ref={stage}>
    {connected && issue && <MeetingAccessHelp issue={issue} close={() => setIssue(undefined)} retry={() => {
      if (issue.kind === 'screen' && !me.isScreenShareEnabled) void present()
      if (issue.kind === 'camera' && !me.isCameraEnabled) toggleDevice('camera')
      if (issue.kind === 'microphone' && !micOn) toggleDevice('microphone')
    }}/>}
    <div className="iv-call-body">
      <div className="iv-space">
        {!connected && <div className="iv-banner" role="status">{connection === 'connecting' ? 'Connecting to the video room…' : 'Reconnecting…'}</div>}
        {connected && people.length === 1 && <div className="iv-banner" role="status">You're the only one here</div>}
        {recording && <div className="iv-recording">● Recording enabled</div>}
        {me.isScreenShareEnabled && <div className="iv-sharing">You’re presenting <button onClick={() => void present()}>Stop presenting</button></div>}
        {audioBlocked && <Button className="iv-unmute" onClick={() => void room.startAudio().catch(() => onError('Allow sound in this browser, then try again.'))}>Enable call audio</Button>}
        {reaction && <div className="iv-reaction" role="status"><span>{reaction.icon}</span>{reaction.name}</div>}
        <div className={'iv-tiles' + (focus ? ' focus' : duo ? ' duo' : '')} style={style}>
          {focus ? <>{tileView(focus)}<div className="iv-filmstrip">{tiles.filter(t => t.id !== focus.id).map(tileView)}</div></> : tiles.map(tileView)}
        </div>
        {people.filter(p => !p.isLocal).flatMap(p => [...p.trackPublications.values()].map(pub => pub.track && pub.kind === 'audio'
          ? <MediaTrack key={pub.trackSid} track={pub.track} local={false} /> : null))}
      </div>
      {panel && <aside className="iv-rail" aria-label={panels[panel]}>
        <div className="iv-rail-title"><strong><WorkspaceIcon icon={panelIcons[panel]}/>{panels[panel]}</strong><CallButton icon="close" label="Close panel" onClick={() => setPanel(null)} tone="plain" /></div>
        {panel === 'chat' && <>
          <div className="iv-chat" ref={scroll} role="log">
            <p>Messages are visible to everyone in this call. Your chat history clears when you leave.</p>
            {messages.map((message, index) => <section key={index}><b><ParticipantName name={message.name}/></b> <small>{message.time}</small><div>{message.text}</div></section>)}
          </div>
          <form className="iv-write" onSubmit={event => { event.preventDefault(); if (draft.trim() && !sending) void send({ kind: 'chat', text: draft.trim() }) }}>
            <Input aria-label="Chat message" placeholder="Send a message" bordered={false} value={draft} disabled={sending} maxLength={800} onChange={e => setDraft(e.target.value)} />
            <Button type="text" aria-label="Send message" htmlType="submit" disabled={!draft.trim() || !connected || sending} icon={<SendOutlined />} />
          </form>
        </>}
        {panel !== 'chat' && <div className="iv-rail-content">
          {panel === 'people' && people.map(p => <div key={p.identity} className="iv-person">
            <span className="iv-avatar">{initials(p.name || displayName(p))}</span>
            <strong><ParticipantName name={p.name || displayName(p)} localLabel={p.isLocal ? 'You' : undefined}/></strong>
            {hands.has(p.identity) && <CallIcon icon="hand"/>}<CallIcon icon={micEnabled(p) ? 'mic' : 'micOff'}/>
          </div>)}
          {panel === 'info' && details}
          {panel === 'tools' && tools}
          {panel === 'devices' && <><InterviewDeviceSelectors preferences={devices} devices={availableDevices} disabled={!connected || busy} onSelect={onSelect} />
            <small>Ctrl / ⌘ + D · Microphone<br/>Ctrl / ⌘ + E · Camera</small></>}
          {panel === 'more' && <div className="iv-menu">
            <button onClick={() => setPanel('devices')}><WorkspaceIcon icon="settings"><SettingOutlined /></WorkspaceIcon>Audio & video</button>
            <button onClick={() => { setGrid(!grid); setPin(''); setPanel(null) }}><WorkspaceIcon icon="employeeCards"><AppstoreOutlined /></WorkspaceIcon>{grid ? 'Use automatic layout' : 'Use tiled layout'}</button>
            <button onClick={() => void fullscreen()}><CallIcon icon="full"/>{document.fullscreenElement ? 'Exit fullscreen' : 'Full screen'}</button>
            {details && <button onClick={() => setPanel('info')}><WorkspaceIcon icon="calendarCheck"><CallIcon icon="info" /></WorkspaceIcon>Meeting details</button>}
            <button onClick={() => setPanel('people')}><WorkspaceIcon icon="employees"><CallIcon icon="people" /></WorkspaceIcon>People ({people.length})</button>
            {interactive && <>
              <button onClick={() => setPanel('chat')}><WorkspaceIcon icon="smsChat"><CallIcon icon="chat" /></WorkspaceIcon>In-call messages{unread && ' • New'}</button>
              <button disabled={!connected} onClick={() => void send({ kind: 'hand', raised: !hands.has(me.identity) })}><CallIcon icon="hand" />{hands.has(me.identity) ? 'Lower hand' : 'Raise hand'}</button>
              {reactionPicker}
            </>}
            {tools && <button onClick={() => togglePanel('tools')}><WorkspaceIcon icon="jobBag"><CallIcon icon="notes" /></WorkspaceIcon>Interview tools{questionPending && ' • New'}</button>}
            {onEnd && <button className="iv-danger" onClick={onEnd}><CallIcon icon="hangup" />End for everyone</button>}
          </div>}
        </div>}
      </aside>}
    </div>
    <div className="iv-bar">
      <div className="iv-id">{clock}<span>{label || 'FrevOne'}</span></div>
      <div className="iv-buttons">
        {emoji && reactionPicker}
        <div className="iv-pair"><CallButton icon="up" label="Audio settings" onClick={() => togglePanel('devices')} />
          <CallButton icon={micOn ? 'mic' : 'micOff'} tone={micOn ? '' : 'off'} label={micOn ? 'Mute microphone' : 'Turn on microphone'} disabled={!connected || busy} onClick={() => toggleDevice('microphone')} /></div>
        <SpeakerButton disabled={!connected}/>
        <div className="iv-pair"><CallButton icon="up" label="Video settings" onClick={() => togglePanel('devices')} />
          <CallButton icon={me.isCameraEnabled ? 'camera' : 'cameraOff'} tone={me.isCameraEnabled ? '' : 'off'} label={me.isCameraEnabled ? 'Turn camera off' : 'Turn on camera'} disabled={!connected || busy} onClick={() => toggleDevice('camera')} /></div>
        {interactive && <>
          <CallButton icon="present" tone={me.isScreenShareEnabled ? 'active' : ''} label={!supported ? 'Screen sharing is unavailable in this browser' : me.isScreenShareEnabled ? 'Stop presenting' : 'Present now'} disabled={!connected || sharing} onClick={() => void present()} />
          <div className="iv-extra"><CallButton icon="smile" tone={emoji ? 'active' : ''} label="Send a reaction" disabled={!connected} onClick={() => setEmoji(!emoji)} />{handButton}</div>
        </>}
        <CallButton icon="more" label="More options" tone={panel === 'more' ? 'active' : ''} onClick={() => togglePanel('more')}>{(unread || questionPending || hands.size > 0) && <i className="iv-dot" />}</CallButton>
        {leave}
      </div>
      <div className="iv-right">{details && rail('info', 'info')}{rail('people', 'people', <span className={'iv-count' + (hands.size ? ' raised' : '')}>{people.length}</span>)}
        {interactive && rail('chat', 'chat', unread && <i className="iv-dot" />)}{tools && rail('tools', 'notes', questionPending && <i className="iv-dot" />)}</div>
    </div>
  </section>
}

function CallClock() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 10000)
    return () => window.clearInterval(id)
  }, [])
  return <time>{now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
}
