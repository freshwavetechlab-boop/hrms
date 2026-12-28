import { useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { LinkOutlined, TeamOutlined } from '@ant-design/icons'
import type { useGuestLobby } from '../services/interviewGuests'
import RoomHosts from './RoomHosts'
import './InterviewGuests.css'

type Props = { id?: number; parent: RefObject<HTMLElement | null>; names?: Record<number, string> }
const requestCode = (identity: string) => identity.slice(6, 12).toUpperCase()

export function GuestControls({ id, access, names, parent }: Props & { access: ReturnType<typeof useGuestLobby> }) {
  const [open, setOpen] = useState(false)
  const [manual, setManual] = useState('')
  const { lobby, busy, error, run, clearError } = access
  const [copied, setCopied] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const host = !!lobby?.host
  useEffect(() => {
    if (!host || !open) return
    const sheet = dialog.current!
    sheet.showModal()
    return () => sheet.close()
  }, [host, open])
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 3500)
    return () => window.clearTimeout(timer)
  }, [copied])
  const manage = id && lobby?.manageHosts ? <RoomHosts id={id} onChanged={() => void run({ action: 'status' })}/> : null
  if (!lobby?.host) return manage && <div className="iv-guests"><div className="iv-guests-bar">{manage}</div></div>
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
      setManual('')
      setCopied(true)
    } catch { setManual(result.link); setOpen(true) }
  }
  const controls = (target: string) => <>
    <button className="fm-danger" disabled={busy} onClick={() => void run({ action: 'reject', target })}>Reject</button>
    <button className="fm-primary" disabled={!lobby.ready || busy} title={lobby.ready ? 'Admit guest' : 'Start the interview first'}
      onClick={() => void run({ action: 'admit', target })}>Admit</button>
  </>
  const invite = <button className="fm-action" aria-label="Copy guest link" disabled={busy} onClick={() => void copy()}><LinkOutlined /> {copied ? 'Link copied' : 'Copy guest link'}</button>
  const alert = error && <div className="fm-alert" role="alert">{error} <button className="fm-action" onClick={clearError}>Dismiss</button></div>
  return <div className="iv-guests">
    <div className="iv-guests-bar">
      <span className="fm-role">{lobby.owner ? 'Host' : 'Co-host'}</span>
      {manage}
      {invite}
      <button className="fm-action" onClick={() => setOpen(true)}><TeamOutlined /> Guests{pending.length ? ' · ' + pending.length + ' waiting' : ''}</button>
    </div>
    {first && !open && <div className="iv-guest-knock" role="status">
      <span><b>{first.name}</b> · {requestCode(first.identity)} wants to join{!lobby.ready && ' · Start the interview to admit guests'}</span>
      {controls(first.identity)}
    </div>}
    {!open && alert}
    {open && createPortal(<dialog ref={dialog} aria-label="Interview guests" className="fm-prompt"
      onClose={() => { if (!dialog.current?.open) { setOpen(false); setManual('') } }}>
      <h2><TeamOutlined /> Interview guests
        <button className="fm-action" aria-label="Close guests" onClick={() => dialog.current?.close()}>×</button>
      </h2>
      <div className="iv-guest-sheet">
        <div>{invite}</div>
        {manual && <input readOnly aria-label="Guest link" value={manual} onFocus={e => e.target.select()} />}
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
            <button disabled={busy} className={g.coHost ? 'fm-danger' : 'fm-action'} onClick={() => void run({ action: g.coHost ? 'demote' : 'promote', target: g.identity })}>
              {g.coHost ? 'Remove co-host' : 'Make co-host'}
            </button>
          </div>)}
        </section>}
      </div>
    </dialog>, parent.current || document.body)}
  </div>
}
