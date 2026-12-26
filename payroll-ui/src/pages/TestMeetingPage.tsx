import { useEffect, useRef, useState } from 'react'
import { useLocation, useParams } from 'react-router-dom'
import { Alert, Button, Card, Input, Space, Tag } from 'antd'
import { VideoCameraOutlined } from '@ant-design/icons'
import InterviewMediaRoom from '../components/InterviewMediaRoom'
import { apiUrl } from '../services/apiClient'
import { defaultInterviewDevices } from '../services/interviewDeviceCheck'
import type { InterviewMediaGrant } from '../types/internalInterviews'
import './InternalInterviewPage.css'

type Meeting = { id: number; title: string; start: string; end: string }
const off = { ...defaultInterviewDevices, cameraEnabled: false, microphoneEnabled: false }

async function request<T>(id: string, ticket: string, signal: AbortSignal, name?: string): Promise<T> {
  if (!ticket || !/^\d+$/.test(id)) throw new Error('Open the full meeting link from your invite.')
  const url = '/api/public/internal-interviews/meetings/' + id + (name ? '/join' : '')
  const response = await fetch(apiUrl(url), {
    headers: { 'Content-Type': 'application/json', 'X-Interview-Token': ticket }, method: name ? 'POST' : 'GET',
    credentials: 'omit', referrerPolicy: 'no-referrer', signal, cache: 'no-store', body: name ? JSON.stringify({ name }) : undefined,
  })
  const data = await response.json().catch(() => null)
  if (!response.ok || !data) throw new Error(data?.error || 'Unable to open the meeting. Check your link and connection.')
  return data
}

export default function TestMeetingPage() {
  const { id = '' } = useParams()
  const { hash } = useLocation()
  const ticket = new URLSearchParams(hash.slice(1)).get('access') || ''
  return <MeetingLobby key={id + ticket} id={id} ticket={ticket} />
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
    setDevices(off)
    const attempt = new AbortController()
    joining.current = attempt
    const timeout = window.setTimeout(() => attempt.abort(), 20000)
    try { setGrant(await request<InterviewMediaGrant>(id, ticket, attempt.signal, name.trim())) }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not join. Please try again.') }
    finally { clearTimeout(timeout); setBusy(false) }
  }
  const early = meeting && Date.parse(meeting.start) > now
  const ended = meeting && Date.parse(meeting.end) <= now
  return <main className="internal-interview-page">
    <header><div><Tag color="blue">FrevOne · Test meeting</Tag><h1>{meeting?.title || 'Join meeting'}</h1>
      {meeting && <span>{new Date(meeting.start).toLocaleString()} – {new Date(meeting.end).toLocaleTimeString()} · local time</span>}
    </div></header>
    {error && <Alert type="error" showIcon message={error} action={!meeting ?
      <Button onClick={() => { setError(''); setRetry(value => value + 1) }}>Retry</Button> : undefined} />}
    {ended ? <Alert type="info" message="This meeting has ended." /> : meeting && (!grant || disconnected) ?
      <Card style={{ maxWidth: 560, margin: '5vh auto' }} title={disconnected ? 'Connection lost' : 'Before you join'}>
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <span>Anyone with this link can join. Use a recognizable name. Your camera and microphone start off.</span>
          <Input aria-label="Display name" placeholder="Your display name" maxLength={50} value={name} onChange={e => setName(e.target.value)} />
          <Button type="primary" loading={busy} icon={<VideoCameraOutlined />} disabled={!name.trim() || !!early} onClick={() => void join()}>
            {early ? 'Waiting for start time' : disconnected ? 'Rejoin meeting' : 'Join meeting'}
          </Button>
        </Space>
      </Card> : grant && <InterviewMediaRoom grant={grant} devices={devices} onDevicesChange={setDevices}
        onLeave={() => { setGrant(undefined); setDisconnected(false); setError('') }} onEvent={() => {}}
        onDisconnected={() => setDisconnected(true)} onVoicePublisher={() => {}} onError={setError} />}
  </main>
}
