import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import '../FrevMeet.css'
import EndTestMeetingPrompt from '../EndTestMeetingPrompt'
import RoomHosts from '../RoomHosts'
import { getJsonResult, postJson } from '../../services/apiClient'
import { internalInterviewRoot } from '../../services/internalInterviewService'
import { WorkspaceIcon } from '../../theme/WorkspaceTheme'
import './TestMeetingScheduler.css'

const endpoint = internalInterviewRoot + '/meetings'
type Room = { meeting: { id: number; title: string; start: string; end: string }; delivery: string; link: string; error?: string }
type Preview = { employeeCode: string; fullName: string; workEmail: string; meetings: Room[] }
const clock = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })

export default function TestMeetingScheduler({ clientId }: { clientId: number }) {
  const [open, setOpen] = useState(false)
  return <>
    <button className="fm-action" onClick={() => setOpen(true)}><WorkspaceIcon icon="calendar"/> Test meetings</button>
    {open && <MeetingDialog clientId={clientId} close={() => setOpen(false)} />}
  </>
}

function MeetingDialog({ clientId, close }: { clientId: number; close: () => void }) {
  const [code, setCode] = useState('')
  const [preview, setPreview] = useState<Preview>()
  const [title, setTitle] = useState('')
  const [start, setStart] = useState('')
  const [minutes, setMinutes] = useState(30)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [ending, setEnding] = useState<Room['meeting']>()
  const lookup = async () => {
    if (!code.trim() || busy) return
    setNotice('')
    setBusy(true)
    setError('')
    setPreview(undefined)
    try {
      const query = new URLSearchParams({ clientId: String(clientId), employeeCode: code.trim() })
      const result = await getJsonResult(endpoint + '?' + query, null as Preview | null, { loader: false, toast: false })
      if (!result.ok || !result.data) return setError(result.error || 'Unable to check this employee.')
      setPreview(result.data)
    } finally { setBusy(false) }
  }
  const send = async () => {
    if (!preview || !title.trim() || busy) return
    setNotice('')
    setBusy(true)
    setError('')
    try {
      const result = await postJson(endpoint, { clientId, employeeCode: preview.employeeCode, expectedEmail: preview.workEmail,
        title: title.trim(), minutes, start: start ? new Date(start).toISOString() : null }, null as Room | null,
        { toast: false, loader: false, timeoutMs: 60000 })
      if (!result.ok || !result.data) return setError((result.error || 'Unable to confirm delivery.') + ' Check the employee again before retrying.')
      const room = result.data
      setPreview({ ...preview, meetings: [room, ...preview.meetings] })
      setTitle('')
      if (room.delivery === 'Sent') setNotice('Invite sent to ' + preview.workEmail)
      else setError(room.error || 'Room created. Email delivery was not confirmed.')
    } finally { setBusy(false) }
  }
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return createPortal(<dialog className="fm-schedule" ref={ref} aria-label="FrevMeet · Test meetings"
    onCancel={e => { e.preventDefault(); if (!busy) close() }}>
    <header><WorkspaceIcon icon="calendar"/><div><strong>FrevMeet</strong><small>Test meetings</small></div>
      <button className="fm-action" disabled={busy} onClick={close} aria-label="Close">×</button></header>
    <div className="test-meeting-form">
      <form className="fm-search" onSubmit={e => { e.preventDefault(); void lookup() }}>
        <label>Employee code<input autoFocus disabled={busy} value={code} maxLength={100}
          onChange={e => { setCode(e.target.value); setPreview(undefined); setError(''); setNotice('') }} /></label>
        <button className="fm-action" disabled={busy || !code.trim()}>Check employee</button>
      </form>
      {error && <div role="alert" className="fm-alert">{error}</div>}
      {preview && <>
        <div className="test-meeting-recipient"><strong>{preview.fullName} · {preview.employeeCode}</strong>
          <span>Only recipient · {preview.workEmail}</span></div>
        <label>Meeting title<input placeholder="e.g. Audio test A" maxLength={70} value={title}
          disabled={busy} onChange={e => setTitle(e.target.value)} /></label>
        <div className="test-meeting-time">
          <label>Start · leave blank for now<input aria-label="Meeting start" type="datetime-local" value={start} disabled={busy}
            onChange={e => setStart(e.target.value)} /></label>
          <label>Duration<select aria-label="Meeting duration" disabled={busy} value={minutes} onChange={e => setMinutes(Number(e.target.value))}>
            {[15, 30, 45, 60, 90, 120].map(value => <option key={value} value={value}>{value} min</option>)}</select></label>
        </div>
        <small>Start now or within two hours. Up to 12 people can join with the guest link. After the last person leaves, the room closes in two minutes.</small>
        {preview.meetings.length > 0 && <section><strong>Your open meetings</strong>
          {preview.meetings.map(({ meeting, link, delivery }) => <div className="test-meeting-entry" key={meeting.id}>
            <div><strong>{meeting.title}</strong> · Email {delivery}<small>{clock(meeting.start)} – {clock(meeting.end)}</small></div>
            <div className="test-meeting-options">
              <button className="fm-action" disabled={busy} onClick={() => void navigator.clipboard.writeText(link)
                .then(() => setNotice('Guest link copied'), () => setError('Could not copy the guest link.'))}>Copy guest link</button>
              {/* This tab owns the admin session. The URL itself grants guest access only. */}
              <a className="fm-action" href={link}>Join as host</a>
              <RoomHosts id={meeting.id}/>
              <button className="fm-action test-meeting-end" disabled={busy} onClick={() => setEnding(meeting)}>End for everyone</button>
            </div>
          </div>)}</section>}
      </>}
    </div>
    <footer>{notice && <small role="status">{notice}</small>}<button className="fm-action" disabled={busy} onClick={close}>Cancel</button>
      <button className="fm-primary" disabled={busy || !preview || !title.trim()} onClick={() => void send()}>
        {busy && preview ? 'Sending…' : 'Schedule & send invite'}
      </button></footer>
    {ending && <EndTestMeetingPrompt meeting={ending} close={() => setEnding(undefined)} ended={closed => {
      setPreview(current => current && { ...current, meetings: current.meetings.filter(item => item.meeting.id !== ending.id) })
      setError('')
      setNotice(closed ? 'Meeting ended for everyone.' : 'Invite closed. The server is retrying disconnection.')
      setEnding(undefined)
    }}/>}
  </dialog>, document.body)
}
