import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { InterviewSessionClient } from '../services/internalInterviewService'
import type { InternalInterviewEvent, InternalInterviewView } from '../types/internalInterviews'
import type { CaptureState, VideoSource } from '../shared/RelayVideo'
import { guidedActivity, timeLeft, watchInterviewSwitches } from '../services/frevMeetGuide'
import { startFrameCheck, type FrameState } from '../services/interviewFrameCheck'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import MeetingPrompt from './MeetingPrompt'
import TapIcon from './TapIcon'
import './FrevMeetGuide.css'

export type GuidedInterview = {
  view: InternalInterviewView
  client: InterviewSessionClient
  candidate: boolean
  host: boolean
  events: InternalInterviewEvent[]
  busy: boolean
  sectionSkill?: string
  update: (view: InternalInterviewView) => void
}
type Props = GuidedInterview & {
  capture: Record<VideoSource, CaptureState>
  connected: boolean
  blocked: boolean
  prepare: () => Promise<string>
  microphoneOn: boolean
  joinWithMic: boolean
  setJoinWithMic: (enabled: boolean) => void
  onEvent: (kind: string) => void
  ownCamera: () => HTMLCanvasElement | undefined
}

function FrameConsent({ enabled, change }: { enabled: boolean; change: (value: boolean) => void }) {
  return <label className="fg-frame-consent">
    <input type="checkbox" checked={enabled} onChange={e => change(e.target.checked)} />
    <span><strong>Check my camera framing during AI questions (optional)</strong>
      While sharing, this runs on your device even in another tab. The panel sees how long no face, multiple faces or an off-centre face are detected. These can lower session trust. Lighting affects detection.
      No images are sent by this check. Stop anytime without penalty. Interview marks are unaffected.
    </span>
  </label>
}

const frameStatus: Record<FrameState, string> = {
  loading: 'Starting', checking: 'On', paused: 'Paused', unavailable: 'Unavailable',
  empty: 'No face detected', multiple: 'Several faces detected', offset: 'Off centre',
}

function ActiveFraming({ ownCamera, onEvent, stop }: Pick<Props, 'ownCamera' | 'onEvent'> & { stop: () => void }) {
  const [status, setStatus] = useState<FrameState>('loading')
  const report = useRef(onEvent)
  useLayoutEffect(() => { report.current = onEvent }, [onEvent])
  useEffect(() => startFrameCheck(ownCamera, event => report.current(event), setStatus, () =>
    new Worker(new URL('../services/interviewFrame.worker.ts', import.meta.url), { type: 'module' })),
  [ownCamera])
  return <button type="button" className="fg-frame" onClick={stop}>
    <span role="status">Framing · {frameStatus[status]}</span> · {status === 'unavailable' ? 'Dismiss' : 'Stop'}
  </button>
}

