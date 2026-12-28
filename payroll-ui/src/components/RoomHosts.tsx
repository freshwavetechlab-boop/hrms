import { useState } from 'react'
import { getJsonResult, postJson } from '../services/apiClient'
import { internalInterviewRoot } from '../services/internalInterviewService'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import MeetingPrompt from './MeetingPrompt'

type Admin = { id: number; displayName: string; self: boolean; assigned: boolean }
type Directory = { revision: number; admins: Admin[] }

export default function RoomHosts({ id, onChanged }: { id: number; onChanged?: () => void }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [directory, setDirectory] = useState<Directory | null>(null)
  const [error, setError] = useState('')
  const [choice, setChoice] = useState<Admin>()
  const update = async (admin?: Admin) => {
    if (busy) return
    setOpen(true)
    setBusy(true)
    setError('')
    if (!admin) setDirectory(null)
    const url = internalInterviewRoot + '/room-hosts/' + id
    const options = { loader: false, toast: false as const }
    try {
      const result = admin
        ? await postJson(url, { userId: admin.id, assign: !admin.assigned, revision: directory?.revision }, null as Directory | null, options)
        : await getJsonResult(url, null as Directory | null, options)
      if (!result.ok || !result.data) return setError(result.error || 'Unable to check room hosts.')
      setDirectory(result.data)
      if (admin) onChanged?.()
    } finally {
      setChoice(undefined)
      setBusy(false)
    }
  }
  const close = () => { setOpen(false); setChoice(undefined) }
  return <>
    <button type="button" className="fm-action" disabled={busy} onClick={() => void update()}>Manage hosts</button>
    {open && <MeetingPrompt title="Manage hosts" busy={busy} close={close} icon="shield">
      <strong>Room {id} · System administrators</strong>
      <p>The creator stays host. Added hosts can end this room for everyone. Other meetings and portal permissions stay unchanged.</p>
      {error && <div role="alert" className="fm-alert">{error}</div>}
      {busy && <p role="status">Updating hosts…</p>}
      {directory && !choice && <div className="fm-admin-list">
        {!directory.admins.length && <p>No additional system administrators available for this client.</p>}
        {directory.admins.map(admin => <div key={admin.id}>
          <WorkspaceIcon icon="employeeId"/>
          <span>{admin.displayName || 'Administrator'} {admin.self && '(You)'}<small>#{admin.id} · {admin.assigned ? 'Host' : 'Not a host'}</small></span>
          <button type="button" className={admin.assigned ? 'fm-action' : 'fm-primary'} disabled={busy} onClick={() => setChoice(admin)}>
            {admin.assigned ? 'Remove host' : 'Make host'}
          </button>
        </div>)}
      </div>}
      {choice && <p><strong>{choice.assigned ? 'Remove host access for' : 'Make this person a host'} — {choice.displayName} (#{choice.id})?</strong></p>}
      <footer>
        <button type="button" className="fm-action" disabled={busy} onClick={() => choice ? setChoice(undefined) : close()}>{choice ? 'Cancel' : 'Done'}</button>
        {choice && <button type="button" className={choice.assigned ? 'fm-danger' : 'fm-primary'} disabled={busy}
          onClick={() => void update(choice)}>{choice.assigned ? 'Remove host' : 'Confirm host'}</button>}
      </footer>
    </MeetingPrompt>}
  </>
}
