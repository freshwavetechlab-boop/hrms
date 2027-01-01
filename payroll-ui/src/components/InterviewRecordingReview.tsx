import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import { FullscreenExitOutlined, MinusOutlined, PauseOutlined, PlayCircleFilled, PlusOutlined } from '@ant-design/icons'
import { CallIcon } from './InterviewControls'
import type { InterviewRecording, InterviewSessionClient } from '../services/internalInterviewService'
import InterviewReplayActivity from './InterviewReplayActivity'
import type { InternalInterviewEvent, InternalInterviewView } from '../types/internalInterviews'
import './InterviewRecordingReview.css'

const utc = (value: string) => new Date(/Z$|[+-]\d\d:\d\d$/.test(value) ? value : value + 'Z')
const timestamp = (seconds: number) => Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0')
const whole = { scale: 1, x: .5, y: .5 }
const focus = (scale: number, x: number, y: number) => {
  const half = .5 / scale
  const clamp = (v: number) => Math.min(1 - half, Math.max(half, v))
  return { scale, x: clamp(x), y: clamp(y) }
}
// FrevMeet composites all active sources into one MP4. When both are present,
// the screen grid occupies the left 75% and cameras the right 25%.
const screen = focus(4 / 3, .375, .5)
const camera = focus(4, .875, .5)

function ReplayPlayer({ source, record, events, onError, view }: {
  source: string; record: InterviewRecording; view?: InternalInterviewView; events: InternalInterviewEvent[]; onError: (message: string) => void
}) {
  const wrapper = useRef<HTMLDivElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const [crop, setCrop] = useState(whole)
  const [ratio, setRatio] = useState(16 / 9)
  const [full, setFull] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [seconds, setSeconds] = useState(0)
  const [duration, setDuration] = useState(0)
  const [volume, setVolume] = useState(1)
  const [muted, setMuted] = useState(false)
  const drag = useRef<{ id: number; x: number; y: number; start: typeof whole; moved: boolean } | null>(null)
  useEffect(() => {
    const changed = () => setFull(document.fullscreenElement === wrapper.current)
    document.addEventListener('fullscreenchange', changed)
    return () => document.removeEventListener('fullscreenchange', changed)
  }, [])
  const fullscreen = async () => {
    try {
      if (full) await document.exitFullscreen()
      else await wrapper.current?.requestFullscreen()
    } catch { onError('Full screen is unavailable. Use the zoom controls to enlarge the recording.') }
  }
  const zoom = (delta: number) => setCrop(({ scale, x, y }) => focus(Math.min(8, Math.max(1, scale + delta)), x, y))
  const move = (event: PointerEvent<HTMLDivElement>, released: boolean) => {
    const point = drag.current
    if (!point || event.pointerId !== point.id) return
    if (released) drag.current = null
    const rect = event.currentTarget.getBoundingClientRect()
    const { x, y, scale } = point.start
    const dx = event.clientX - point.x, dy = event.clientY - point.y
    if (Math.hypot(dx, dy) > 4) point.moved = true
    if (point.moved) setCrop(focus(scale, x - dx / rect.width / scale, y - dy / rect.height / scale))
    else if (released) setCrop(focus(Math.max(2, scale),
      x + ((event.clientX - rect.left) / rect.width - .5) / scale,
      y + ((event.clientY - rect.top) / rect.height - .5) / scale))
  }
  const toggle = () => {
    const media = video.current
    if (!media) return
    if (media.paused) void media.play().catch(error => {
      if (media === video.current && error.name !== 'AbortError') onError('Unable to start playback. Reload the protected replay.')
    })
    else media.pause()
  }
  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    const { x, y, scale } = crop
    const step = .15 / scale
    switch (event.key) {
      case 'ArrowUp': setCrop(focus(scale, x, y - step)); break
      case 'ArrowDown': setCrop(focus(scale, x, y + step)); break
      case 'ArrowLeft': setCrop(focus(scale, x - step, y)); break
      case 'ArrowRight': setCrop(focus(scale, x + step, y)); break
      case '=': case '+': zoom(.5); break
      case '-': zoom(-.5); break
      case 'Home': setCrop(whole); break
      case ' ': toggle(); break
      default: return
    }
    event.preventDefault()
  }
  const timeline = useMemo(() => {
    const start = utc(record.startedAtUtc).getTime()
    return events.filter(e => e.interviewId === record.interviewId && ['question', 'answer', 'transcript', 'room-transcript'].includes(e.kind))
      .map(event => ({ event, at: Math.max(0, (event.kind === 'room-transcript' ? event.offsetMs || 0
        : utc(event.createdAtUtc).getTime() - start) / 1000) })).sort((a, b) => a.at - b.at)
  }, [record, events])
  const active = timeline.findLast(item => item.at <= seconds)
  const seek = (time: number) => { if (video.current && duration) video.current.currentTime = Math.min(duration, time) }
  const silent = muted || !volume
  return <>
    <div ref={wrapper} className="irv-player ire-video-activity-host" style={{ '--irv-ratio': ratio } as CSSProperties}>
      <div className="irv-window">
        <div className="irv-stage" tabIndex={0} role="group" aria-label="Recording. Zoom with plus and minus, move with arrow keys, reset with Home."
          onKeyDown={key} onPointerDown={event => {
            if (!event.isPrimary || event.button !== 0) return
            event.currentTarget.setPointerCapture(event.pointerId)
            drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, start: crop, moved: false }
          }} onPointerMove={event => move(event, false)} onPointerUp={event => move(event, true)}
          onLostPointerCapture={() => { drag.current = null }}>
          <video ref={video} src={source} crossOrigin="use-credentials" playsInline preload="metadata"
            style={{ transform: `translate(${50 - 100 * crop.x * crop.scale}%,${50 - 100 * crop.y * crop.scale}%) scale(${crop.scale})` }}
            onLoadedMetadata={({ currentTarget: v }) => { if (v.videoHeight && v.videoWidth) setRatio(v.videoWidth / v.videoHeight) }}
            onDurationChange={({ currentTarget: v }) => setDuration(Number.isFinite(v.duration) ? v.duration : 0)}
            onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
            onVolumeChange={({ currentTarget: v }) => { setVolume(v.volume); setMuted(v.muted) }}
            onTimeUpdate={({ currentTarget: v }) => setSeconds(v.currentTime)}
            onError={() => onError('Protected replay stopped. Check your login and access, then reload the recording.')}/>
        </div>
      </div>
      <div className="irv-controls">
        <button type="button" aria-label={playing ? 'Pause recording' : 'Play recording'} onClick={toggle}>
          {playing ? <PauseOutlined/> : <PlayCircleFilled/>}</button>
        <span>{timestamp(seconds)} / {timestamp(duration)}</span>
        <input type="range" className="irv-seek" aria-label="Seek recording" aria-valuetext={timestamp(seconds)}
          min={0} max={duration} step={.1} disabled={!duration} value={seconds} onChange={e => seek(e.target.valueAsNumber)}/>
        <button type="button" aria-label={silent ? 'Unmute recording' : 'Mute recording'} onClick={() => {
          if (!video.current) return
          if (!volume) video.current.volume = 1
          video.current.muted = !silent
        }}><CallIcon icon={silent ? 'speakerOff' : 'speaker'}/></button>
        <input type="range" className="irv-volume" aria-label="Playback volume" min={0} max={1} step={.05}
          value={muted ? 0 : volume} onChange={e => {
            if (video.current) { video.current.volume = e.target.valueAsNumber; video.current.muted = false }
          }}/>
        {document.fullscreenEnabled && <button type="button" aria-label={full ? 'Exit full screen' : 'Full screen'} onClick={() => void fullscreen()}>
          {full ? <FullscreenExitOutlined/> : <CallIcon icon="full"/>}</button>}
      </div>
      <div className="irv-tools">
        <button type="button" aria-pressed={crop.scale === 1} onClick={() => setCrop(whole)}>Full view</button>
        <button type="button" aria-pressed={crop === screen} onClick={() => setCrop(screen)}><CallIcon icon="present"/>Shared screen</button>
        <button type="button" aria-pressed={crop === camera} onClick={() => setCrop(camera)}><CallIcon icon="camera"/>Camera</button>
        <div className="irv-zoom">
          <button type="button" disabled={crop.scale <= 1} aria-label="Zoom out" onClick={() => zoom(-.5)}><MinusOutlined/></button>
          <output aria-label="Zoom level">{Math.round(crop.scale * 100)}%</output>
          <button type="button" disabled={crop.scale >= 8} aria-label="Zoom in" onClick={() => zoom(.5)}><PlusOutlined/></button>
        </div>
      </div>
      {duration > 0 && <div className="irv-activity">
        <InterviewReplayActivity events={events} start={record.startedAtUtc} currentSeconds={seconds} duration={duration}
          onSeek={seek} view={view}/>
      </div>}
    </div>
    <small>When both are visible, Shared screen zooms left and Camera zooms right. Tap a tile to focus, then drag to move.</small>
    {!!timeline.length && <>
      <small>Jump to a question or answer. Times are approximate for submitted answers.</small>
      <div className="irv-timeline" role="region" aria-label="Recording timeline" tabIndex={0}>
        {timeline.map(item => <button type="button" key={item.event.id} disabled={!duration} aria-current={item === active}
          onClick={() => seek(item.at)}><b>{timestamp(item.at)}</b><span>{item.event.text}</span></button>)}
      </div>
    </>}
  </>
}

