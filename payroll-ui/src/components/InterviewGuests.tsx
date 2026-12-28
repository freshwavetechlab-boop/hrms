import { useState, type RefObject } from 'react'
import { Alert, Button, Input, Modal, Tag, message } from 'antd'
import { LinkOutlined, TeamOutlined } from '@ant-design/icons'
import { useGuestLobby } from '../services/interviewGuests'
import './InterviewGuests.css'

type Props = { parent: RefObject<HTMLElement | null>; names?: Record<number, string> }
const requestCode = (identity: string) => identity.slice(6, 12).toUpperCase()

export function InterviewHostControls({ id, ...props }: Props & { id: number }) {
  const access = useGuestLobby(id)
  return <GuestControls {...props} access={access} />
}

export function GuestControls({ access, names, parent }: Props & { access: ReturnType<typeof useGuestLobby> }) {
  const [open, setOpen] = useState(false)
  const [manual, setManual] = useState('')
  const { lobby, busy, error, run, clearError } = access
  if (!lobby?.host) return null
  const pending = lobby.pending ?? []
  const first = pending[0]
  const roles = [
    ...(lobby.panel ?? []).map(p => ({ ...p, name: names?.[p.id] || 'Panel member #' + p.id, role: 'Panel' })),
    ...(lobby.guests ?? []).map(g => ({ ...g, role: 'Guest' })),
  ]
  const copy = async () => {
    const result = await run({ action: 'link' })
    if (!result?.link) return
    try {
      await navigator.clipboard.writeText(result.link)
      void message.success('Guest link copied. Each guest needs admission.')
    } catch { setManual(result.link); setOpen(true) }
  }
  const controls = (target: string) => <>
    <Button danger disabled={busy} onClick={() => void run({ action: 'reject', target })}>Reject</Button>
    <Button type="primary" disabled={!lobby.ready || busy} title={lobby.ready ? 'Admit guest' : 'Start the interview first'}
      onClick={() => void run({ action: 'admit', target })}>Admit</Button>
  </>
  const invite = <Button shape="round" aria-label="Copy guest link" disabled={busy} icon={<LinkOutlined />} onClick={() => void copy()}>Copy guest link</Button>
  const alert = error && <Alert type="warning" showIcon message={error} closable onClose={clearError} />
  return <div className="iv-guests">
    <div className="iv-guests-bar">
      <Tag color="blue">{lobby.owner ? 'Host' : 'Co-host'}</Tag>
      {invite}
      <Button shape="round" icon={<TeamOutlined />} onClick={() => setOpen(true)}>Guests{pending.length ? ' · ' + pending.length + ' waiting' : ''}</Button>
    </div>
    {first && !open && <div className="iv-guest-knock" role="status">
      <span><b>{first.name}</b> · {requestCode(first.identity)} wants to join{!lobby.ready && ' · Start the interview to admit guests'}</span>
      {controls(first.identity)}
    </div>}
    {!open && alert}
    <Modal title="Interview guests" rootClassName="iv-dialog" open={open} getContainer={() => parent.current || document.body}
      footer={null} onCancel={() => { setOpen(false); setManual('') }} width={530}>
      <div className="iv-guest-sheet">
        <div>{invite}</div>
        {manual && <Input readOnly aria-label="Guest link" value={manual} onFocus={e => e.target.select()} />}
        <p>Anyone with the link can ask to join. Guest names are self-reported. Check who is waiting before admitting them.</p>
        {alert}
        <section><h4>Waiting · {pending.length}</h4>
          {!lobby.ready && <p>Admit the candidate and start the interview first.</p>}
          {pending.map(g => <div key={g.identity} className="iv-guest-row"><b>{g.name}<small>Request code · {requestCode(g.identity)}</small></b>{controls(g.identity)}</div>)}
        </section>
        {lobby.owner && <section><h4>Co-hosts</h4>
          <p>Panel members and admitted guests can help admit or reject other guests. Their HR permissions stay the same.</p>
          {!roles.length && <p>No other panel members or admitted guests yet.</p>}
          {roles.map(g => <div key={g.identity} className="iv-guest-row">
            <b>{g.name}<small>{g.role}{g.role === 'Guest' && ' · ' + requestCode(g.identity)}{g.coHost && ' · Co-host'}</small></b>
            <Button disabled={busy} danger={g.coHost} onClick={() => void run({ action: g.coHost ? 'demote' : 'promote', target: g.identity })}>
              {g.coHost ? 'Remove co-host' : 'Make co-host'}
            </Button>
          </div>)}
        </section>}
      </div>
    </Modal>
  </div>
}
