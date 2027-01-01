import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { InterviewRoomProps } from './InterviewMediaRoom'
import type { FrevMeetGrant } from '../types/internalInterviews'
import { FrevMeetMedia, readPeers, type Peer } from '../services/frevMeetMedia'
import { initials, reactions } from '../services/interviewCall'
import { EntireScreenRequired, type CaptureState, type VideoSource } from '../shared/RelayVideo'
import { CallButton, CallIcon, ParticipantName, RoomSpeaker, SpeakerButton, VoiceRipples } from './InterviewControls'
import FrevMeetInterviewer from './FrevMeetInterviewer'
import FrevMeetGuide from './FrevMeetGuide'
import MeetingAccessHelp from './MeetingAccessHelp'
import type { MeetingAccessIssue } from '../services/interviewDeviceCheck'
import './InterviewCallStage.css'
import './FrevMeet.css'

type Props = InterviewRoomProps & { grant: FrevMeetGrant }
type Panel = 'People' | 'Chat' | 'Interview tools' | 'Meeting details'
const idle = { camera: 'off', screen: 'off' } as const
const key = (slot: number, source: VideoSource) => slot + '-' + source

export default function FrevMeetRoom(props: Props) {
  const latest = useRef(props)
  useLayoutEffect(() => { latest.current = props })
  const stage = useRef<HTMLElement>(null)
  const canvases = useRef(new Map<string, HTMLCanvasElement>())
  const media = useRef<FrevMeetMedia | undefined>(undefined)
  const { muted: speakerMuted } = useContext(RoomSpeaker)
  const speakerPreference = useRef(speakerMuted)
  useLayoutEffect(() => {
    speakerPreference.current = speakerMuted
    media.current?.setSpeakerMuted(speakerMuted)
  }, [speakerMuted])
  const [audioSession, setAudioSession] = useState<FrevMeetMedia>()
  const send = useRef<(value: object) => boolean>(() => false)
  const [peers, setPeers] = useState<Peer[]>([])
  const [speaking, setSpeaking] = useState<Record<number, boolean>>({})
  const [self, setSelf] = useState(0)
  const [capture, setCapture] = useState<Record<VideoSource, CaptureState>>(idle)
  const tracks = useRef<Record<VideoSource, CaptureState>>(idle)
  const cameraFrameAt = useRef(-Infinity)
  const ownCamera = useCallback(() => {
    if (self > 0 && tracks.current.camera === 'active' && tracks.current.screen === 'active'
        && performance.now() - cameraFrameAt.current < 1200) return canvases.current.get(key(self, 'camera'))
  }, [self])
  const [visible, setVisible] = useState<Record<string, boolean>>({})
  const [pin, setPin] = useState('')
  const [pilotStage, setPilotStage] = useState<HTMLDivElement | null>(null)
  const [busy, setBusy] = useState(false)
  const [joinWithMic, setJoinWithMic] = useState(!props.devices.microphoneMutedByUser)
  const [blocked, setBlocked] = useState(false)
  const [notice, setNotice] = useState('')
  const [issue, setIssue] = useState<MeetingAccessIssue>()
  const [status, setStatus] = useState('Connecting…')
  const [pane, setPane] = useState<Panel>()
  const [draft, setDraft] = useState('')
  const [chat, setChat] = useState<{ name: string; text: string }[]>([])
  const [unread, setUnread] = useState(false)
  const [emoji, setEmoji] = useState(false)
  const [reaction, setReaction] = useState('')
  const [clock, setClock] = useState(new Date())
  const chatEnd = useRef<HTMLDivElement>(null)
  const me = peers.find(p => p.slot === self)
  const connected = !!me && status === 'Connected'
  const toggle = (next: Panel) => {
    if (next === 'Interview tools') props.onTools?.()
    if (next === 'Chat') setUnread(false)
    setPane(old => old === next ? undefined : next)
    setEmoji(false)
  }
  useEffect(() => {
    if (pane === 'Chat') chatEnd.current?.scrollIntoView({ block: 'nearest' })
  }, [chat, pane])
  useEffect(() => {
    if (!reaction) return
    const id = window.setTimeout(() => setReaction(''), 2800)
    return () => window.clearTimeout(id)
  }, [reaction])
  useEffect(() => {
    const clockTimer = window.setInterval(() => setClock(new Date()), 10000)
    let socket: WebSocket | undefined
    let stopped = false, attempts = 0, joined = false
    let restoreMic = false
    let timer = 0, watchdog = 0, stable = 0
    const update = (slot: number, patch: Partial<Peer>) =>
      setPeers(old => old.map(p => p.slot === slot ? { ...p, ...patch } : p))
    const release = () => {
      tracks.current = idle
      window.clearTimeout(watchdog)
      window.clearTimeout(stable)
      const ws = socket
      socket = undefined
      ws?.close()
      send.current = () => false
      media.current?.close()
      media.current = undefined
    }
    const fail = (reason: string) => {
      if (stopped) return
      stopped = true
      release()
      latest.current.onError(reason)
      latest.current.onDisconnected?.()
    }
    const retry = () => {
      if (stopped) return
      // Only resume an already live candidate mic on the same authenticated seat.
      // Failed renewals without a media instance must not lose that choice.
      if (media.current) restoreMic = !!latest.current.guide?.candidate &&
        latest.current.guide.view.configuration.mode !== 'Human' && media.current.microphoneActive
      release()
      setAudioSession(undefined)
      setIssue(undefined)
      setSpeaking({})
      setSelf(0); setPeers([]); setVisible({}); setCapture(idle); setPin(''); setBusy(false)
      if (attempts === 0 && joined) latest.current.onEvent('connection-lost')
      if (!latest.current.renew || ++attempts > 4) return fail('Unable to reconnect to FrevMeet. Please rejoin.')
      setStatus('Reconnecting · ' + attempts + ' of 4')
      timer = window.setTimeout(async () => {
        try {
          const fresh = await latest.current.renew?.()
          if (stopped) return
          if (!fresh) return retry()
          if (fresh.transport !== 'frevmeet' || fresh.url !== props.grant.url || fresh.identity !== props.grant.identity)
            return fail('Meeting connection changed. Rejoin from your invitation.')
          connect(fresh)
        } catch { retry() }
      }, 750 * 2 ** (attempts - 1))
    }
    function connect(grant: FrevMeetGrant) {
      if (stopped) return
      const ws = socket = new WebSocket(grant.url)
      ws.binaryType = 'arraybuffer'
      let current: Peer[] = []
      let own = 0
      watchdog = window.setTimeout(() => { if (socket === ws) retry() }, 11000)
      ws.onopen = () => {
        if (socket === ws) ws.send(JSON.stringify({ type: 'auth', ticket: grant.ticket }))
      }
      const transmit = (packet: string | ArrayBuffer) => {
        if (socket !== ws || ws.readyState !== WebSocket.OPEN) return false
        if (typeof packet !== 'string' && ws.bufferedAmount > 128000) return false
        ws.send(packet)
        return true
      }
      ws.onclose = ({ code }) => {
        if (socket !== ws || stopped) return
        if (code === 4004) return fail('The meeting has ended.')
        if (code === 4003 || code === 4009) return fail(code === 4003 ? 'Meeting access ended.' : 'Your seat was opened in another tab.')
        if (code === 4008) return fail('The room is full. Ask the host for help.')
        retry()
      }
      ws.onmessage = ({ data }) => {
        if (socket !== ws || stopped) return
        if (data instanceof ArrayBuffer) return media.current?.receive(data)
        if (typeof data !== 'string' || data.length > 16384) return
        let event
        try { event = JSON.parse(data) } catch { return }
        if (event?.type === 'ready' && !own) {
          const roster = readPeers(event.peers)
          const local = roster?.find(p => p.slot === event.slot)
          if (!roster || !local) return fail('FrevMeet could not verify your seat.')
          window.clearTimeout(watchdog)
          stable = window.setTimeout(() => { attempts = 0 }, 12000)
          own = event.slot
          // The microphone starts closed on every new transport. Its own media
          // callback is authoritative even if a late roster has a stale mute bit.
          local.muted = true
          current = roster
          setPeers(roster); setSelf(own); setStatus('Connected')
          latest.current.onEvent('media-connected')
          send.current = value => transmit(JSON.stringify(value))
          const devices = latest.current.devices
          const initial = !joined
          if (joined) { latest.current.onEvent('reconnected'); setNotice('Reconnected. Check your camera and screen sharing.') }
          joined = true
          const call = media.current = new FrevMeetMedia(own, {
            send: transmit, blocked: setBlocked, error: setNotice,
            speaking: (slot, active) => setSpeaking(old => ({ ...old, [slot]: active })),
            canvas: (slot, source) => {
              const canvas = canvases.current.get(key(slot, source))
              if (canvas && slot === own && source === 'camera') cameraFrameAt.current = performance.now()
              return canvas
            },
            video: (slot, source, active) => setVisible(old => ({ ...old, [key(slot, source)]: active })),
            screenBlocked: selection => latest.current.onEvent(`screen-blocked-${selection}`),
            capture: (source, state) => {
              const previous = tracks.current[source]
              tracks.current = { ...tracks.current, [source]: state }
              setCapture(tracks.current)
              // Cancelling a picker or rejecting a source did not interrupt a live share.
              if (previous === 'starting' && state === 'off') return
              if (source === 'camera' && state !== 'starting') latest.current.onEvent(state === 'active' ? 'camera-on' : 'camera-off')
              if (source === 'screen' && state !== 'starting') {
                const surface = media.current?.displaySurface
                latest.current.onEvent(state === 'off' ? 'screen-off' : surface === 'browser' ? 'screen-tab'
                  : surface === 'window' ? 'screen-window' : surface === 'monitor' ? 'screen-monitor' : 'screen-on')
              }
            },
            mute: muted => {
              setJoinWithMic(!muted)
              send.current({ type: 'mute', muted })
              update(own, { muted })
              latest.current.onEvent(muted ? 'microphone-off' : 'microphone-on')
            },
          }, devices)
          call.setSpeakerMuted(speakerPreference.current)
          call.roster(roster)
          setBusy(true)
          void call.init().then(async () => {
            if (media.current !== call) return
            setAudioSession(call)
            if (initial ? devices.microphoneEnabled : restoreMic) await call.unmute().catch(error => {
              if (media.current === call) {
                setJoinWithMic(false)
                setIssue({ kind: 'microphone', error })
              }
            })
            if (initial && devices.cameraEnabled && media.current === call) await call.start('camera').catch(error => {
              if (media.current === call) setIssue({ kind: 'camera', error })
            })
          }).finally(() => { if (media.current === call) setBusy(false) })
          return
        }
        if (!own || !event) return
        if (event.type === 'roster') {
          const next = readPeers(event.peers)
          const local = next?.find(p => p.slot === own)
          if (!next || !local) return fail('Your seat is no longer active.')
          local.muted = !media.current?.microphoneActive
          const activeSlots = new Set(next.map(peer => peer.slot))
          const activeTile = (id: string) => activeSlots.has(Number(id.split('-')[0]))
          setPin(id => activeTile(id) ? id : '')
          setVisible(old => Object.fromEntries(Object.entries(old).filter(([id]) => activeTile(id))))
          current = next
          media.current?.roster(next)
          setPeers(next)
          return
        }
        const sender = current.find(p => p.slot === event.slot)
        if (!sender || sender.slot === own) return
        if (event.type === 'mute' && typeof event.muted === 'boolean') {
          if (event.muted) media.current?.stopSpeaking(sender.slot)
          update(sender.slot, { muted: event.muted })
        }
        if (event.type === 'hand' && typeof event.raised === 'boolean') update(sender.slot, { hand: event.raised })
        if (event.type === 'video-state' && event.active === false && ['screen','camera'].includes(event.source))
          media.current?.stopVideo(sender.slot, event.source)
        if (event.type === 'reaction' && reactions.some(icon => icon === event.icon)) setReaction(sender.name + '  ' + event.icon)
        if (event.type === 'chat' && typeof event.text === 'string' && event.text.length <= 1000) {
          setChat(old => [...old.slice(-149), { name: sender.name, text: event.text }])
          if (!chatEnd.current) setUnread(true)
        }
      }
    }
    // The development StrictMode cleanup must not consume a single-use ticket.
    timer = window.setTimeout(() => {
      try { connect(props.grant) } catch { fail('FrevMeet could not open a secure connection.') }
    }, 0)
    return () => { stopped = true; window.clearInterval(clockTimer); window.clearTimeout(timer); release() }
  }, [props.grant])

  const enableMicrophone = async (signal?: AbortSignal) => {
    const call = media.current
    if (!connected || !call || busy || signal?.aborted) return false
    if (call.microphoneActive) return true
    setBusy(true)
    try {
      await call.unmute()
      if (media.current !== call) return false
      if (signal?.aborted) { call.mute(); return false }
      return call.microphoneActive
    } catch (error) {
      if (media.current === call && !signal?.aborted) { setJoinWithMic(false); setIssue({ kind: 'microphone', error }) }
      return false
    }
    finally { if (media.current === call) setBusy(false) }
  }
  const mic = () => {
    if (media.current?.microphoneActive) media.current.mute()
    else void enableMicrophone()
  }
  const video = async (source: VideoSource) => {
    const call = media.current
    if (!connected || !call) return
    try {
      if (capture[source] !== 'off') call.stop(source)
      else if (source === 'screen' && typeof navigator.mediaDevices?.getDisplayMedia !== 'function') setIssue({ kind: source })
      else await call.start(source, !!props.guide?.candidate)
    } catch (error) { if (media.current === call) setIssue({ kind: source, error }) }
  }
  const prepareQuestions = async () => {
    const call = media.current
    if (!call || !connected) throw new Error('Wait for the meeting to reconnect.')
    const revision = props.guide?.view.revision
    const active = () => call === media.current && latest.current.guide?.view.revision === revision
    const enabled = (source: VideoSource) => tracks.current[source] === 'active'
    const opened: VideoSource[] = []
    let openedMic = false
    const enable = async (source: VideoSource) => {
      if (!active()) throw new Error('The interview changed. Check the request again.')
      if (enabled(source)) {
        if (source !== 'screen' || call.displaySurface === 'monitor') return
        call.stop(source)
      }
      if (source === 'screen' && !navigator.mediaDevices?.getDisplayMedia)
        throw new Error('Screen sharing is unavailable here. Open your invite in desktop Chrome or Edge.')
      try { await call.start(source, true) }
      catch (error) {
        if (error instanceof EntireScreenRequired) throw error
        throw new Error(source === 'screen' ? 'Choose Entire Screen, click the screen preview, then click Share.'
          : 'Camera could not start. Check site permissions and close other apps using your camera.', { cause: error })
      }
      if (!enabled(source)) throw new Error('Keep the camera and screen on, then try again.')
      opened.push(source)
    }
    try {
      // Screen selection must start directly inside the click gesture. Reuse live tracks.
      await enable('screen')
      await enable('camera')
      if (!active() || !enabled('camera') || !enabled('screen'))
        throw new Error('Check camera and screen sharing and try again.')
      const surface = call.displaySurface
      if (surface !== 'monitor') throw new EntireScreenRequired(surface)
      if (joinWithMic && !call.microphoneActive && props.guide?.candidate) {
        try {
          await call.unmute()
          openedMic = call.microphoneActive
        } catch {
          if (active()) {
            setJoinWithMic(false)
            setNotice('Microphone unavailable. Turn it on from the toolbar or type your answers.')
          }
        }
        if (!active() || !enabled('camera') || !enabled('screen') || call.displaySurface !== 'monitor')
          throw new Error('Check camera and screen sharing and try again.')
      }
      return surface
    } catch (error) {
      // A cancelled prompt must not leave a newly shared desktop visible to the room.
      if (openedMic) call.mute()
      for (const source of opened) call.stop(source)
      throw error
    }
  }
  const tiles = peers.flatMap(peer => (['camera', 'screen'] as const)
    .filter(source => source === 'camera' || (peer.slot !== self && visible[key(peer.slot, source)]))
    .map(source => ({ ...peer, source, id: key(peer.slot, source) })))
  const featured = tiles.find(t => t.id === pin) ?? tiles.find(t => t.source === 'screen')
  const showPilot = audioSession && props.interviewer?.candidate && capture.screen === 'active' && capture.camera === 'active'
  const time = clock.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return <section className="iv-call fm-call" ref={stage} aria-label="FrevMeet room">
    <div className="fm-top">
      <strong><i><CallIcon icon="camera"/></i>FrevMeet</strong><span>{props.label || 'Test meeting'}</span>
      {(props.recording || props.transcript) && <b className="fm-capture" role="status">
        {props.recording && '● Recording'}{props.recording && props.transcript && ' · '}{props.transcript && 'Transcription on'}
      </b>}
      {capture.screen === 'active' && <button className="fm-presenting" onClick={() => void video('screen')}>Sharing · Stop</button>}
      {props.guide && <FrevMeetGuide key={props.guide.view.interviewId} {...props.guide} connected={connected}
        microphoneOn={me?.muted === false} joinWithMic={joinWithMic} setJoinWithMic={setJoinWithMic}
        ownCamera={ownCamera} capture={capture} prepare={prepareQuestions}
        blocked={busy || !!issue} onEvent={props.onEvent}/>}
      <small role="status">{status}</small><time>{time}</time>
      {document.fullscreenEnabled && <CallButton icon="full" label="Toggle fullscreen" onClick={() => void (document.fullscreenElement ? document.exitFullscreen() : stage.current?.parentElement?.requestFullscreen())} />}
    </div>
    {blocked && !speakerMuted && <button className="fm-feedback" onClick={() => media.current?.resume()}>Enable meeting audio</button>}
    {notice && <button className="fm-feedback" onClick={() => setNotice('')}>{notice} ×</button>}
    {connected && issue && <MeetingAccessHelp entireScreen={props.guide?.candidate} issue={issue} close={() => setIssue(undefined)} retry={() => {
      const { kind } = issue
      if (kind === 'microphone' && me?.muted) void enableMicrophone()
      if ((kind === 'screen' || kind === 'camera') && capture[kind] === 'off') void video(kind)
    }}/>}
    <div className="iv-call-body">
      {!connected ? <div className="fm-wait"><i/>{status}</div> : <div className={'fm-grid' + (featured || showPilot ? ' focused' : '') + (showPilot && !featured ? ' fm-with-pilot' : '')} data-tiles={tiles.length} style={{
        gridTemplateColumns: featured || showPilot ? undefined : 'repeat(' + Math.ceil(Math.sqrt(tiles.length)) + ', minmax(0, 1fr))',
      }}>
        {showPilot && <div ref={setPilotStage} className={'iv-tile fm-pilot-stage' + (featured ? '' : ' fm-focus')} />}
        {tiles.map(t => <article key={t.id} className={'iv-tile ' + (featured?.id === t.id ? 'fm-focus ' : '') + (t.slot === self ? 'self' : 'panel')}>
          {!visible[t.id] && <span className="iv-avatar">
            {t.source === 'camera' && !t.muted && speaking[t.slot] && <VoiceRipples/>}
            {initials(t.name)}
          </span>}
          <canvas ref={el => { if (el) canvases.current.set(t.id, el); else canvases.current.delete(t.id) }}
            hidden={!visible[t.id]} className={t.source === 'screen' ? 'screen' : ''}/>
          <div className="iv-name">{t.hand && <CallIcon icon="hand"/>}
            <ParticipantName name={t.name} localLabel={t.slot === self ? 'You' : undefined} suffix={t.source === 'screen' ? ' · Presenting' : undefined}/>
          </div>
          <div className="iv-indicators">{t.muted && <span><CallIcon icon="micOff"/></span>}
            <CallButton icon="pin" label={'Pin ' + t.name + ' ' + t.source} pressed={pin === t.id} onClick={() => setPin(pin === t.id ? '' : t.id)}/></div>
        </article>)}
        {reaction && <div className="fm-reaction" role="status">{reaction}</div>}
      </div>}
      {connected && audioSession && props.interviewer &&
        (!props.interviewer.candidate || (capture.screen === 'active' && capture.camera === 'active')) && <FrevMeetInterviewer {...props.interviewer}
        media={audioSession} pilotStage={pilotStage} blocked={blocked} muted={me?.muted !== false}
        speaking={!!speaking[self]} enableMicrophone={enableMicrophone}/>}
      {pane && <aside className="iv-rail fm-rail" aria-label={pane}>
        <div className="iv-rail-title"><strong>{pane}</strong><CallButton icon="close" label="Close panel" onClick={() => setPane(undefined)}/></div>
        <div className="fm-scroll">
          {pane === 'People' && peers.map(p => <div className="fm-person" key={p.slot}>
            <b>{initials(p.name)}</b><ParticipantName name={p.name} suffix={p.slot === self ? ' (You)' : undefined}/>
            {p.hand && <CallIcon icon="hand"/>}<CallIcon icon={p.muted ? 'micOff' : 'mic'}/>
          </div>)}
          {pane === 'Chat' && <>{!chat.length && <p>Messages are visible to everyone currently in this room.</p>}{chat.map((m,i) => <p key={i}><b><ParticipantName name={m.name}/></b><br/>{m.text}</p>)}<div ref={chatEnd}/></>}
          {pane === 'Meeting details' && props.details}
          {pane === 'Interview tools' && props.tools}
        </div>
        {pane === 'Chat' && <form className="fm-chat" onSubmit={e => {
          e.preventDefault()
          const text = draft.trim()
          if (!text || !send.current({ type:'chat', text })) return
          setChat(old => [...old.slice(-149), { name: 'You', text }]); setDraft('')
        }}><input aria-label="Chat message" maxLength={1000} placeholder="Message everyone" value={draft} onChange={e => setDraft(e.target.value)}/><button disabled={!connected || !draft.trim()}>Send</button></form>}
      </aside>}
    </div>
    <div className="fm-controls">
      <CallButton icon={me?.muted ? 'micOff' : 'mic'} tone={me?.muted ? 'off' : ''} label={me?.muted ? 'Turn on microphone' : 'Mute microphone'} disabled={!connected || busy} onClick={mic}/>
      <SpeakerButton disabled={!connected}/>
      <CallButton icon={capture.camera === 'off' ? 'cameraOff' : 'camera'} tone={capture.camera === 'off' ? 'off' : ''} label={capture.camera === 'off' ? 'Turn on camera' : 'Turn camera off'} disabled={!connected || busy} onClick={() => void video('camera')}/>
      <CallButton icon="present" label={capture.screen === 'off' ? 'Present now' : 'Stop presenting'} tone={capture.screen !== 'off' ? 'active' : ''} disabled={!connected} onClick={() => void video('screen')}/>
      <CallButton icon="hand" label={me?.hand ? 'Lower hand' : 'Raise hand'} tone={me?.hand ? 'active' : ''} disabled={!connected} onClick={() => {
        if (me && send.current({type:'hand',raised:!me.hand})) setPeers(old => old.map(p => p.slot === self ? { ...p, hand: !me.hand } : p))
      }}/>
      <CallButton icon="smile" label="Send a reaction" disabled={!connected} onClick={() => setEmoji(!emoji)}/>
      {emoji && <div className="fm-emojis">{reactions.map(icon => <button key={icon} onClick={() => {
        if (send.current({ type:'reaction',icon })) setReaction('You  ' + icon)
        setEmoji(false)
      }}>{icon}</button>)}</div>}
      <CallButton icon="hangup" label="Leave call" tone="end" onClick={props.onLeave}/>
      <CallButton icon="people" label="People" onClick={() => toggle('People')}><sup>{peers.length}</sup></CallButton>
      <CallButton icon="chat" label="Chat" onClick={() => toggle('Chat')}>{unread && <i className="iv-dot"/>}</CallButton>
      {props.details && <CallButton icon="info" label="Meeting details" onClick={() => toggle('Meeting details')}/>}
      {props.tools && <CallButton icon="notes" label="Interview tools" onClick={() => toggle('Interview tools')}>{props.questionPending && <i className="iv-dot"/>}</CallButton>}
      {props.onEnd && <button className="fm-end" onClick={() => props.onEnd?.()}>End for everyone</button>}
    </div>
  </section>
}