export default function FrevMeetGuide(props: Props) {
  const { view, client, candidate, host, capture, connected, blocked, update, onEvent } = props
  const [now, setNow] = useState(Date.now)
  const [dismissedEnd, setDismissedEnd] = useState('')
  const [extend, setExtend] = useState(false)
  const [custom, setCustom] = useState(false)
  const [minutes, setMinutes] = useState('')
  const [seen, setSeen] = useState(0)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [deferred, setDeferred] = useState(false)
  const framingKey = 'frevmeet.framing.' + view.interviewId
  const [framing, chooseFraming] = useState(() => {
    try { return sessionStorage.getItem(framingKey) !== 'off' } catch { return true }
  })
  function setFraming(enabled: boolean) {
    chooseFraming(enabled)
    try { sessionStorage.setItem(framingKey, enabled ? 'on' : 'off') } catch { /* In-memory choice still applies. */ }
  }
  const [preferences, setPreferences] = useState(false)
  const lock = useRef(false)
  const activity = useMemo(() => guidedActivity(props.events), [props.events])
  const { warnings, warningText, screen, camera, focus, lastChange } = activity
  const end = view.joinUntilUtc
  const remaining = end ? timeLeft(end, now) : undefined
  const requested = view.control === 'Requested'
  const active = view.control === 'AI'
  const ready = capture.camera === 'active' && capture.screen === 'active'
  if (deferred && (ready || !active)) setDeferred(false)
  const choosing = capture.camera === 'starting' || capture.screen === 'starting'
  const disabled = pending || props.busy || !connected
  const reporting = candidate && active && connected && !choosing && !blocked && !pending
  const showTime = host && !!end && !!remaining && remaining.seconds > 0 &&
    (extend || (remaining.seconds <= 120 && dismissedEnd !== end))
  const warning = candidate && warnings > seen && !blocked && !requested
  const prompt = candidate && connected && !blocked && !warning && (requested || (active && !deferred && !ready))
  const canCheck = candidate && view.isCandidate && view.status === 'Live' && !!view.consentAtUtc
    && view.transcriptionConsent && view.configuration.mode !== 'Human' && (requested || active)
  const phase = props.events.findLast(e => ['question', 'questions-finished', 'session-ai', 'session-human'].includes(e.kind))
  const checkNow = canCheck && active && connected && ready && phase?.kind === 'question'
    && (!remaining || remaining.seconds > 0)
  if ((!canCheck || prompt || warning) && preferences) setPreferences(false)
  const resize = !!lastChange && now - Date.parse(lastChange.replace(/Z?$/, 'Z')) < 15000
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  useEffect(() => {
    if (!reporting) return
    const stopWatching = watchInterviewSwitches(onEvent)
    let width = window.innerWidth, resizeTimer = 0
    // Docked sidebars can change the viewport. This is only a review hint and never
    // identifies an app, stores dimensions or advances the warning counter.
    const resized = () => {
      window.clearTimeout(resizeTimer)
      resizeTimer = window.setTimeout(() => {
        if (Math.abs(window.innerWidth - width) < 120) return
        width = window.innerWidth
        onEvent('window-resized')
      }, 450)
    }
    window.addEventListener('resize', resized)
    return () => {
      stopWatching()
      window.removeEventListener('resize', resized)
      window.clearTimeout(resizeTimer)
    }
  }, [reporting, onEvent])
  async function perform(work: () => Promise<InternalInterviewView | undefined>) {
    if (lock.current || disabled) return
    lock.current = true
    setError(''); setPending(true)
    try {
      const result = await work()
      if (result) update(result)
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Please try again.')
    } finally { lock.current = false; setPending(false) }
  }
  const decline = () => {
    if (requested) void perform(() => client.questionAccess(view.revision, false, false, false))
    else { setDeferred(true); setError('') }
  }
  const open = () => void perform(async () => {
    const displaySurface = await props.prepare()
    return requested ? client.questionAccess(view.revision, true, true, true, displaySurface) : undefined
  })
  const maxMinutes = view.maxExtensionMinutes ?? 120
  const valid = /^\d+$/.test(minutes) && Number(minutes) > 0 && Number(minutes) <= maxMinutes
  const closeTime = () => {
    setExtend(false); setDismissedEnd(end || ''); setError(''); setCustom(false); setMinutes('')
  }
  const addTime = (amount: number) => void perform(async () => {
    const next = await client.extend(view.revision, amount)
    closeTime()
    return next
  })
  const alert = error && <div role="alert" className="fm-alert">{error}</div>
  return <div className="fg-controls">
    {host && !active && view.configuration.mode !== 'Human' && !!view.questions?.length &&
      <button type="button" className="fg-launch" disabled={disabled}
        onClick={() => void perform(() => client.command(requested ? 'human' : 'ai', view.revision, requested ? undefined : props.sectionSkill))}>
        <WorkspaceIcon icon="pilot"/>{requested ? 'Waiting · Cancel' : 'Start AI questions'}
      </button>}
    {host && activity.declined && !active && !requested && <b className="fg-flag">Candidate chose to wait</b>}
    {host && (active || requested) && <div className="fg-observe" aria-live="polite" title="Browser reports for review. Window changes do not identify other apps.">
      <b className={camera !== 'Camera on' ? 'fg-flag' : ''}>{camera || 'Camera unconfirmed'}</b>
      <b className={screen !== 'Full screen' ? 'fg-flag' : ''}>{screen || 'Share unconfirmed'}</b>
      {active && (focus || resize) && <b className="fg-flag">{focus || 'Window resized'}</b>}
    </div>}
    {candidate && active && !ready && !prompt && <button className="fg-launch" onClick={() => setDeferred(false)}>Resume questions · Restore camera & screen</button>}
    {canCheck && active && !prompt && phase?.kind !== 'questions-finished' && (
      framing && checkNow ? <ActiveFraming ownCamera={props.ownCamera} onEvent={onEvent} stop={() => setFraming(false)} />
      : <button type="button" onClick={() => framing ? setFraming(false) : setPreferences(true)}>
        {framing ? 'Framing paused · Stop' : 'Framing check · Off'}
      </button>)}
    {preferences && canCheck && !prompt && !warning && <MeetingPrompt icon="shield" title="Camera framing" close={() => setPreferences(false)}>
      <FrameConsent enabled={framing} change={setFraming} />
      <footer><button type="button" className="fm-primary" onClick={() => setPreferences(false)}>Done</button></footer>
    </MeetingPrompt>}
    {active && (host || candidate) && <b role="status" className={warnings ? 'fg-flag' : ''}>Tab / window warnings {warnings}/3</b>}
    {remaining && (host
      ? <button className={'fg-clock' + (remaining.seconds <= 120 ? ' due' : '')} onClick={() => setExtend(true)}
          title="Extend interview time" disabled={disabled || remaining.seconds <= 0}>{remaining.text} left · Extend</button>
      : <b className="fg-clock">{remaining.text} left</b>)}
    {showTime && !blocked && <MeetingPrompt className="fg-extension" icon="history" title={remaining.seconds <= 120 ? 'Meeting is about to end' : 'Extend interview time'} close={closeTime} busy={pending}>
      <div className="fg-count">{remaining.text}<small>remaining</small></div>
      {maxMinutes > 0 ? <>
        <p>Keep everyone in this room. Choose how much time to add.</p>
        <div className="fg-options">
          {[5,10,15].map(n => <button key={n} className="fm-primary" disabled={disabled || maxMinutes < n} onClick={() => addTime(n)}>+{n} min</button>)}
          <button className="fm-action" disabled={disabled} aria-expanded={custom} onClick={() => { setCustom(!custom); setError('') }}>Custom</button>
        </div>
        {custom && <form className="fg-custom" onSubmit={e => { e.preventDefault(); if (valid) addTime(Number(minutes)) }}>
          <label>Extra minutes (1–{maxMinutes})
            <input autoFocus type="number" min={1} max={maxMinutes} step={1} inputMode="numeric" required placeholder={String(Math.min(30,maxMinutes))}
              value={minutes} onChange={e => setMinutes(e.target.value)} />
          </label>
          <button type="submit" className="fm-primary" disabled={disabled || !valid}>{pending ? 'Extending…' : 'Extend time'}</button>
        </form>}
      </> : <p>The interview has reached the four-hour or candidate link limit.</p>}
      {alert}
      <footer>
        <button className="fm-action" disabled={pending} onClick={closeTime}>Keep end time</button>
      </footer>
    </MeetingPrompt>}
    {prompt && <MeetingPrompt className="fg-invite" icon="pilot" title={requested ? 'Join the AI interview' : 'Restore camera and screen'} busy={pending} close={decline}>
      <div className="fg-role">{view.positionTitle} · {view.roundCode}</div>
      <p>{!requested && 'The timer is still running. '}Close private content first. Everyone in the room will see your screen.</p>
      {capture.screen !== 'active' && <p className="fg-picker-help">Under <b>Entire Screen</b>, click the <b>screen preview</b> even if there’s only one. Then click <b>Share</b>. The panel can see which type you select.</p>}
      <div className="fg-checks">
        <strong data-on={capture.screen === 'active'}>{capture.screen === 'active' ? '✓ Sharing entire screen' : 'Share entire screen'}</strong>
        <strong data-on={capture.camera === 'active'}>{capture.camera === 'active' ? '✓ Camera on' : 'Enable camera'}</strong>
      </div>
      {!props.microphoneOn && <label className="fg-frame-consent fg-mic-consent">
        <input type="checkbox" disabled={disabled || choosing} checked={props.joinWithMic} onChange={e => props.setJoinWithMic(e.target.checked)} />
        <span><strong>Turn on my microphone</strong>Everyone in the room will hear you. Uncheck to answer by typing.</span>
      </label>}
      <p className="fg-policy">Switching tabs, leaving this window or minimizing it triggers a warning. <b>The fourth switch ends the meeting for everyone.</b> The panel sees window changes and session trust based on camera, screen, switches and optional framing.</p>
      {canCheck && <FrameConsent enabled={framing} change={setFraming} />}
      <footer>
        {alert}
        <button className="fm-action" disabled={disabled} onClick={decline}>{requested ? 'Keep talking' : 'Later'}</button>
        <button className="fm-primary fg-join" disabled={disabled || choosing} onClick={open}>
          {pending ? 'Checking devices…' : requested ? 'Join AI interview' : 'Restore access'}<TapIcon/>
        </button>
      </footer>
    </MeetingPrompt>}
    {warning && <MeetingPrompt icon="shield" title={warningText.startsWith('Window') ? 'Interview window lost focus' : 'Interview tab hidden'} close={() => setSeen(warnings)}>
      <div className="fg-count">Warning {warnings} of 3</div>
      <p>{warnings === 3 ? 'This is your last warning. The next switch will end the interview for everyone.' :
        'Stay in this tab and keep the interview window in focus. The fourth switch ends the interview for everyone.'}</p>
      <footer>
        {framing && checkNow && <button className="fm-action" onClick={() => setFraming(false)}>Stop framing check</button>}
        <button className="fm-primary" onClick={() => setSeen(warnings)}>Return to interview</button>
      </footer>
    </MeetingPrompt>}
    {!prompt && !showTime && error && <button className="fg-error" onClick={() => setError('')}>{error} ×</button>}
  </div>
}
