import { useEffect, useRef, useState } from 'react'
import { useLocation, useParams } from 'react-router-dom'
import { WorkspaceTheme, WorkspaceIcon } from '../theme/WorkspaceTheme'
import InterviewDevicePreflight from '../components/InterviewDeviceCheck'
import '../components/FrevMeet.css'
import InterviewMediaRoom from '../components/InterviewMediaRoom'
import EndTestMeetingPrompt from '../components/EndTestMeetingPrompt'
import RoomHosts from '../components/RoomHosts'
import { apiUrl, getJsonResult } from '../services/apiClient'
import { internalInterviewRoot } from '../services/internalInterviewService'
import { defaultInterviewDevices } from '../services/interviewDeviceCheck'
import type { InterviewMediaGrant } from '../types/internalInterviews'
import './InternalInterviewPage.css'

type Meeting = { id: number; title: string; start: string; end: string }
const off = { ...defaultInterviewDevices, cameraEnabled: false, microphoneEnabled: false }
class MeetingEnded extends Error {}
const publicMeeting = (id: string) => '/api/public/internal-interviews/meetings/' + id

async function request<T>(id: string, ticket: string, signal: AbortSignal, name?: string, resumeSeat?: string | null): Promise<T> {
  if (!ticket || !/^\d+$/.test(id)) throw new Error('Open the full meeting link from your invite.')
  const url = publicMeeting(id) + (name ? '/join' : '')
  const response = await fetch(apiUrl(url), {
    headers: { 'Content-Type': 'application/json', 'X-Interview-Token': ticket }, method: name ? 'POST' : 'GET',
    credentials: 'omit', referrerPolicy: 'no-referrer', signal, cache: 'no-store', body: name ? JSON.stringify({ name, resumeSeat }) : undefined,
  })
  if (response.status === 410) throw new MeetingEnded('This meeting has ended.')
  const data = await response.json().catch(() => null)
  if (!response.ok || !data) throw new Error(data?.error || 'Unable to open the meeting. Check your link and connection.')
  return data
}

export default function TestMeetingPage() {
  const { id = '' } = useParams()
  const { hash } = useLocation()
  const ticket = new URLSearchParams(hash.slice(1)).get('access') || ''
  return <WorkspaceTheme windows><MeetingLobby key={id + ticket} id={id} ticket={ticket} /></WorkspaceTheme>
}

