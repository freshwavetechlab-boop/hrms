import MeetingPrompt from '../components/MeetingPrompt'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Alert, Button, Input, Modal, Select, Space, Tag } from 'antd'
import TapIcon from '../components/TapIcon'
import PayrollFlight from '../components/PayrollFlight'
import { inviteStatus } from '../services/interviewActivity'
import { selectedInterviewChoice } from '../services/interviewChoices'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeftOutlined, ExpandOutlined, LockOutlined, MoreOutlined, VideoCameraOutlined } from '@ant-design/icons'
import { WorkspaceIcon, WorkspaceTheme } from '../theme/WorkspaceTheme'
import InterviewSummary from '../components/InterviewSummary'
import { canRejoinInterview, roomReady } from '../services/interviewCall'
import InternalInterviewSetup from '../components/InternalInterviewSetup'
import InterviewMediaRoom from '../components/InterviewMediaRoom'
import { GuestControls } from '../components/InterviewGuests'
import { useGuestLobby } from '../services/interviewGuests'
import InterviewDevicePreflight from '../components/InterviewDeviceCheck'
import { defaultInterviewDevices } from '../services/interviewDeviceCheck'
import InterviewParticipantHistory from '../components/InterviewParticipantHistory'
import { interviewParticipantHistory } from '../services/interviewParticipantHistory'
import InterviewActivity from '../components/InterviewActivity'
import { currentCandidateLink, getInternalInterviewAccess, getInternalInterviewContext, InterviewSessionClient, InterviewSessionError, issueInterviewLink } from '../services/internalInterviewService'
import type { InternalInterviewContext, InternalInterviewEvent, InternalInterviewView, InterviewMediaGrant } from '../types/internalInterviews'
import './InternalInterviewPage.css'
import './InterviewWindows.css'
import { sendInterviewInvite } from '../services/recruitmentTalentService'
import { InterviewEventBuffer } from '../services/interviewEventBuffer'

const utc = (value: string) => new Date(/Z$|[+-]\d\d:\d\d$/.test(value) ? value : value + 'Z')
function SessionTimer({ started, ended }: { started?: string | null; ended?: string | null }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!started || ended) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [started, ended])
  const elapsed = started ? Math.max(0, Math.floor(((ended ? utc(ended).getTime() : now) - utc(started).getTime()) / 1000)) : 0
  return <b style={{ fontVariantNumeric: 'tabular-nums' }}>{Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}</b>
}
export default function InternalInterviewPage({ candidate = false }: { candidate?: boolean }) {
  const { id } = useParams()
  const { hash } = useLocation()
  return <WorkspaceTheme windows><InterviewSessionScreen key={`${id}:${candidate ? hash : 'panel'}`} candidate={candidate} /></WorkspaceTheme>
}

// Status, permissions and schedule details are separate requests. Retry only
// failed reads. Never infer permissions from a timeout or a missing response.
function loadInterviewDetails<T>(
  read: (signal: AbortSignal) => Promise<{ ok: boolean; data: T | null; status: number; error: string }>,
  accept: (value: T) => void, failed: (reason: string) => void,
) {
  const controller = new AbortController()
  let timer: number | undefined
  async function run(attempt: number) {
    const result = await read(controller.signal)
    if (controller.signal.aborted) return
    if (result.ok && result.data != null) { accept(result.data); return }
    if (attempt < 2 && (result.status < 400 || [404, 408, 429].includes(result.status) || result.status >= 500)) {
      timer = window.setTimeout(() => void run(attempt + 1), result.status === 429 ? 3000 : 500 * 3 ** attempt)
    } else failed(result.error || 'Could not load interview details.')
  }
  void run(0)
  return () => { controller.abort(); window.clearTimeout(timer) }
}

