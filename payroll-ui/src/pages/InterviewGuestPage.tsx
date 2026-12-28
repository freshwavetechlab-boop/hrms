import { useEffect, useRef, useState } from 'react'
import { useLocation, useParams } from 'react-router-dom'
import { WorkspaceTheme, WorkspaceIcon } from '../theme/WorkspaceTheme'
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
  if (!invite || !Number.isSafeInteger(id) || id <= 0) return <div className="fm-alert" role="alert">Open the full guest link from the host.</div>
  return <WorkspaceTheme windows><InterviewGuest key={id + hash} id={id} invite={invite} /></WorkspaceTheme>
}

function InterviewGuest({ id, invite }: { id: number; invite: string }) {
  const access = useGuestLobby(id, invite)
  const { lobby, busy, run, error, closed } = access
  const [name, setName] = useState('')
  const [consent, setConsent] = useState(false)
  const [devices, setDevices] = useState(off)
  const [grant, setGrant] = useState<InterviewMediaGrant>()
  const [issue, setIssue] = useState('')
  const [autoJoin, setAutoJoin] = useState(false)
  const [expired, setExpired] = useState(false)
  const parent = useRef<HTMLElement>(null)
  const leave = () => {
    setDevices(off); setGrant(undefined); setAutoJoin(false)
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
    if (!autoJoin || !admitted || busy || expired) return
    setAutoJoin(false)
    setIssue('')
    void run({ action: 'join' }).then(result => setGrant(result?.grant))
  }, [admitted, autoJoin, busy, run, expired])
  const joined = !!grant && admitted && !expired && !closed
  const waiting = lobby?.state === 'waiting'
  const finished = expired || closed || lobby?.state === 'left' || lobby?.state === 'rejected' || lobby?.state === 'expired'
  const heading = closed || expired ? 'This invitation is closed' : !lobby ? 'Opening guest lobby…'
    : waiting ? 'Waiting for the host' : lobby.state === 'rejected' ? 'Your request was declined'
    : lobby.state === 'expired' ? 'Your request timed out' : lobby.state === 'left' ? 'You left the interview'
    : admitted ? 'You’re admitted' : 'Join as a guest'
  return <main ref={parent} className={'internal-interview-page iv-meet fm-shell' + (joined ? ' iv-in-call' : '')}>
    {!joined && <header className="iv-header"><div className="iv-brand"><WorkspaceIcon icon="calendar"/><span>FrevMeet</span></div></header>}
    {joined && <GuestControls access={access} parent={parent} />}
    <div className="iv-notices">
      {error && !lobby?.host && <div role="alert" className="fm-alert">{error}</div>}
      {issue && <div role="alert" className="fm-alert">{issue} <button className="fm-action" onClick={() => setIssue('')}>Dismiss</button></div>}
    </div>
    {joined ? <InterviewMediaRoom grant={grant} renew={async () => (await run({ action: 'join' }))?.grant} devices={devices} onDevicesChange={setDevices} onError={setIssue}
      onEvent={() => {}} onLeave={leave} onVoicePublisher={() => {}} label={'Guest · Room ' + id}
      recording={lobby.recording} onDisconnected={() => { setDevices(off); setGrant(undefined) }} />
      : finished || !lobby ? <section className="iv-guest-result"><WorkspaceIcon icon="shield" /><h1>{heading}</h1>
          {!expired && !closed && <p>Reopen the original guest link to send a new request.</p>}</section>
      : <section className="iv-lobby">
        <InterviewDevicePreflight preferences={devices} onChange={setDevices} locked={!consent} name={name.trim() || 'Guest'} />
        <div className="iv-welcome">
          <div className="iv-meeting-title">Interview · Room {id}</div>
          <h1>{heading}</h1>
          {lobby.state === 'new' ? <form className="iv-guest-form" onSubmit={async event => {
            event.preventDefault()
            if (busy || !name.trim() || !consent) return
            const result = await run({ action: 'ask', name: name.trim(), consent })
            if (result?.receipt) setAutoJoin(true)
          }}>
            <label>Your display name<input value={name} maxLength={50} placeholder="Enter your name" onChange={e => setName(e.target.value)} /></label>
            <label><input type="checkbox" checked={consent} onChange={e => { setConsent(e.target.checked); if (!e.target.checked) setDevices(off) }} />
              I agree to share my name with the host and join when admitted.{lobby.recording ? ' I consent to this interview being recorded.' : ' Recording is off.'}
            </label>
            <button type="submit" className="fm-primary" disabled={busy || !consent || !name.trim()}>{busy ? 'Requesting…' : 'Ask to join'}</button>
          </form> : <>
            <p>{name} · {lobby.recording ? 'Recording enabled' : 'Recording off'}</p>
            {lobby.requestCode && <p>Request code · <strong>{lobby.requestCode}</strong></p>}
            {waiting && <p>Stay here. You’ll join automatically when a host admits you.</p>}
            <div className="iv-entry-actions">
              {admitted && <button className="fm-primary" disabled={busy} onClick={() => setAutoJoin(true)}>Rejoin meeting</button>}
              <button className="fm-action" disabled={busy} onClick={leave}>{waiting ? 'Cancel request' : 'Leave'}</button>
            </div>
          </>}
        </div>
      </section>}
  </main>
}
