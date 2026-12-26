import { useState } from 'react'
import { Alert, Button, Input, Modal, Select, Space, Tag, message } from 'antd'
import { CopyOutlined, SendOutlined, VideoCameraOutlined } from '@ant-design/icons'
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
    <Button icon={<WorkspaceIcon icon="calendar"><VideoCameraOutlined /></WorkspaceIcon>} onClick={() => setOpen(true)}>Test meetings</Button>
    {open && <MeetingDialog clientId={clientId} close={() => setOpen(false)} />}
  </>
}

function MeetingDialog({ clientId, close }: { clientId: number; close: () => void }) {
  const [code, setCode] = useState('')
  const [preview, setPreview] = useState<Preview>()
  const [title, setTitle] = useState('')
  const [start, setStart] = useState('')
  const [minutes, setMinutes] = useState(60)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const lookup = async () => {
    if (!code.trim() || busy) return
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
      if (room.delivery === 'Sent') void message.success('Invite sent to ' + preview.workEmail)
      else setError(room.error || 'Room created. Email delivery was not confirmed.')
    } finally { setBusy(false) }
  }
  return <Modal open centered title="Test meetings · LiveKit" width={660} className="recruitment-q-modal"
    maskClosable={!busy} keyboard={!busy} closable={!busy} onCancel={close}
    footer={<Space wrap><Button onClick={close} disabled={busy}>Close</Button>
      <Button type="primary" icon={<SendOutlined />} loading={busy && !!preview} disabled={busy || !preview || !title.trim()} onClick={() => void send()}>
        Schedule &amp; send invite
      </Button></Space>}>
    <div className="test-meeting-form">
      <label>Employee code
        <Space.Compact block><Input aria-label="Employee code" autoFocus disabled={busy} value={code} maxLength={100}
          onChange={e => { setCode(e.target.value); setPreview(undefined); setError('') }} onPressEnter={() => void lookup()} />
          <Button loading={busy && !preview} disabled={busy || !code.trim()} onClick={() => void lookup()}>Check employee</Button>
        </Space.Compact>
      </label>
      {error && <Alert showIcon type="error" message={error} />}
      {preview && <>
        <div className="test-meeting-recipient"><strong>{preview.fullName} · {preview.employeeCode}</strong>
          <span>Only recipient · {preview.workEmail}</span></div>
        <label>Meeting title<Input aria-label="Meeting title" placeholder="e.g. Audio test A" maxLength={70} value={title}
          disabled={busy} onChange={e => setTitle(e.target.value)} /></label>
        <div className="test-meeting-time">
          <label>Start · local time<Input aria-label="Meeting start" type="datetime-local" value={start} disabled={busy}
            onChange={e => setStart(e.target.value)} /></label>
          <label>Duration<Select aria-label="Meeting duration" disabled={busy} value={minutes} onChange={setMinutes}
            options={[15, 30, 45, 60, 90, 120].map(value => ({ value, label: value + ' min' }))} /></label>
        </div>
        <small>Leave the start blank to begin now or choose a time within two hours. Use different titles for parallel rooms. Anyone with the link can join during the meeting, up to 12 people per room.</small>
        {preview.meetings.length > 0 && <section><strong>Your open meetings</strong>
          {preview.meetings.map(({ meeting, link, delivery }) => <div className="test-meeting-entry" key={meeting.id}>
            <div><strong>{meeting.title}</strong> <Tag color={delivery === 'Sent' ? 'green' : 'orange'}>Email · {delivery}</Tag>
              <small>{clock(meeting.start)} – {clock(meeting.end)}</small></div>
            <Space><Button icon={<CopyOutlined />} onClick={() => void navigator.clipboard.writeText(link)
              .then(() => message.success('Guest link copied'), () => message.error('Could not copy the guest link.'))}>Copy link</Button>
              <Button type="primary" href={link} target="_blank" rel="noopener noreferrer">Join</Button></Space>
          </div>)}</section>}
      </>}
    </div>
  </Modal>
}