export default function InterviewRecordingReview({ client, events, onError, view }: {
  client: InterviewSessionClient; view?: InternalInterviewView; events: InternalInterviewEvent[]; onError: (message: string) => void
}) {
  const [recordings, setRecordings] = useState<InterviewRecording[]>([])
  const [selected, setSelected] = useState<InterviewRecording>()
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let active = true
    const load = () => void client.recordings().then(value => {
      if (active) setRecordings(value.filter(record => record.interviewId === client.id
        && record.answerEventId == null && record.contentType.startsWith('video/')))
    }).catch(error => { if (active) onError(error instanceof Error ? error.message : 'Recording metadata unavailable.') })
    load(); const timer = window.setInterval(load, 15000)
    return () => { active = false; window.clearInterval(timer) }
  }, [client, onError])
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const open = async (record: InterviewRecording) => {
    setBusy(true)
    try { const source = await client.recordingSource(record.id); if (mounted.current) { setUrl(source); setSelected(record) } }
    catch (error) { if (mounted.current) onError(error instanceof Error ? error.message : 'Recording could not be opened.') }
    finally { if (mounted.current) setBusy(false) }
  }
  return <div className="ire-replay">
    {!recordings.length && <p>No room video is available for this interview.</p>}
    {recordings.map(record => <div className="irv-item" key={record.id}>
      <strong data-status={record.status}>{record.status}</strong>
      <span>{utc(record.startedAtUtc).toLocaleString()}</span>
      <button type="button" disabled={busy || record.status !== 'Ready'} onClick={() => void open(record)}>
        {busy ? 'Opening…' : 'Load protected replay'}</button>
    </div>)}
    {url && selected && <ReplayPlayer key={url} source={url} record={selected} events={events} view={view} onError={onError}/>}
  </div>
}
