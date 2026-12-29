import { useEffect, useRef, useState } from 'react'
import { useLocation, useParams } from 'react-router-dom'
import { WorkspaceTheme } from '../theme/WorkspaceTheme'
import GuestInvitationStatus, { GuestHeader } from '../components/GuestInvitationStatus'
import { useGuestLobby } from '../services/interviewGuests'
import { defaultInterviewDevices } from '../services/interviewDeviceCheck'
import type { InterviewMediaGrant } from '../types/internalInterviews'
import InterviewMediaRoom from '../components/InterviewMediaRoom'
import InterviewDevicePreflight from '../components/InterviewDeviceCheck'
import { GuestControls } from '../components/InterviewGuests'
import './InternalInterviewPage.css'

const off = { ...defaultInterviewDevices, microphoneEnabled: false, cameraEnabled: false }

export default function InterviewGuestPage() {
  const { hash } = useLocation()
  const id = Number(useParams().id)
  const invite = new URLSearchParams(hash.slice(1)).get('access')
  return <WorkspaceTheme windows>{!invite || !Number.isSafeInteger(id) || id <= 0
    ? <GuestInvitationStatus state="incomplete" />
    : <InterviewGuest key={id + hash} id={id} invite={invite} />}</WorkspaceTheme>
}

function InterviewGuest({ id, invite }: { id: number; invite: string }) {
  const access = useGuestLobby(id, invite)
  const { lobby, busy, run, error, closed } = access
  const [name, setName] = useState('')
  const [consent, setConsent] = useState(false)
  const [devices, setDevices] = useState(off)
  const [grant, setGrant] = useState<InterviewMediaGrant>()
  const [issue, setIssue] = useState('')
  const autoJoin = useRef(false)
  const [expired, setExpired] = useState(false)
  const parent = useRef<HTMLElement>(null)
  const leave = () => {
    setDevices(off); setGrant(undefined); autoJoin.current = false
    void run({ action: 'leave' })
  }
  useEffect(() => {
    if (!lobby?.end) return
    const remaining = Date.parse(lobby.end) - Date.now()
    if (remaining > 2147483647) return
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, remaining))
    return () => window.clearTimeout(timer)
  }, [lobby?.end])
  const admitted = lobby?.state === 'admitted' && lobby.ready
  useEffect(() => {
    if (!autoJoin.current || !admitted || busy || expired) return
    autoJoin.current = false
    void run({ action: 'join' }).then(result => setGrant(result?.grant))
  }, [admitted, busy, run, expired])
  if (expired) return <GuestInvitationStatus state="ended" />
  if (closed) return <GuestInvitationStatus state="closed" reason={error} />
  if (!lobby) return <GuestInvitationStatus state={error ? 'retrying' : 'loading'} />
  if (lobby.state === 'left' || lobby.state === 'rejected' || lobby.state === 'expired')
    return <GuestInvitationStatus state={lobby.state} />
  const joined = !!grant && admitted
  const waiting = lobby?.state === 'waiting'
  const heading = waiting ? 'Waiting for the host' : admitted ? 'You’re admitted' : 'Join as a guest'
  return <main ref={parent} className={'internal-interview-page iv-meet fm-shell' + (joined ? ' iv-in-call' : '')}>
    {!joined && <GuestHeader />}
    {joined && <GuestControls access={access} parent={parent} />}
    <div className="iv-notices">
      {error && !lobby?.host && <div role="alert" className="fm-alert">{error}</div>}
      {issue && <div role="alert" className="fm-alert">{issue} <button className="fm-action" onClick={() => setIssue('')}>Dismiss</button></div>}
    </div>
    {joined ? <InterviewMediaRoom grant={grant} renew={async () => (await run({ action: 'join' }))?.grant} devices={devices} onDevicesChange={setDevices} onError={setIssue}
      onEvent={() => {}} onLeave={leave} label={'Guest · Room ' + id}
      recording={lobby.recording} transcript={lobby.transcript} onDisconnected={() => { setDevices(off); setGrant(undefined) }} />
      : <section className="iv-lobby">
        <InterviewDevicePreflight key={consent ? 'ready' : 'locked'} preferences={devices} onChange={setDevices} locked={!consent} name={name.trim() || 'Guest'} />
        <div className="iv-welcome">
          <div className="iv-meeting-title">Interview · Room {id}</div>
          <h1>{heading}</h1>
          {lobby.state === 'new' ? <form className="iv-guest-form" onSubmit={async event => {
            event.preventDefault()
            if (busy || !name.trim() || !consent) return
            const result = await run({ action: 'ask', name: name.trim(), consent, roomTranscript: !!lobby.transcript && consent })
            if (result?.receipt) autoJoin.current = true
          }}>
            <label>Your display name<input value={name} maxLength={50} placeholder="Enter your name" onChange={e => setName(e.target.value)} /></label>
            <label><input type="checkbox" checked={consent} onChange={e => { setConsent(e.target.checked); if (!e.target.checked) setDevices(off) }} />
              I agree to share my name with the host and join when admitted.{lobby.recording ? ' I consent to recording this room’s audio, camera and shared screens.' : ' Recording is off.'}{lobby.transcript && ' I agree to room transcription for panel review.'}
            </label>
            <button type="submit" className="fm-primary" disabled={busy || !consent || !name.trim()}>{busy ? 'Requesting…' : 'Ask to join'}</button>
          </form> : <>
            <p>{name} · {lobby.recording ? 'Recording enabled' : 'Recording off'}{lobby.transcript && ' · Room transcript on'}</p>
            {lobby.requestCode && <p>Request code · <strong>{lobby.requestCode}</strong></p>}
            {waiting && <p>Stay here. You’ll join automatically when a host admits you.</p>}
            <div className="iv-entry-actions">
              {admitted && <button className="fm-primary" disabled={busy} onClick={() => {
                setIssue('')
                void run({ action: 'join' }).then(result => setGrant(result?.grant))
              }}>Rejoin meeting</button>}
              <button className="fm-action" disabled={busy} onClick={leave}>{waiting ? 'Cancel request' : 'Leave'}</button>
            </div>
          </>}
        </div>
      </section>}
  </main>
}