function InterviewSessionScreen({ candidate }: { candidate: boolean }) {
  const id = Number(useParams().id)
  const navigate = useNavigate()
  const [token] = useState(() => candidate ? new URLSearchParams(location.hash.slice(1)).get('access') || '' : undefined)
  const client = useMemo(() => new InterviewSessionClient(id, token), [id, token])
  const [view, setView] = useState<InternalInterviewView | null>(null)
  const [context, setContext] = useState<InternalInterviewContext | null>(null)
  const [events, setEvents] = useState<InternalInterviewEvent[]>([])
  const [error, setError] = useState('')
  const [pollError, setPollError] = useState('')
  const [needsSetup, setNeedsSetup] = useState(false)
  const [invited, setInvited] = useState<boolean | null>(null)
  const [sending, setSending] = useState(false)
  const [confirmResend, setConfirmResend] = useState(false)
  const [inviteFlight, setInviteFlight] = useState<{ x: number; y: number } | null>(null)
  const inviteIcon = useRef<HTMLSpanElement>(null)
  const [copied, setCopied] = useState(false)
  const [showTools, setShowTools] = useState(false)
  const [seenQuestion, setSeenQuestion] = useState(0)
  const [awaitJoin, setAwaitJoin] = useState(false)
  const [left, setLeft] = useState<'left' | 'lost' | null>(null)
  const [elapsedDeadline, setElapsedDeadline] = useState<string>()
  const [leaving, setLeaving] = useState(false)
  const [busy, setBusy] = useState(false)
  const actionPending = useRef(false)
  const [loaded, setLoaded] = useState(false)
  const [canConfigure, setCanConfigure] = useState<boolean>()
  const [setupSpeech, setSetupSpeech] = useState<boolean>()
  const [setupAttempt, retrySetup] = useState(0)
  const [accessError, setAccessError] = useState('')
  const [contextError, setContextError] = useState('')
  const [draining, setDraining] = useState(false)
  const [recordConsent, setRecordConsent] = useState(false)
  const [transcriptConsent, setTranscriptConsent] = useState(false)
  const [browserNotice, setBrowserNotice] = useState(false)
  const [grant, setGrant] = useState<InterviewMediaGrant | null>(null)
  const [devices, setDevices] = useState(() => ({ ...defaultInterviewDevices, cameraEnabled: false, microphoneEnabled: false }))
  const [link, setLink] = useState('')
  const [text, setText] = useState('')
  const [confirmation, setConfirmation] = useState<'complete' | 'link' | 'schedule' | null>(null)
  const [sectionSkill, setSectionSkill] = useState<string | undefined>()
  const [setupMode, setSetupMode] = useState<'settings' | 'bank' | null>(null)
  const [evidenceWarning, setEvidenceWarning] = useState('')
  const eventBuffer = useRef<InterviewEventBuffer | null>(null)
  const pageReloadLogged = useRef(false)
  const connectionReport = useRef<string | undefined>(undefined)
  const cursor = useRef(0)
  const polling = useRef(false)
  const container = useRef<HTMLDivElement>(null)
  const activeView = useRef(view)
  useLayoutEffect(() => { activeView.current = view }, [view])
  const finished = ['Completed', 'Cancelled', 'No Show'].includes(view?.status || '')
  const access = useGuestLobby(id, undefined, !candidate && !!view && !finished)
  const host = !candidate && !finished && !!access.lobby?.owner
  const canStart = host || (!candidate && !!view?.assignedPanel)
  const panelLeft = !candidate && !!left && view?.status === 'Live' && !grant
  const joinUntil = view?.joinUntilUtc
  const canRejoin = !pollError && joinUntil !== elapsedDeadline && canRejoinInterview(view)
  useEffect(() => {
    if (!left || !joinUntil) return
    const timeout = window.setTimeout(() => setElapsedDeadline(joinUntil), Math.max(0, Date.parse(joinUntil) - Date.now()))
    return () => clearTimeout(timeout)
  }, [left, joinUntil])
  // A role can be revoked while its confirmation dialog is open.
  if (!host && leaving) setLeaving(false)
  if (!host && confirmation === 'complete') setConfirmation(null)
  const refresh = useCallback(async () => {
    if (polling.current) return
    polling.current = true
    try {
      const next = await client.status()
      setNeedsSetup(false)
      if (activeView.current && activeView.current.revision > next.revision) return
      setView(old => old && old.revision > next.revision ? old : next)
      if (next.status === 'Live' && connectionReport.current) {
        const key = connectionReport.current
        void client.event('media-connected', '', undefined, undefined, key).then(() => {
          if (connectionReport.current === key) { connectionReport.current = undefined; setEvidenceWarning('') }
        }).catch(() => { /* retry with the same event key on the next refresh */ })
      }
      setDraining(!!next.draining)
      if (['Completed', 'Cancelled', 'No Show'].includes(next.status)) {
        if (activeView.current?.status === 'Live') setError('')
        setAwaitJoin(false); setGrant(null); setLeaving(false); setConfirmation(null); setShowTools(false)
        eventBuffer.current?.close()
      }
      const additions = await client.events(cursor.current)
      if (!candidate && next.canManage) setInvited(previous => inviteStatus(previous, additions))
      if (additions.length) {
        cursor.current = additions[additions.length - 1].id
        if (candidate && additions.some(event => event.kind === 'question' || event.kind === 'answer')) setText('')
        setEvents(current => [...current, ...additions].slice(-10000))
      }
      setPollError('')
    } catch (problem) {
      if (problem instanceof InterviewSessionError && [401, 403, 404, 410].includes(problem.status)) {
        eventBuffer.current?.close()
        setView(null); setGrant(null); setAwaitJoin(false); setEvents([]); cursor.current = 0
        setInvited(null)
      }
      const unconfigured = !candidate && problem instanceof InterviewSessionError && problem.status === 404
        && problem.message === 'Internal interview has not been configured.'
      setNeedsSetup(unconfigured)
      setPollError(unconfigured ? '' : problem instanceof Error ? problem.message : 'Interview status unavailable.')
    }
    finally { setLoaded(true); polling.current = false }
  }, [client, candidate])
  // Fetch names for new guest identities during the call, and the full directory at the end.
  const guestCount = useMemo(() => new Set(interviewParticipantHistory(events)
    .filter(row => row.role === 'Guest').map(row => row.identity)).size, [events])
  useEffect(() => {
    if (candidate) return
    setContextError('')
    return loadInterviewDetails(signal => getInternalInterviewContext(id, signal), setContext, setContextError)
  }, [id, candidate, finished, guestCount, setupAttempt])
  useEffect(() => {
    if (candidate) return
    setAccessError('')
    return loadInterviewDetails(getInternalInterviewAccess, result => {
      setCanConfigure(result.canManage)
      setSetupSpeech(result.speechEnabled === true)
      if (result.enabled) setDraining(result.acceptingNewSessions === false)
    }, setAccessError)
  }, [id, candidate, setupAttempt])
  useEffect(() => {
    if (needsSetup && canConfigure && context && !draining) return
    const first = window.setTimeout(() => void refresh(), 0)
    const timer = window.setInterval(() => void refresh(), 3000)
    return () => { window.clearTimeout(first); window.clearInterval(timer) }
  }, [refresh, needsSetup, canConfigure, context, draining])
  useEffect(() => {
    if (!candidate || !token) return
    let disposed = false
    let timer: number | undefined
    // Partition pending evidence by a non-reversible link fingerprint; never persist the bearer link itself.
    void crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)).then(digest => {
      if (disposed) return
      const fingerprint = Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2, '0')).join('')
      let storage: Storage | undefined
      try { storage = sessionStorage } catch { /* memory-only queue with visible warning */ }
      const queue = new InterviewEventBuffer({ key: `hrms-interview-events:${id}:${fingerprint}`, storage,
        send: async event => {
          const result = await client.event(event.kind, '', undefined, event.offsetMs, event.eventKey)
          if (result.kind === 'tab-limit-reached') queue.endRoom()
          if (result.kind === 'tab-warning' || result.kind === 'tab-limit-reached') void refresh()
        },
        onStatus: message => { if (!disposed) setEvidenceWarning(message) } })
      eventBuffer.current = queue
      timer = window.setInterval(() => {
        const current = activeView.current
        if (!current) return
        if (['Completed', 'Cancelled', 'No Show'].includes(current.status)) { queue.close(); return }
        if (!current.consentAtUtc) return
        if (!pageReloadLogged.current) {
          pageReloadLogged.current = true
          if ((performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type === 'reload') queue.enqueue('page-reload')
        }
        void queue.flush(navigator.onLine, true)
      }, 1000)
    }).catch(() => setEvidenceWarning('Browser evidence buffering is unavailable. Inform the panel; this does not decide your application outcome.'))
    return () => { disposed = true; window.clearInterval(timer); eventBuffer.current?.dispose(); eventBuffer.current = null }
  }, [candidate, client, id, token, refresh])
  const act = async (work: () => Promise<unknown>) => {
    if (actionPending.current) return
    actionPending.current = true; setBusy(true); setError('')
    try { await work(); await refresh() }
    catch (problem) { setError(problem instanceof Error ? problem.message : 'Interview action failed.') }
    finally { actionPending.current = false; setBusy(false) }
  }
  const browserEvent = useCallback((kind: string) => {
    if (kind === 'media-connected' && roomReady(activeView.current)) {
      // Immediate reports can cover very short calls. They are never verified presence.
      const key = crypto.randomUUID()
      void client.event(kind, '', undefined, undefined, key).catch(() => {
        if (roomReady(activeView.current)) {
          if (candidate && activeView.current?.configuration.mode !== 'Human') connectionReport.current = key
          setEvidenceWarning(connectionReport.current ? 'Confirming your connection for AI questions…' : 'Browser connection report could not be saved. Video and audio are unaffected.')
        }
      })
      return
    }
    if (!candidate || !activeView.current?.consentAtUtc || ['Completed', 'Cancelled', 'No Show'].includes(activeView.current.status)) return
    const started = activeView.current.startedAtUtc
    eventBuffer.current?.enqueue(kind, started ? Math.max(0, Math.min(86400000, Date.now() - utc(started).getTime())) : undefined)
    void eventBuffer.current?.flush(navigator.onLine, true)
  }, [candidate, client])
  useEffect(() => {
    if (!candidate) return
    const bindings: Array<[EventTarget, string, EventListener]> = [
      [window, 'blur', () => browserEvent('blur')], [window, 'focus', () => browserEvent('focus')],
      [document, 'visibilitychange', () => {
        // During questions the room reports the same transition with the device-picker guard.
        if (document.hidden && grant?.transport === 'frevmeet' && activeView.current?.control === 'AI') return
        browserEvent(document.hidden ? 'visibility-hidden' : 'visibility-visible')
      }],
      [document, 'fullscreenchange', () => { if (!document.fullscreenElement) browserEvent('fullscreen-exit') }],
      [window, 'offline', () => browserEvent('connection-lost')], [window, 'online', () => browserEvent('reconnected')],
      [document, 'copy', () => browserEvent('copy')], [document, 'paste', () => browserEvent('paste')], [window, 'pagehide', () => browserEvent('page-exit')],
    ]
    bindings.forEach(([target, event, callback]) => target.addEventListener(event, callback))
    return () => bindings.forEach(([target, event, callback]) => target.removeEventListener(event, callback))
  }, [candidate, browserEvent, grant])
  const lastQuestion = [...events].reverse().find(event => event.kind === 'question')
  const answered = !!lastQuestion && events.some(event => event.kind === 'answer' && event.questionEventId === lastQuestion.id)
  const questionFormat = view?.configuration.questionFormat ?? 'Open'
  const choiceTurn = candidate && (lastQuestion?.questionType === 'MCQ' || questionFormat === 'MCQ')
  const confirmAction = () => act(async () => {
    if (!view || !confirmation) return
    if (confirmation === 'complete') {
      if (!host) return
      const result = await client.command('complete', view.revision)
      setView(result); setGrant(null); setAwaitJoin(false)
    }
    else if (confirmation === 'schedule') { await client.resetSchedule(view.revision); setLink(''); setInvited(false); setSetupMode(null) }
    else { const result = await issueInterviewLink(id); if (!result.ok || !result.data) throw new Error(result.error); setLink(result.data.url); setCopied(false); setInvited(false) }
    setConfirmation(null)
  })
  // Only a request on this tab can carry someone from the lobby into media.
  const ready = roomReady(view)
  useEffect(() => {
    if (!awaitJoin || !ready || grant) return
    let current = true
    void client.join().then(next => {
      if (current) { setGrant(next); setLeft(null); setShowTools(false) }
    }).catch(problem => {
      if (current) {
        setLeft('lost')
        setError(problem instanceof Error ? problem.message : 'Could not join the room. Try again.')
      }
    }).finally(() => { if (current) setAwaitJoin(false) })
    return () => { current = false }
  }, [awaitJoin, ready, client, grant])
  const requestJoin = () => act(async () => {
    if (!view) return
    if (left && !canRejoinInterview(view)) { await refresh(); return }
    const next = candidate && !view.consentAtUtc
      ? await client.consent(recordConsent, transcriptConsent, view.noticeVersion, !!view.configuration.roomTranscriptEnabled && transcriptConsent)
      : !candidate && view.status === 'Waiting' ? await client.command('start', view.revision) : view
    setView(old => old && old.revision > next.revision ? old : next)
    setAwaitJoin(true)
  })
  const release = (reason: 'lost' | 'left') => {
    connectionReport.current = undefined
    setLeaving(false); setGrant(null); setLeft(reason); setAwaitJoin(false); setConfirmation(null)
    setDevices(previous => ({ ...previous, microphoneEnabled: false, cameraEnabled: false }))
    if (reason === 'left') setError('')
  }
  const needNotice = !!(view && candidate && !view.consentAtUtc)
  const privacyReady = !needNotice || (browserNotice && (!view?.configuration.recordingEnabled || recordConsent) && (!view?.configuration.transcriptionEnabled || transcriptConsent))
  const resetPreview = () => setDevices(previous => ({ ...previous, cameraEnabled: false, microphoneEnabled: false }))
  const live = view?.status === 'Live'
  const meetAi = live && grant?.transport === 'frevmeet' && view?.configuration.mode !== 'Human' && view?.control === 'AI' && view.transcriptionConsent
  const waiting = view?.status === 'Waiting'
  const scheduled = view?.status === 'Scheduled'
  const canSend = !candidate && !!view?.canManage && (scheduled || waiting) && !view.canResetSchedule && !draining && !pollError
  const sendInvites = (resend: boolean) => {
    if (!canSend || busy || sending || invited !== resend) return
    setConfirmResend(false)
    void act(async () => {
      const origin = inviteIcon.current?.getBoundingClientRect()
      if (origin && !window.matchMedia('(prefers-reduced-motion: reduce)').matches)
        setInviteFlight({ x: origin.left + origin.width / 2, y: origin.top + origin.height / 2 })
      setSending(true)
      try {
        const result = await sendInterviewInvite(id, { loader: false, toast: false })
        if (!result.ok || !(result.data.recipientCount > 0))
          throw new Error(result.error || 'Could not confirm the invitation emails. Check delivery before retrying.')
        setInvited(true)
      } finally { setSending(false) }
    })
  }
  const label = view?.candidateName || context?.candidateName || 'Interview'
  const when = (value: string, day = false) => utc(value).toLocaleString(undefined, { timeZone: 'UTC', dateStyle: day ? 'medium' : undefined, timeStyle: 'short' })
  const schedule = view && <span>{when(view.scheduledStart, true)} – {when(view.scheduledEnd)} · {view.timeZoneId}</span>
  const heading = left === 'lost' ? 'Connection lost' : left ? 'You left the call' : live ? ready ? 'Ready to join?' : 'Preparing your room'
    : waiting ? candidate ? 'Waiting for the panel' : 'Someone wants to join' : candidate ? 'Ready to join?' : 'Waiting for the candidate'
  const detail = view && <div className="iv-detail">
    <strong>{view.candidateName}</strong><span>{view.positionTitle} · {view.roundCode}</span>{schedule}
    <span>{view.configuration.mode} interview · Room {id}</span>
    <span>{view.configuration.recordingEnabled ? 'Recording enabled' : 'Recording off'}{view.configuration.roomTranscriptEnabled && ' · Room transcript on'}</span>
    {live && <span>In progress · <SessionTimer started={view.startedAtUtc} /> · Ends at {when(view.scheduledEnd)}</span>}
    {live && host && <Button danger onClick={() => setConfirmation('complete')}>End for everyone</Button>}
  </div>
  const timeline = view && <>
      {!candidate && view.status === 'Live' && events.some(event => event.kind === 'ai-error') && <Button disabled={busy} onClick={() => void act(() => client.retryAi())}>Retry FrevoPilot</Button>}
      <InterviewActivity events={events} context={context} candidate={candidate} finished={finished}>
        {!finished && view.status === 'Live' && !(candidate && meetAi) && <>
          {candidate && !view.transcriptionConsent && <Alert type="info" message="Answer directly in the video call. Written/voice-transcribed answers are disabled because transcription consent was not requested." />}
          {candidate && answered && <Tag color="green">Answer saved. Waiting for the next question.</Tag>}
          {choiceTurn ? !answered && <p className="iv-hint">Select your answer in FrevMeet when guided questions are active.</p> : <>
            <Input.TextArea disabled={candidate && (!view.transcriptionConsent || answered)} rows={3} maxLength={8000} value={text}
              onChange={e => setText(e.target.value)} placeholder={candidate ? 'Type your answer or use the configured voice interview.'
                : questionFormat === 'MCQ' ? 'Write a private panel note.' : 'Ask an instant question or save a private panel note.'} />
            <Space wrap>
              {questionFormat !== 'MCQ' && <Button aria-label={candidate ? 'Submit answer' : 'Ask question'} aria-busy={busy}
                disabled={busy || !text.trim() || (candidate && (!lastQuestion || answered || !view.transcriptionConsent)) || (!candidate && view.control !== 'Human')}
                loading={busy} onClick={() => void act(async () => {
                  await client.event(candidate ? 'answer' : 'question', text, candidate ? lastQuestion?.id : undefined)
                  setText('')
                })}>{candidate ? 'Submit answer' : 'Ask question'}</Button>}
              {!candidate && <Button disabled={busy || !text.trim()} onClick={() => void act(async () => { await client.event('note', text); setText('') })}>Save panel note</Button>}
            </Space>
          </>}
        </>}
      </InterviewActivity>
  </>
  const tools = view && <>
      {!candidate && !finished && !setupMode && <div className="ir-tools">
        {!live && view.canManage && <>
          <div className="ir-heading"><WorkspaceIcon icon="calendarCheck" /><div><strong>{label} · {view.roundCode}</strong>
            <small>{view.positionTitle} · {schedule}</small></div></div>
          {invited && !sending ? <div className="ir-send ir-sent">
            <span ref={inviteIcon} className="ir-sent-check" aria-hidden="true">
              <svg viewBox="0 0 32 32" fill="none"><path d="M6 16.5 13 23 26 9" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </span>
            <span role="status"><strong>SENT</strong><small>Invitations sent to the candidate and panel</small></span>
            <button className="ir-resend" disabled={busy || !canSend} onClick={() => setConfirmResend(true)}>Resend…</button>
          </div> : <button className="ir-send" aria-busy={sending || invited === null}
            aria-label={sending ? 'Sending invites' : invited === null ? 'Checking invites' : 'Send candidate & panel invites'}
            disabled={busy || sending || invited === null || !canSend} onClick={() => sendInvites(false)}>
            <span className="ir-plane" ref={inviteIcon}><WorkspaceIcon icon="Sent" /></span>
            <span>{sending ? 'Sending invites…' : invited === null ? 'Checking invites…' : 'Send candidate & panel invites'}<small>Email each person their own joining link</small></span>
            {!sending && invited !== null && <TapIcon />}
          </button>}
        </>}
        {view.canResetSchedule && <button className="ir-button ir-accent" disabled={busy || draining} onClick={() => setConfirmation('schedule')}>Use updated schedule</button>}
        {view.canManage && <div className="ir-tiles">
          {!live && <button className="ir-button" disabled={busy || draining || view.canResetSchedule} onClick={() => void act(async () => {
            setCopied(false)
            const result = await currentCandidateLink(id)
            if (!result.ok || !result.data?.url) throw new Error(result.error || 'Candidate link unavailable.')
            setLink(result.data.url)
            try { await navigator.clipboard.writeText(result.data.url); setCopied(true) }
            catch { setError('Clipboard unavailable. Select the link below to copy it.') }
          })}><WorkspaceIcon icon="employeeKey" />Copy candidate link</button>}
          {scheduled && !view.consentAtUtc && <button className="ir-button" disabled={draining || busy} onClick={() => setSetupMode('settings')}><WorkspaceIcon icon="settings" />Edit room settings</button>}
          <button className="ir-button" disabled={busy} onClick={() => setSetupMode('bank')}><WorkspaceIcon icon="tasks" />Job question bank</button>
        </div>}
        {link && !live && view.canManage && <div className="ir-note">
          <label>Candidate only<input readOnly value={link} onFocus={e => e.target.select()} /></label>
          <small role="status">{copied && 'Link copied. '}Panel members sign in through FrevOne.</small>
          <button className="ir-button" disabled={busy || draining || view.canResetSchedule} onClick={() => setConfirmation('link')}>Replace link</button>
        </div>}
      </div>}
      {!candidate && setupMode && <button className="ir-button" onClick={() => setSetupMode(null)}><ArrowLeftOutlined /> Back to tools</button>}
      <Space wrap className="interview-session-actions">
        {!candidate && live && view.configuration.mode !== 'Human' && host && <>
          {view.control === 'Human' && <Select aria-label="FrevoPilot interview section" placeholder="All remaining approved sections" allowClear style={{ minWidth: 250, maxWidth: '100%' }} value={sectionSkill} onChange={setSectionSkill} options={[...new Set((view.questions || []).map(q => q.skill))].filter(Boolean).map(skill => ({ value: skill, label: skill }))} />}
          <Button onClick={() => void act(() => client.command(view.control !== 'Human' ? 'human' : 'ai', view.revision, view.control === 'Human' ? sectionSkill : undefined))} disabled={busy}>{view.control === 'Requested' ? 'Cancel request' : view.control === 'AI' ? 'Resume human control' : 'Start questions'}</Button></>}
      </Space>
      {!candidate && context && view.canManage && setupMode && <InternalInterviewSetup key={setupMode} context={context} bankOnly={setupMode === 'bank' || view.status !== 'Scheduled' || !!view.consentAtUtc}
        savedRound={view.questions?.filter(q => q.id < 0)} initial={{ ...view.configuration, questionIds: (view.questions || []).filter(q => q.id > 0).map(q => q.id) }} onSaved={() => {
        setSetupMode(null)
        if (setupMode === 'settings') { setLink(''); setInvited(false); void refresh() }
      }} />}
      {live && timeline}
      {!candidate && live && <InterviewParticipantHistory events={events} context={context} candidateName={view.candidateName} />}
  </>
  const openTools = () => { setShowTools(true); setSeenQuestion(lastQuestion?.id || 0) }
  const inRoom = !!grant && live
  return <main className={'internal-interview-page iv-meet fm-shell' + (inRoom ? ' iv-in-call' : '')} ref={container}>
    {inviteFlight && <PayrollFlight origin={inviteFlight} onFinish={() => setInviteFlight(null)} />}
    {!inRoom && <header className="iv-header">
      <div className="iv-brand"><WorkspaceIcon icon="calendar"/><span>FrevMeet</span></div>
      <div className="iv-header-actions">
        {!candidate && <button className="fm-action" onClick={() => navigate('/recruitment/interviews')}><ArrowLeftOutlined /> Interviews</button>}
        {document.fullscreenEnabled && <button className="fm-action" aria-label="Toggle fullscreen" onClick={() => void (document.fullscreenElement ? document.exitFullscreen() : container.current?.requestFullscreen())?.catch(() => setError('Fullscreen unavailable.'))}><ExpandOutlined /></button>}
        {view && !finished && (!candidate || live) && <button className="fm-action" aria-label="Interview tools" title="Interview tools" onClick={openTools}><MoreOutlined /></button>}
      </div>
    </header>}
    {!candidate && view && !finished && <GuestControls id={id} access={access} parent={container} names={context?.panelNames} />}
    <div className="iv-notices">
      {error && <div className="fm-alert" role="alert">{error} <button className="fm-action" onClick={() => setError('')}>Dismiss</button></div>}
      {pollError && <div className="fm-alert" role="alert">{pollError} <button className="fm-action" onClick={() => void refresh()}>Refresh</button></div>}
      {evidenceWarning && <div role="status" className="fm-alert">{evidenceWarning}</div>}
      {draining && !live && !finished && <div className="fm-alert" role="status">New interviews are paused. Contact HR to reschedule.</div>}
      {view?.mediaError && <div className="fm-alert" role="alert">{view.mediaError}</div>}
    </div>
    {!candidate && (contextError || (needsSetup && accessError)) && <div className="fm-alert" role="alert">{contextError || accessError}
      <button className="fm-action" onClick={() => retrySetup(previous => previous + 1)}>Retry setup</button></div>}
    {(!loaded || (needsSetup && !draining && !contextError && !accessError && (!context || canConfigure === undefined))) &&
      <div className="ir-heading" role="status"><WorkspaceIcon icon="calendar" />Opening FrevMeet…</div>}
    {needsSetup && context && canConfigure !== undefined && !candidate && !draining && <section className="ir-room">
      <div className="ir-hero"><WorkspaceIcon icon="jobBag" /><div><span>{context.roundCode} · FrevMeet</span><h1>{label}</h1>
        <p>{context.positionTitle}</p></div></div>
      <div className="ir-time"><WorkspaceIcon icon="calendar" />{when(context.scheduledStart, true)} – {when(context.scheduledEnd)} · {context.timeZoneId}</div>
      {canConfigure ? <InternalInterviewSetup context={context} speechEnabled={setupSpeech} onSaved={() => { setShowTools(true); void refresh() }} />
        : <p role="status">Waiting for the organizer to set up this room.</p>}
    </section>}
    {view && <>
      {!finished && !grant && !panelLeft && <section className="iv-lobby">
        <InterviewDevicePreflight key={privacyReady ? 'ready' : 'locked'} preferences={devices} onChange={setDevices} locked={!privacyReady} name={candidate ? label : 'You'} />
        <div className="iv-welcome">
          <div className="iv-meeting-title"><VideoCameraOutlined /> {view.positionTitle} · {view.roundCode}</div>
          <h1>{heading}</h1>
          <p className="iv-lobby-name">{label}</p>{schedule}
          <div className="iv-meta"><LockOutlined /> Room {id} · {view.configuration.recordingEnabled ? 'Recording enabled' : 'Recording off'}{view.configuration.roomTranscriptEnabled && ' · Room transcript on'}</div>
          {needNotice && <div className={'iv-consent' + (privacyReady ? ' accepted' : '')}>
            <div className="iv-notice-title"><WorkspaceIcon icon="shield"/><strong>Before you join</strong></div>
            {view.configuration.mode !== 'Human' && <>
              {questionFormat !== 'Open' && <p>For each multiple-choice question, select one option and submit it. Your choice is checked against the saved answer key for panel review.</p>}
              {questionFormat !== 'MCQ' && <p>{view.speechEnabled
                ? 'For open-ended questions, FrevoPilot reads aloud. With your mic on, speaking over the question pauses it and sends your voice clip to FrevSpeech for an editable draft. You can disable “Pause & listen when I speak” or mute and type. Review your answer before submitting.'
                : 'Voice assistance is off. Type your answers to open-ended questions.'} FrevoPilot may ask a follow-up based on an open-ended answer.</p>}
            </>}
            <p>Your preview is private. Enabled devices go live on entry. Focus, visibility, fullscreen, copy/paste, device and connection events may be logged for human review. Clipboard contents stay private. Events never decide your application.</p>
            {view.configuration.mode !== 'Human' && <p>When prompted for guided questions, you’ll need a camera and your entire screen. Keep this tab visible and this window in focus. The fourth tab switch, window focus loss or minimization ends the room after three warnings.</p>}
            <label className="fm-consent"><input type="checkbox" checked={browserNotice} onChange={e => { setBrowserNotice(e.target.checked); if (!e.target.checked) resetPreview() }}/><span>I’ve read the privacy and browser activity notice.</span></label>
            {view.configuration.recordingEnabled && <label className="fm-consent"><input type="checkbox" checked={recordConsent} onChange={e => { setRecordConsent(e.target.checked); if (!e.target.checked) resetPreview() }}/><span>I agree to recording this room’s audio, camera and shared screens for authorized HR and panel replay.
              {view.configuration.mode !== 'Human' && questionFormat !== 'MCQ' && view.configuration.transcriptionEnabled &&
                ' “Submit with audio” also saves my original voice clips alongside my answer. Sending text only does not stop the room recording.'}</span></label>}
            {view.configuration.transcriptionEnabled && <label className="fm-consent"><input type="checkbox" checked={transcriptConsent} onChange={e => { setTranscriptConsent(e.target.checked); if (!e.target.checked) resetPreview() }}/><span>{view.configuration.roomTranscriptEnabled ? 'I agree to have this room transcribed by FrevSpeech and saved for authorized panel review. ' : ''}I consent to saving my submitted answers for review.{view.configuration.mode !== 'Human' && questionFormat !== 'MCQ' && ' FrevoPilot may send open-ended answers to the organization’s configured AI service for draft feedback.'}</span></label>}
            <small>Contact HR for an alternative if you do not consent.</small>
          </div>}
          {!candidate && waiting && <p className="iv-knock" role="status">{label} is waiting. {canStart ? 'You can admit them now.' : 'Waiting for the host or assigned panel.'}</p>}
          {!candidate && scheduled && <p role="status">{canStart ? 'You can admit the candidate here once they ask to join.' : 'Waiting for the host or assigned panel to start the interview.'}</p>}
          {candidate && waiting && <p role="status">{awaitJoin ? 'You’ll join automatically when admitted, with the devices you turn on.' : 'The panel has your request. Stay on this page.'}</p>}
          {live && <p role="status">Interview in progress · Ends at {when(view.scheduledEnd)}{!ready && ' · Connecting to the media server…'}</p>}
          <div className="iv-entry-actions">
            {awaitJoin && <button className="fm-action" onClick={() => setAwaitJoin(false)}>{ready ? 'Cancel connection' : 'Cancel auto-join'}</button>}
            {!awaitJoin && (!left || canRejoin) && (live || (waiting && (candidate || canStart)) || (candidate && scheduled)) && <button className="fm-primary iv-join" aria-busy={busy}
              disabled={busy || !privacyReady || (!live && draining) || (live && !ready)}
              onClick={() => void requestJoin()}>{left ? 'Rejoin' : live ? 'Join now' : candidate ? waiting ? 'Join when admitted' : 'Agree & ask to join' : 'Admit & join'}</button>}
            {live && host && <button className="fm-danger" disabled={busy} onClick={() => setConfirmation('complete')}>End for everyone</button>}
            {!candidate && scheduled && view.canManage && <button className="fm-primary" onClick={openTools}>Invites & settings</button>}
          </div>
          {!candidate && view.canResetSchedule && <button className="fm-action" onClick={() => setConfirmation('schedule')}>Use updated schedule</button>}
        </div>
      </section>}
      <Modal rootClassName="iv-dialog" open={showTools && !inRoom && !finished} destroyOnClose title={<span className="iv-dialog-title"><WorkspaceIcon icon="jobBag"/>{setupMode === 'settings' ? 'Room settings' : setupMode === 'bank' ? 'Job question bank' : 'Interview tools'}</span>} width={820} footer={null} onCancel={() => { setShowTools(false); setSetupMode(null); setLink('') }} getContainer={() => container.current || document.body}>
        {error && <div role="alert" className="ir-error">{error}</div>}
        {tools}
      </Modal>
      {showTools && confirmResend && invited && canSend && <MeetingPrompt title="Resend interview invites?" icon="Sent" close={() => setConfirmResend(false)}>
        <p>Invitations were already sent. This will email {label} and the panel again for {view.roundCode}.</p>
        <footer>
          <button className="fm-action" onClick={() => setConfirmResend(false)}>Cancel</button>
          <button className="fm-primary" disabled={busy} onClick={() => sendInvites(true)}>Resend invites</button>
        </footer>
      </MeetingPrompt>}
      {host && leaving && <MeetingPrompt title="Leave this call?" close={() => setLeaving(false)}>
        <p>If you just leave, others can continue. You can rejoin until the room ends at {when(view.scheduledEnd)} ({view.timeZoneId}).</p>
        <footer>
          <button className="fm-action" onClick={() => setLeaving(false)}>Cancel</button>
          <button className="fm-primary" onClick={() => release('left')}>Just leave</button>
          <button className="fm-danger" onClick={() => { setLeaving(false); setConfirmation('complete') }}>End for everyone</button>
        </footer>
      </MeetingPrompt>}
      {!candidate && confirmation && <MeetingPrompt busy={busy} close={() => setConfirmation(null)}
        title={confirmation === 'complete' ? 'End the interview for everyone?' : confirmation === 'schedule' ? 'Use the updated schedule?' : 'Generate a new candidate link?'}>
        <p>{confirmation === 'complete' ? 'Everyone will be disconnected and cannot rejoin this session. Feedback and the hiring decision stay separate.' : confirmation === 'schedule' ? 'Previous links, co-host assignments and consent will be revoked. Question snapshots and audit history remain available.' : 'The previous candidate and guest links will stop working. You’ll need to share a new guest link and assign co-hosts again. The candidate must consent again.'}</p>
        {error && <div className="fm-alert" role="alert">{error}</div>}
        <footer>
          <button className="fm-action" disabled={busy} onClick={() => setConfirmation(null)}>Cancel</button>
          <button className={confirmation === 'complete' ? 'fm-danger' : 'fm-primary'} disabled={busy} onClick={() => void confirmAction()}>
            {busy ? 'Please wait…' : confirmation === 'complete' ? 'End for everyone' : 'Confirm'}
          </button>
        </footer>
      </MeetingPrompt>}
      {live && grant && <InterviewMediaRoom grant={grant} renew={() => client.join()} devices={devices} onDevicesChange={setDevices}
        guide={{ host, candidate, view, client, events, busy: busy || !!pollError, sectionSkill,
          update: next => {
            setView(old => old && old.revision > next.revision ? old : next)
            void refresh()
          } }}
        interviewer={meetAi ? { view, candidate, client, events, busy, text, onText: setText,
          submit: (questionId, voice) => {
            if (!candidate || !lastQuestion || lastQuestion.id !== questionId || answered) return
            const answer = choiceTurn ? selectedInterviewChoice(lastQuestion.options, text) : text.trim()
            if (!answer) return
            if (voice) {
              if (choiceTurn || !view.transcriptionConsent || !view.recordingConsent || !view.configuration.recordingEnabled) return
              void act(() => client.submitVoiceAnswer(answer, questionId, voice.clips, voice.eventKey))
            } else void act(() => client.event('answer', answer, questionId))
          },
          retry: () => void act(() => client.retryAi()),
          takeControl: host ? () => void act(() => client.command('human', view.revision)) : undefined,
        } : undefined}
        onLeave={() => host ? setLeaving(true) : release('left')} onDisconnected={() => release('lost')} onEvent={browserEvent} onError={setError}
        onEnd={host ? () => setConfirmation('complete') : undefined}
        label={'Room ' + id + ' · ' + label} details={detail} tools={tools} recording={view.configuration.recordingEnabled} transcript={view.configuration.roomTranscriptEnabled}
        onTools={() => setSeenQuestion(lastQuestion?.id || 0)} questionPending={candidate && (lastQuestion?.id || 0) > seenQuestion} />}
      {(finished || panelLeft) && <InterviewSummary context={context} view={view} candidate={candidate} roomId={id} date={schedule} timeline={timeline}
        departure={panelLeft && left ? left : undefined}
        rejoin={panelLeft && canRejoin ? <button className="fm-primary" disabled={busy || awaitJoin} onClick={() => void requestJoin()}>
          <VideoCameraOutlined aria-hidden="true"/> {awaitJoin ? 'Joining…' : 'Rejoin'}</button> : null}
        end={panelLeft && host ? <button className="fm-danger" disabled={busy || awaitJoin} onClick={() => setConfirmation('complete')}>End for everyone</button> : null}
        history={!candidate && <InterviewParticipantHistory events={events} context={context} candidateName={view.candidateName} />}
        client={client} events={events} onError={setError} />}
    </>}
  </main>
}
