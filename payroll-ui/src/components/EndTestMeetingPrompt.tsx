import { useState } from 'react'
import { postEmpty } from '../services/apiClient'
import { internalInterviewRoot } from '../services/internalInterviewService'
import MeetingPrompt from './MeetingPrompt'

type Props = {
  meeting: { id: number; title: string }
  close: () => void
  leave?: () => void
  ended: (closed: boolean) => void
}

export default function EndTestMeetingPrompt({ meeting, close, leave, ended }: Props) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const end = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const result = await postEmpty(internalInterviewRoot + '/meetings/' + meeting.id + '/end',
        null as { closed: boolean } | null, { loader: false, toast: false })
      if (result.ok && result.data) ended(result.data.closed)
      else setError(result.error || 'Could not confirm that the meeting ended. Please try again.')
    } finally { setBusy(false) }
  }
  return <MeetingPrompt title={leave ? 'Leave this meeting?' : 'End for everyone?'} close={close} busy={busy}>
    <strong>{meeting.title} · Room {meeting.id}</strong>
    {leave && <p>Just leave keeps the call open for others. The meeting ends after two minutes with no one in the room.</p>}
    <p>Ending the meeting disconnects everyone and permanently closes the invite link.</p>
    {error && <div className="fm-alert" role="alert">{error}</div>}
    <footer>
      <button className="fm-action" disabled={busy} onClick={close}>Cancel</button>
      {leave && <button className="fm-primary" disabled={busy} onClick={leave}>Just leave</button>}
      <button className="fm-danger" disabled={busy} onClick={() => void end()}>{busy ? 'Ending…' : 'End for everyone'}</button>
    </footer>
  </MeetingPrompt>
}
