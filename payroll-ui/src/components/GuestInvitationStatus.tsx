import { useState } from 'react'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import { CallIcon } from './InterviewControls'
import './InterviewGuests.css'

export function GuestHeader() {
  return <header className="iv-header iv-guest-header">
    <div className="iv-brand"><i aria-hidden="true"><CallIcon icon="camera" /></i><span>FrevMeet</span></div>
  </header>
}

const states = {
  incomplete: { icon: 'mailSearch', title: 'Incomplete guest link', text: 'Open the full invitation from the host, including the part after the # sign.' },
  closed: { icon: 'calendar', title: 'Guest link unavailable', text: 'This invitation is no longer valid. Ask the host for a new guest link.' },
  ended: { icon: 'calendar', title: 'This interview has ended', text: 'The scheduled time is over. Contact the host if you need another interview.' },
  left: { icon: 'handset', title: 'You left the interview', text: 'If the meeting is still open, you can return to the lobby and ask to join again.' },
  rejected: { icon: 'shield', title: 'Your request was declined', text: 'Contact the host if you think you should have access to this interview.' },
  expired: { icon: 'history', title: 'Your request timed out', text: 'The host didn’t respond in time. You can return to the lobby to send a new request.' },
  loading: { icon: 'mailRead', title: 'Opening guest lobby…', text: 'Checking your invitation.' },
  retrying: { icon: 'mailRefresh', title: 'Reconnecting to the lobby', text: 'Check your connection. FrevMeet will try again automatically.' },
} as const

const request = 'Hi, I couldn’t open the guest invitation. Could you send me a new FrevMeet link?'

export default function GuestInvitationStatus({ state, reason }: { state: keyof typeof states; reason?: string }) {
  const { icon, title, text } = states[state]
  const [copy, setCopy] = useState<'ready' | 'copied' | 'manual'>('ready')
  const copyRequest = async () => {
    try { await navigator.clipboard.writeText(request); setCopy('copied') }
    catch { setCopy('manual') }
  }
  return <main className="internal-interview-page iv-meet fm-shell">
    <GuestHeader />
    <div className="iv-guest-outcome">
      <section className="iv-guest-result" aria-labelledby="guest-status-title" aria-live="polite">
        <div className="iv-guest-art" aria-hidden="true"><WorkspaceIcon icon={icon}/></div>
        <h1 id="guest-status-title">{title}</h1>
        <p>{state === 'closed' && reason ? reason : text}</p>
        {(state === 'incomplete' || state === 'closed') && (copy === 'manual'
          ? <label>Copy this message to your host<textarea readOnly value={request} onFocus={event => event.target.select()} /></label>
          : <button type="button" className="fm-primary" onClick={copyRequest}>
            <CallIcon icon="chat" />{copy === 'copied' ? 'Message copied' : 'Copy request for host'}
          </button>)}
        {(state === 'expired' || state === 'left') && <button type="button" className="fm-primary" onClick={() => window.location.reload()}>
          Return to lobby
        </button>}
      </section>
    </div>
  </main>
}
