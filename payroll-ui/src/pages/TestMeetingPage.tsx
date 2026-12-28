import { useEffect, useRef, useState } from 'react'
import { useLocation, useParams } from 'react-router-dom'
import { WorkspaceTheme, WorkspaceIcon } from '../theme/WorkspaceTheme'
import InterviewDevicePreflight from '../components/InterviewDeviceCheck'
import '../components/FrevMeet.css'
import InterviewMediaRoom from '../components/InterviewMediaRoom'
import { apiUrl } from '../services/apiClient'
import { defaultInterviewDevices } from '../services/interviewDeviceCheck'
import type { InterviewMediaGrant } from '../types/internalInterviews'
import './InternalInterviewPage.css'

type Meeting = { id: number; title: string; start: string; end: string }
const off = { ...defaultInterviewDevices, cameraEnabled: false, microphoneEnabled: false }

async function request<T>(id: string, ticket: string, signal: AbortSignal, name?: string, resumeSeat?: string | null): Promise<T> {
  if (!ticket || !/^\d+$/.test(id)) throw new Error('Open the full meeting link from your invite.')
  const url = '/api/public/internal-interviews/meetings/' + id + (name ? '/join' : '')
  const response = await fetch(apiUrl(url), {
    headers: { 'Content-Type': 'application/json', 'X-Interview-Token': ticket }, method: name ? 'POST' : 'GET',
    credentials: 'omit', referrerPolicy: 'no-referrer', signal, cache: 'no-store', body: name ? JSON.stringify({ name, resumeSeat }) : undefined,
  })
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
  const joining = useRef<AbortController | null>(null)
  useEffect(() => {
    const load = new AbortController()
    const timeout = window.setTimeout(() => load.abort(), 15000)
    void request<Meeting>(id, ticket, load.signal).then(setMeeting)
      .catch(e => setError(e instanceof Error ? e.message : 'Unable to check meeting.'))
      .finally(() => clearTimeout(timeout))
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => { clearInterval(timer); clearTimeout(timeout); load.abort(); joining.current?.abort() }
  }, [id, ticket, retry])
  const join = async () => {
    if (busy || !name.trim()) return
    setBusy(true)
    setError('')
    setGrant(undefined)
    setDisconnected(false)
    const attempt = new AbortController()
    joining.current = attempt
    const timeout = window.setTimeout(() => attempt.abort(), 20000)
    try { setGrant(await request<InterviewMediaGrant>(id, ticket, attempt.signal, name.trim())) }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not join. Please try again.') }
    finally { clearTimeout(timeout); setBusy(false) }
  }
  const early = meeting && Date.parse(meeting.start) > now
  const ended = meeting && Date.parse(meeting.end) <= now
  const inCall = grant && !disconnected && !ended
  return <main className={'internal-interview-page iv-meet fm-shell' + (inCall ? ' iv-in-call' : '')}>
    {!inCall && <header className="iv-header"><div className="iv-brand"><WorkspaceIcon icon="calendar"/><span>FrevMeet</span></div>
      <span>Test meeting · Room {id}</span></header>}
    {error && <div className="fm-alert" role="alert">{error}
      {!meeting && <button onClick={() => { setError(''); setRetry(value => value + 1) }}>Retry</button>}</div>}
    {ended ? <div className="fm-finish"><WorkspaceIcon icon="calendar"/><h1>This meeting has ended</h1><p>{meeting.title}</p></div>
    : inCall && grant ? <InterviewMediaRoom grant={grant} devices={devices} onDevicesChange={setDevices}
        label={meeting?.title} renew={() => request<InterviewMediaGrant>(id, ticket, AbortSignal.timeout(12000), name.trim(),
          grant.transport === 'frevmeet' ? grant.resumeSeat : undefined)}
        onLeave={() => { setGrant(undefined); setDisconnected(false); setError(''); setDevices(off) }} onEvent={() => {}}
        onDisconnected={() => { setDisconnected(true); setDevices(off) }} onVoicePublisher={() => {}} onError={setError} />
    : meeting ? <section className="iv-lobby">
        <InterviewDevicePreflight preferences={devices} onChange={setDevices} name={name.trim() || 'You'} />
        <form className="iv-welcome fm-welcome" onSubmit={e => { e.preventDefault(); if (!early) void join() }}>
          <small>{disconnected ? 'Connection lost' : 'Before you join'}</small>
          <h1>{meeting.title}</h1>
          <p>{new Date(meeting.start).toLocaleString()} – {new Date(meeting.end).toLocaleTimeString()} · local time</p>
          <label>Display name<input autoComplete="name" placeholder="Your display name" maxLength={50} value={name} disabled={busy} onChange={e => setName(e.target.value)} /></label>
          <button className="fm-primary" disabled={busy || !name.trim() || !!early}>
            {busy ? 'Joining…' : early ? 'Waiting for start time' : disconnected ? 'Rejoin meeting' : 'Join meeting'}
          </button>
          <p>Anyone with this link can join. Only the devices you switch on here will start when you join.</p>
        </form>
      </section> : !error && <div className="fm-finish" role="status">Opening FrevMeet…</div>}
  </main>
}
