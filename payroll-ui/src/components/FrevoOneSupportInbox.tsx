import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ArrowLeftOutlined, CustomerServiceOutlined, ReloadOutlined, SearchOutlined, SendOutlined } from '@ant-design/icons'
import { Alert, Button, Empty, Input, Select, Spin, Tag } from 'antd'
import type { Client } from '../types/payroll'
import { formatApiDateTime } from '../utils/apiDateTime'
import { getSupportMessages, getSupportTickets, replyToSupportTicket } from '../services/frevoOneSupportService'
import type { SupportMessage, SupportTicket } from '../services/frevoOneSupportService'
import './FrevoOneSupportInbox.css'

const replyLimit = 4000
const refreshInterval = 12000
type ReplyDraft = { body: string; nonce?: { body: string; id: string } }

function mergeById<T extends { id: number }>(earlier: T[], later: T[]) {
  return [...new Map([...earlier, ...later].map(item => [item.id, item])).values()]
}

export default function FrevoOneSupportInbox({ clients, active }: { clients: Client[]; active: boolean }) {
  const [search, setSearch] = useState('')
  const [clientId, setClientId] = useState(0)
  const [refresh, setRefresh] = useState(0)
  const [selected, setSelected] = useState<SupportTicket | null>(null)
  const [tickets, setTickets] = useState<SupportTicket[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const listRequest = useRef<AbortController | null>(null)
  const [draftMessages] = useState(() => new Map<number, ReplyDraft>())
  const [replying, setReplying] = useState(false)
  const clientNames = new Map(clients.map(client => [client.id, client.name]))

  const load = async (offset: number, signal: AbortSignal) => {
    setBusy(true)
    setError('')
    const result = await getSupportTickets(search.trim(), offset, clientId, signal)
    if (signal.aborted) return
    setBusy(false)
    if (!result.ok) {
      setError(result.error || 'Tickets could not be loaded.')
      if (result.status === 401 || result.status === 403) {
        setTickets([])
        setHasMore(false)
        setSelected(null)
      }
      return
    }
    setTickets(current => offset === 0 ? result.data.tickets : mergeById(current, result.data.tickets))
    setHasMore(result.data.hasMore)
  }

  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    listRequest.current?.abort()
    listRequest.current = controller
    const timeout = window.setTimeout(() => void load(0, controller.signal), search ? 230 : 0)
    return () => {
      window.clearTimeout(timeout)
      controller.abort()
      listRequest.current?.abort()
    }
  // The inbox refreshes when the query, authorized client filter or refresh action changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, search, clientId, refresh])

  useEffect(() => {
    if (!active || busy || replying || tickets.length > 40) return
    const controller = new AbortController()
    let pending = false
    const poll = async () => {
      if (pending || document.visibilityState !== 'visible') return
      pending = true
      try {
        const result = await getSupportTickets(search.trim(), 0, clientId, controller.signal)
        if (controller.signal.aborted) return
        if (result.ok) {
          setTickets(result.data.tickets)
          setHasMore(result.data.hasMore)
          setError('')
        } else if (result.status === 401 || result.status === 403) {
          setTickets([])
          setHasMore(false)
          setSelected(null)
          setError(result.error || 'The inbox is no longer accessible.')
        }
      } finally { pending = false }
    }
    const timer = window.setInterval(() => void poll(), refreshInterval)
    return () => {
      window.clearInterval(timer)
      controller.abort()
    }
  }, [active, busy, clientId, replying, search, tickets.length])

  const resetList = () => {
    listRequest.current?.abort()
    setSelected(null)
    setTickets([])
    setHasMore(false)
    setBusy(true)
    setError('')
  }

  const more = () => {
    listRequest.current?.abort()
    const controller = new AbortController()
    listRequest.current = controller
    void load(tickets.length, controller.signal)
  }

  return <section className={`frevo-support-inbox${selected ? ' has-selection' : ''}`} aria-label="FrevoOne Support inbox">
    <div className="frevo-support-list">
      <header className="frevo-support-list-header">
        <div><CustomerServiceOutlined aria-hidden="true" /><strong>Support tickets</strong></div>
        <Button aria-label="Refresh support tickets" title="Refresh support tickets" icon={<ReloadOutlined />} loading={busy} disabled={replying} onClick={() => setRefresh(value => value + 1)} />
      </header>
      <div className="frevo-support-filters">
        <Input aria-label="Search tickets" placeholder="Ticket no., subject or employee" prefix={<SearchOutlined />} allowClear maxLength={100} value={search} disabled={replying} onChange={event => { resetList(); setSearch(event.target.value) }} />
        {clients.length > 0 && <Select aria-label="Filter tickets by client" value={clientId} showSearch optionFilterProp="label" disabled={replying}
          options={[{ value: 0, label: 'All permitted clients' }, ...clients.map(client => ({ value: client.id, label: client.name }))]}
          onChange={value => { resetList(); setClientId(value) }} />}
      </div>
      {error && <Alert type="error" showIcon message={error} />}
      <div className="frevo-support-ticket-scroll" aria-label="Tickets" aria-busy={busy}>
        {tickets.map(ticket => <button className={`frevo-support-ticket${selected?.id === ticket.id ? ' selected' : ''}`} type="button" aria-pressed={selected?.id === ticket.id} disabled={replying} key={ticket.id} onClick={() => setSelected(ticket)}>
          <span className="frevo-support-ticket-ref">{ticket.ticketNumber}<Tag color={ticket.lastMessageFromSelf ? 'green' : 'gold'}>{ticket.lastMessageFromSelf ? 'Replied' : 'Awaiting reply'}</Tag></span>
          <strong>{ticket.title}</strong>
          <span>{[ticket.employeeName, ticket.employeeCode, clientNames.get(ticket.clientId)].filter(Boolean).join(' · ')}</span>
          <small>{ticket.lastMessage}</small>
        </button>)}
        {busy && tickets.length === 0 && <div className="frevo-support-state"><Spin aria-label="Loading support tickets" /></div>}
        {!busy && !error && tickets.length === 0 && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={search ? 'No tickets match your search.' : 'No support tickets.'} />}
        {hasMore && <Button className="frevo-support-more" loading={busy} disabled={replying} onClick={more}>Load more tickets</Button>}
      </div>
    </div>
    {selected ? <SupportThread key={selected.id} ticket={selected} clientName={clientNames.get(selected.clientId)} active={active} draftMessages={draftMessages} onSending={setReplying} onBack={() => setSelected(null)}
      onReply={message => {
        setTickets(current => {
          const ticket = current.find(item => item.id === selected.id)
          return ticket ? [{ ...ticket, lastMessage: message.body, lastMessageAt: message.createdAt, lastMessageFromSelf: true }, ...current.filter(item => item.id !== selected.id)] : current
        })
      }} /> : <section className="frevo-support-no-ticket"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Select a ticket to open its conversation." /></section>}
  </section>
}

function SupportThread({ ticket, clientName, active, draftMessages, onBack, onSending, onReply }: {
  ticket: SupportTicket
  clientName?: string
  active: boolean
  draftMessages: Map<number, ReplyDraft>
  onBack: () => void
  onSending: (pending: boolean) => void
  onReply: (message: SupportMessage) => void
}) {
  const [messages, setMessages] = useState<SupportMessage[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [draft, setDraft] = useState(() => draftMessages.get(ticket.id)?.body || '')
  const [busy, setBusy] = useState(true)
  const [loaded, setLoaded] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<AbortController | null>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const shouldScroll = useRef(false)
  const olderScroll = useRef<{ height: number; top: number } | null>(null)
  const sendingLock = useRef(false)

  const load = async (before: number | null) => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setError('')
    const page = await getSupportMessages(ticket.id, before, controller.signal)
    if (controller.signal.aborted) return
    setBusy(false)
    if (!page.ok) {
      setError(page.error || 'The ticket conversation could not be loaded.')
      if (page.status === 401 || page.status === 403 || page.status === 404) {
        setMessages([])
        setLoaded(false)
        setHasMore(false)
      }
      return
    }
    if (before && scroll.current) olderScroll.current = { height: scroll.current.scrollHeight, top: scroll.current.scrollTop }
    else shouldScroll.current = true
    setMessages(current => mergeById(current, page.data.messages).sort((a, b) => a.id - b.id))
    if (before || !loaded) setHasMore(page.data.hasMore)
    setLoaded(true)
  }

  useEffect(() => {
    if (!active) return
    const start = window.setTimeout(() => void load(null), 0)
    return () => {
      window.clearTimeout(start)
      request.current?.abort()
    }
  // The detail is keyed by the authorized ticket ID.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, ticket.id])

  useEffect(() => {
    if (!active || !loaded || busy || sending) return
    const controller = new AbortController()
    let pending = false
    const poll = async () => {
      if (pending || document.visibilityState !== 'visible') return
      pending = true
      try {
        const page = await getSupportMessages(ticket.id, null, controller.signal)
        if (controller.signal.aborted) return
        if (!page.ok) {
          if ([401, 403, 404].includes(page.status)) {
            setMessages([])
            setLoaded(false)
            setHasMore(false)
            setError(page.error || 'This conversation is no longer accessible.')
          }
          return
        }
        const element = scroll.current
        if (element && element.scrollHeight - element.clientHeight - element.scrollTop < 48) shouldScroll.current = true
        setMessages(current => {
          const known = new Set(current.map(message => message.id))
          return page.data.messages.some(message => !known.has(message.id))
            ? mergeById(current, page.data.messages).sort((a, b) => a.id - b.id)
            : current
        })
      } finally { pending = false }
    }
    const timer = window.setInterval(() => void poll(), refreshInterval)
    return () => {
      window.clearInterval(timer)
      controller.abort()
    }
  }, [active, busy, loaded, sending, ticket.id])

  useEffect(() => {
    if (!scroll.current) return
    if (olderScroll.current) {
      scroll.current.scrollTop = olderScroll.current.top + scroll.current.scrollHeight - olderScroll.current.height
      olderScroll.current = null
    } else if (shouldScroll.current) scroll.current.scrollTop = scroll.current.scrollHeight
    shouldScroll.current = false
  }, [messages])

  const updateDraft = (body: string) => {
    setDraft(body)
    draftMessages.set(ticket.id, { body })
  }

  const send = async (event: FormEvent) => {
    event.preventDefault()
    const body = draft.trim()
    if (sendingLock.current || !loaded || !body || body.length > replyLimit) return
    sendingLock.current = true
    setSending(true)
    onSending(true)
    setError('')
    try {
      const previous = draftMessages.get(ticket.id)?.nonce
      const nonce = previous?.body === body ? previous : { body, id: crypto.randomUUID() }
      draftMessages.set(ticket.id, { body: draft, nonce })
      const result = await replyToSupportTicket(ticket.id, body, nonce.id)
      if (!result.ok || !result.data) {
        setError(result.error || 'The reply could not be confirmed. Try again to check the same send.')
        return
      }
      setDraft('')
      draftMessages.delete(ticket.id)
      shouldScroll.current = true
      const message = result.data
      setMessages(current => mergeById(current, [message]).sort((a, b) => a.id - b.id))
      onReply(message)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The reply could not be sent.')
    } finally {
      sendingLock.current = false
      setSending(false)
      onSending(false)
    }
  }

  return <section className="frevo-support-thread" aria-label={`Ticket ${ticket.ticketNumber}`}>
    <header className="frevo-support-thread-header">
      <Button className="frevo-support-back" type="text" aria-label="Back to tickets" icon={<ArrowLeftOutlined />} disabled={sending} onClick={onBack} />
      <div><span className="frevo-support-reference">{ticket.ticketNumber}</span><h3>{ticket.title}</h3><p>{[ticket.employeeName, ticket.employeeCode, clientName].filter(Boolean).join(' · ')}</p></div>
      <Button aria-label="Refresh conversation" title="Refresh conversation" icon={<ReloadOutlined />} loading={busy} disabled={sending} onClick={() => void load(null)} />
    </header>
    {error && <Alert type="error" showIcon message={error} />}
    <div className="frevo-support-messages" ref={scroll} aria-label={`Messages for ${ticket.ticketNumber}`} aria-busy={busy} tabIndex={0}>
      {hasMore && <Button className="frevo-support-more" size="small" loading={busy} disabled={sending} onClick={() => void load(messages[0]?.id || null)}>Load earlier messages</Button>}
      {busy && messages.length === 0 && <div className="frevo-support-state"><Spin aria-label="Loading messages" /></div>}
      {messages.map(message => <article className={`frevo-support-message${message.fromSelf ? ' from-support' : ''}`} key={message.id}>
        <header><strong>{message.senderName || (message.fromSelf ? 'Support' : ticket.employeeName || 'Employee')}</strong><time>{formatApiDateTime(message.createdAt)}</time></header>
        <p>{message.body}</p>
      </article>)}
    </div>
    <form className="frevo-support-compose" onSubmit={event => void send(event)}>
      <label htmlFor="frevo-support-reply">Reply to <strong>{ticket.ticketNumber}</strong></label>
      <Input.TextArea id="frevo-support-reply" rows={3} maxLength={replyLimit} placeholder="Write your reply" value={draft} disabled={!loaded || sending} onChange={event => updateDraft(event.target.value)} />
      <Button htmlType="submit" type="primary" icon={<SendOutlined />} loading={sending} disabled={!loaded || !draft.trim()}>Send reply</Button>
    </form>
  </section>
}