function MeetingLobby({ id, ticket }: { id: string; ticket: string }) {
  const [meeting, setMeeting] = useState<Meeting>()
  const [name, setName] = useState('')
  const [devices, setDevices] = useState(off)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [grant, setGrant] = useState<InterviewMediaGrant>()
  const [disconnected, setDisconnected] = useState(false)
  const [now, setNow] = useState(Date.now)
  const [retry, setRetry] = useState(0)
  const [host, setHost] = useState(false)
  const [canAssign, setCanAssign] = useState(false)
  const [roleCheck, setRoleCheck] = useState(0)
  const [prompt, setPrompt] = useState<'leave' | 'end'>()
  const [closed, setClosed] = useState<'ended' | 'closing'>()
  const ended = !!closed || (!!meeting && Date.parse(meeting.end) <= now)
  const joining = useRef<AbortController | null>(null)
  const finish = (confirmed = true) => {
    joining.current?.abort()
    setClosed(confirmed ? 'ended' : 'closing')
    setGrant(undefined)
    setDevices(off)
    setPrompt(undefined)
  }
  const leave = () => {
    setGrant(undefined)
    setDisconnected(false)
    setError('')
    setDevices(off)
    setPrompt(undefined)
  }
  useEffect(() => {
    if (ended || !meeting || !sessionStorage.getItem('payroll.auth.token')) return
    const load = new AbortController()
    const check = () => void getJsonResult(internalInterviewRoot + '/meetings/' + id + '/host', { canEnd: false, manageHosts: false },
      { toast: false, loader: false, timeoutMs: 8000, signal: load.signal }).then(result => {
      if (load.signal.aborted) return
      setHost(result.ok && result.data.canEnd)
      setCanAssign(result.ok && result.data.manageHosts)
      if (!result.ok || !result.data.canEnd) setPrompt(undefined)
    })
    check()
    const timer = window.setInterval(check, 10000)
    return () => { clearInterval(timer); load.abort() }
  }, [id, meeting, ended, roleCheck])
  useEffect(() => {
    const load = new AbortController()
    const timeout = window.setTimeout(() => load.abort(new DOMException('Checking the meeting took too long. Please retry.', 'TimeoutError')), 15000)
    void request<Meeting>(id, ticket, load.signal).then(setMeeting)
      .catch(e => {
        if (e instanceof MeetingEnded) finish()
        else if (!load.signal.aborted || load.signal.reason?.name === 'TimeoutError') setError(e instanceof Error ? e.message : 'Unable to check meeting.')
      })
      .finally(() => clearTimeout(timeout))
    return () => { clearTimeout(timeout); load.abort(); joining.current?.abort() }
  }, [id, ticket, retry])
  useEffect(() => {
    if (ended || !meeting) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    // Also catches a host close in the lobby or a proxy masking the WebSocket close code.
    const load = new AbortController()
    const check = () => void request<Meeting>(id, ticket, AbortSignal.any([load.signal, AbortSignal.timeout(9000)]))
      .catch(e => { if (e instanceof MeetingEnded && !load.signal.aborted) finish() })
    if (disconnected) check()
    const poll = window.setInterval(check, 15000)
    return () => { clearInterval(poll); clearInterval(timer); load.abort() }
  }, [id, ticket, meeting, ended, disconnected])
  const mediaEvent = (kind: string) => {
    if (kind !== 'media-connected' && !(kind === 'reconnected' && grant?.transport !== 'frevmeet')) return
    void fetch(apiUrl(publicMeeting(id) + '/connected'), {
      method: 'POST', headers: { 'X-Interview-Token': ticket }, credentials: 'omit', referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(10000),
    }).then(response => { if (response.status === 410) finish() }).catch(() => { /* Worker checks presence independently. */ })
  }
  const getGrant = async (signal: AbortSignal, seat?: string | null) => {
    try { return await request<InterviewMediaGrant>(id, ticket, signal, name.trim(), seat) }
    catch (e) { if (e instanceof MeetingEnded) finish(); throw e }
  }
  const join = async () => {
    if (busy || !name.trim()) return
    setBusy(true)
    setError('')
    setGrant(undefined)
    setDisconnected(false)
    const attempt = new AbortController()
    joining.current = attempt
    const timeout = window.setTimeout(() => attempt.abort(), 20000)
    try { setGrant(await getGrant(attempt.signal)) }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not join. Please try again.') }
    finally { clearTimeout(timeout); setBusy(false) }
  }
  const early = meeting && Date.parse(meeting.start) > now
  const inCall = grant && !disconnected && !ended
  const manage = canAssign && meeting ? <RoomHosts id={meeting.id} onChanged={() => setRoleCheck(current => current + 1)}/> : null
  return <main className={'internal-interview-page iv-meet fm-shell' + (inCall ? ' iv-in-call' : '')}>
    {!inCall && <header className="iv-header"><div className="iv-brand"><WorkspaceIcon icon="calendar"/><span>FrevMeet</span></div>
      <span>Test meeting · Room {id}</span></header>}
    {!ended && error && <div className="fm-alert" role="alert">{error}
      {!meeting && <button onClick={() => { setError(''); setRetry(value => value + 1) }}>Retry</button>}</div>}
    {!ended && prompt && host && meeting && <EndTestMeetingPrompt meeting={meeting} close={() => setPrompt(undefined)}
      leave={prompt === 'leave' ? leave : undefined} ended={finish}/>}
    {ended ? <div className="fm-finish" role="status"><WorkspaceIcon icon="calendar"/><h1>This meeting has ended</h1>
        <p>{meeting?.title}</p>
        {closed === 'closing' && <p>The invite is closed. The server is retrying disconnection.</p>}
        {host && <a className="fm-action" href="/recruitment/interviews">Back to interviews</a>}</div>
    : inCall && grant ? <InterviewMediaRoom grant={grant} devices={devices} onDevicesChange={setDevices}
        label={meeting?.title} renew={() => getGrant(AbortSignal.timeout(12000), grant.transport === 'frevmeet' ? grant.resumeSeat : undefined)}
        onLeave={host ? () => setPrompt('leave') : leave} onEvent={mediaEvent}
        onEnd={host ? () => setPrompt('end') : undefined}
        details={manage}
        onDisconnected={() => { setDisconnected(true); setDevices(off) }} onVoicePublisher={() => {}} onError={setError} />
    : meeting ? <section className="iv-lobby">
        <InterviewDevicePreflight preferences={devices} onChange={setDevices} name={name.trim() || 'You'} />
        <form className="iv-welcome fm-welcome" onSubmit={e => { e.preventDefault(); if (!early) void join() }}>
          <small>{host ? 'Meeting host · ' : ''}{disconnected ? 'Connection lost' : 'Before you join'}</small>
          <h1>{meeting.title}</h1>
          <p>{new Date(meeting.start).toLocaleString()} – {new Date(meeting.end).toLocaleTimeString()} · local time</p>
          <label>Display name<input autoComplete="name" placeholder="Your display name" maxLength={50} value={name} disabled={busy} onChange={e => setName(e.target.value)} /></label>
          <button className="fm-primary" disabled={busy || !name.trim() || !!early}>
            {busy ? 'Joining…' : early ? 'Waiting for start time' : disconnected ? 'Rejoin meeting' : 'Join meeting'}
          </button>
          {host && <button type="button" className="fm-action test-meeting-end" disabled={busy} onClick={() => setPrompt('end')}>End for everyone</button>}
          {manage}
          <p>Anyone with this link can join. The meeting closes two minutes after the last person leaves, or at the scheduled end.</p>
        </form>
      </section> : !error && <div className="fm-finish" role="status">Opening FrevMeet…</div>}
  </main>
}
