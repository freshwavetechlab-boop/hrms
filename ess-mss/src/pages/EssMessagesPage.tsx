import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Modal } from 'antd'
import { ArrowLeftOutlined, CommentOutlined, CustomerServiceOutlined, PhoneOutlined, PlusOutlined, ReloadOutlined, SendOutlined, TeamOutlined } from '@ant-design/icons'
import { PeopleHubBubble } from '../peoplehub/PeopleHubBubble'
import { ClassicPageActions } from '../components/ClassicPageActions'
import { usePeopleHub } from '../peoplehub/PeopleHubLanguage'
import { essMessaging, EssMessagingError, getEssPeople } from '../services/essMessagingService'
import type { EssChatKind, EssChatMessage, EssChatRecipient, EssConversation, EssSupportClient } from '../services/essMessagingService'
import type { User } from '../types'
import './EssMessagesPage.css'
import { ChatAttachment, ChatContent } from '../shared/ChatTools'

export type EssMessageIntent = EssChatRecipient | { support: true }

type Props = {
  user: User
  intent?: EssMessageIntent | null
  onIntentHandled?: () => void
  onOpenPeople: () => void
  supportOnly?: boolean
}

type MessagePage = { id: number; messages: EssChatMessage[]; hasMore: boolean; loadedOlder: boolean }
type ConversationFilter = EssChatKind | 'All'
type InboxPage = { filter: ConversationFilter; latest: EssConversation[]; older: EssConversation[]; hasMore: boolean; loadedOlder: boolean }
type RequestKey = { content: string; id: string }
type Action = 'new-ticket' | 'send' | 'older' | 'older-conversations' | 'direct'
const pollInterval = 6500
const conversationLimit = 60
const messageLimit = 4000
const subjectLimit = 150

const messageOrder = (a: EssChatMessage, b: EssChatMessage) => a.id - b.id
function mergeMessages(previous: EssChatMessage[], latest: EssChatMessage[]) {
  return [...new Map([...previous, ...latest].map(message => [message.id, message])).values()].sort(messageOrder)
}

function updateConversation(list: EssConversation[], summary: EssConversation) {
  return [summary, ...list.filter(item => item.id !== summary.id)]
}

function promoteConversation(current: InboxPage | null, summary: EssConversation): InboxPage {
  const filter = summary.kind
  const page = current?.filter === filter ? current : null
  return {
    filter, latest: updateConversation(page?.latest ?? [], summary), older: page?.older ?? [],
    hasMore: page?.hasMore ?? false, loadedOlder: page?.loadedOlder ?? false,
  }
}

function formatMessageTime(date: string | null, language: 'en' | 'hi') {
  if (!date) return ''
  const parsed = new Date(date)
  return Number.isNaN(parsed.getTime()) ? '' : parsed.toLocaleString(language === 'hi' ? 'hi-IN' : 'en-IN', {
    day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata',
  })
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message && error.name !== 'TypeError' ? error.message : fallback
}

function requestKey(previous: RequestKey | undefined, content: string) {
  if (previous?.content === content) return previous
  if (typeof crypto.randomUUID === 'function') return { content, id: crypto.randomUUID() }
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return { content, id: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}` }
}

function useMessagePolling(read: (signal: AbortSignal) => Promise<void>, revision: number, enabled = true) {
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    let inFlight = false
    const load = async () => {
      if (controller.signal.aborted || inFlight) return
      inFlight = true
      try { await read(controller.signal) } finally { inFlight = false }
    }
    const refreshVisible = () => { if (!document.hidden) void load() }
    void load()
    const timer = window.setInterval(refreshVisible, pollInterval)
    document.addEventListener('visibilitychange', refreshVisible)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refreshVisible)
    }
  }, [enabled, read, revision])
}

export function EssMessagesPage(props: Props) {
  return <EssMessagesWorkspace key={`${props.user.id}:${props.user.clientId ?? ''}:${props.supportOnly ? 'support' : 'messages'}`} {...props} />
}

function EssMessagesWorkspace({ user, intent, onIntentHandled, onOpenPeople, supportOnly }: Props) {
  const { enabled: peopleHub, language, t } = usePeopleHub()
  const [inboxPage, setInboxPage] = useState<InboxPage | null>(null)
  const [listError, setListError] = useState('')
  const [inboxActionError, setInboxActionError] = useState('')
  const [filter, setFilter] = useState<ConversationFilter>(supportOnly ? 'Support' : 'All')
  const [selected, setSelected] = useState<EssConversation | null>(null)
  const [messagePage, setMessagePage] = useState<MessagePage | null>(null)
  const [threadError, setThreadError] = useState<{ id: number; message: string } | null>(null)
  const [actionError, setActionError] = useState('')
  const [openingPerson, setOpeningPerson] = useState<EssChatRecipient | null>(null)
  const [drafts, setDrafts] = useState<Record<number, string>>({})
  const [files, setFiles] = useState<Record<number, File | undefined>>({})
  const [revision, setRevision] = useState(0)
  const [ticketOpen, setTicketOpen] = useState(false)
  const [ticketSubject, setTicketSubject] = useState('')
  const [ticketBody, setTicketBody] = useState('')
  const [screenshot, setScreenshot] = useState('')
  const [readingImage, setReadingImage] = useState(false)
  const imageRequest = useRef(0)
  const [ticketError, setTicketError] = useState('')
  const [ticketClients, setTicketClients] = useState<EssSupportClient[] | null>(null)
  const [ticketClient, setTicketClient] = useState<number>()
  const [busy, setBusy] = useState<Action | null>(null)
  const pending = useRef<AbortController | null>(null)
  const handledIntent = useRef<EssMessageIntent | null>(null)
  const messageKeys = useRef(new Map<number, RequestKey>())
  const ticketKey = useRef<RequestKey | undefined>(undefined)
  const historyRef = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)
  const restoreOffset = useRef<number | null>(null)
  const selectedId = selected?.id
  const presentPage = messagePage?.id === selectedId ? messagePage : null
  const inbox = inboxPage?.filter === filter ? inboxPage : null
  const conversations = inbox && [...new Map([...inbox.older, ...inbox.latest].map(item => [item.id, item])).values()]
    .sort((a, b) => (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? '') || b.id - a.id)
  const selectedSummary = conversations?.find(item => item.id === selectedId) ?? selected
  const needsClient = !user.clientId && !user.employeeId
  const supportClient = ticketClient ?? (ticketClients?.length === 1 ? ticketClients[0].id : undefined)
  const canCreateTicket = !readingImage && (!needsClient || !!supportClient)

  const readConversations = useCallback(async (signal: AbortSignal) => {
    try {
      const latest = await essMessaging.conversations(signal, { kind: filter === 'All' ? undefined : filter, limit: conversationLimit, offset: 0 })
      if (signal.aborted) return
      setInboxPage(current => {
        const previous = current?.filter === filter ? current : null
        const ids = new Set(latest.map(item => item.id))
        const older = previous?.loadedOlder
          ? [...new Map([...previous.older, ...previous.latest].filter(item => !ids.has(item.id)).map(item => [item.id, item])).values()]
          : []
        return {
          filter, latest,
          older,
          hasMore: previous?.loadedOlder ? previous.hasMore : latest.length === conversationLimit,
          loadedOlder: previous?.loadedOlder ?? false,
        }
      })
      setListError('')
    } catch (error) {
      if (signal.aborted) return
      if (error instanceof EssMessagingError && (error.status === 401 || error.status === 403)) setInboxPage(null)
      setListError(errorMessage(error, t('Unable to load conversations.', 'बातचीत लोड नहीं हो सकी।')))
    }
  }, [filter, t])
  const readMessages = useCallback(async (signal: AbortSignal) => {
    if (selectedId === undefined) return
    try {
      const page = await essMessaging.messages(selectedId, signal)
      if (signal.aborted) return
      setMessagePage(current => {
        const existing = current?.id === selectedId ? current : null
        const newestKnown = existing?.messages.at(-1)?.id
        const oldestLoaded = page.messages[0]?.id
        const missedPage = newestKnown !== undefined && oldestLoaded !== undefined && newestKnown < oldestLoaded
        const history = missedPage ? null : existing
        return {
          id: selectedId,
          messages: mergeMessages(history?.messages ?? [], page.messages),
          hasMore: history?.loadedOlder ? history.hasMore : page.hasMore,
          loadedOlder: history?.loadedOlder ?? false,
        }
      })
      setThreadError(null)
    } catch (error) {
      if (signal.aborted) return
      if (error instanceof EssMessagingError && [401, 403, 404].includes(error.status)) setMessagePage(null)
      setThreadError({ id: selectedId, message: errorMessage(error, t('Unable to load messages.', 'संदेश लोड नहीं हो सके।')) })
    }
  }, [selectedId, t])
  useMessagePolling(readConversations, revision, busy !== 'older-conversations')
  useMessagePolling(readMessages, revision, selectedId !== undefined)
  useEffect(() => () => pending.current?.abort(), [])
  useEffect(() => {
    if (!ticketOpen || !needsClient) return
    const controller = new AbortController()
    void getEssPeople('', 0, 1, controller.signal).then(data => {
      if (!controller.signal.aborted) setTicketClients(data.clients ?? [])
    }).catch(error => {
      if (!controller.signal.aborted) setTicketError(errorMessage(error, t('Unable to load your support clients.', 'आपके सपोर्ट क्लाइंट लोड नहीं हो सके।')))
    })
    return () => controller.abort()
  }, [needsClient, t, ticketOpen])

  const selectConversation = (conversation: EssConversation) => {
    stickToBottom.current = true
    restoreOffset.current = null
    setActionError('')
    setSelected(conversation)
  }

  async function runAction(kind: Action, action: (signal: AbortSignal) => Promise<void>, onError: (error: unknown) => void) {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(kind)
    try { await action(controller.signal) }
    catch (error) { if (!controller.signal.aborted) onError(error) }
    finally {
      if (pending.current === controller) {
        pending.current = null
        if (!controller.signal.aborted) setBusy(null)
      }
    }
  }

  const openDirect = async (recipient: EssChatRecipient) => {
    if (pending.current) return
    setSelected(null)
    setOpeningPerson(recipient)
    setActionError('')
    await runAction('direct', async signal => {
      const conversation = await essMessaging.openDirect(recipient, signal)
      if (signal.aborted) return
      setOpeningPerson(null)
      setFilter('Direct')
      setInboxPage(current => promoteConversation(current, conversation))
      selectConversation(conversation)
      setRevision(value => value + 1)
    }, error => setActionError(errorMessage(error, t('Unable to open this chat.', 'यह बातचीत नहीं खुल सकी।'))))
  }
  const handleIntent = useEffectEvent((next: EssMessageIntent) => {
    if ('support' in next) changeFilter('Support')
    else if (!supportOnly) void openDirect(next)
    onIntentHandled?.()
  })
  useEffect(() => {
    if (!intent || handledIntent.current === intent) return
    // The timer lets Strict Mode discard its initial effect pass before consuming the intent.
    const timer = window.setTimeout(() => {
      handledIntent.current = intent
      handleIntent(intent)
    }, 0)
    return () => window.clearTimeout(timer)
  }, [intent])

  useLayoutEffect(() => {
    const history = historyRef.current
    if (!history || !presentPage) return
    if (restoreOffset.current !== null) {
      history.scrollTop = history.scrollHeight - restoreOffset.current
      restoreOffset.current = null
    } else if (stickToBottom.current) {
      history.scrollTop = history.scrollHeight
    }
  }, [presentPage])

  function changeFilter(next: ConversationFilter) {
    setFilter(next)
    setInboxActionError('')
    if (selected && next !== 'All' && selected.kind !== next) setSelected(null)
  }

  function changeScreenshot(file?: File) {
    const request = ++imageRequest.current
    setTicketError('')
    setScreenshot('')
    setReadingImage(false)
    if (!file) return
    if (!['image/png', 'image/jpeg'].includes(file.type) || !file.size || file.size > 2 * 1024 * 1024) {
      setTicketError(t('Choose a PNG or JPG up to 2 MB.', '2 MB तक की PNG या JPG चुनें।'))
      return
    }
    setReadingImage(true)
    const reader = new FileReader()
    const failed = () => {
      if (request !== imageRequest.current) return
      setReadingImage(false)
      setTicketError(t('Cannot open this image.', 'यह इमेज खुल नहीं रही है।'))
    }
    reader.onerror = failed
    reader.onload = () => {
      if (request !== imageRequest.current) return
      const image = new Image()
      image.onerror = failed
      image.onload = () => {
        if (request !== imageRequest.current) return
        setScreenshot(image.src)
        setReadingImage(false)
      }
      image.src = String(reader.result)
    }
    reader.readAsDataURL(file)
  }

  const closeTicket = () => { if (busy !== 'new-ticket') { setTicketOpen(false); changeScreenshot() } }
  function createTicket(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canCreateTicket || !ticketSubject.trim() || !ticketBody.trim()) return
    setTicketError('')
    void runAction('new-ticket', async signal => {
      const subject = ticketSubject.trim()
      const body = ticketBody.trim()
      ticketKey.current = requestKey(ticketKey.current, JSON.stringify([supportClient, subject, body, screenshot]))
      const ticket = await essMessaging.createTicket(subject, body, ticketKey.current.id, supportClient, signal, screenshot.split(',')[1])
      if (signal.aborted) return
      ticketKey.current = undefined
      setTicketOpen(false)
      setTicketSubject('')
      setTicketBody('')
      setScreenshot('')
      setFilter('Support')
      setInboxPage(current => promoteConversation(current, ticket))
      selectConversation(ticket)
      setRevision(value => value + 1)
    }, error => setTicketError(errorMessage(error, t('Unable to create your ticket.', 'सपोर्ट टिकट नहीं बनाया जा सका।'))))
  }

  function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selected || !presentPage || threadError?.id === selected.id) return
    const body = drafts[selected.id]?.trim() || ''
    const file = selected.kind === 'Support' ? files[selected.id] : undefined
    if (!body && !file) return
    const thread = selectedSummary ?? selected
    setActionError('')
    void runAction('send', async signal => {
      const key = requestKey(messageKeys.current.get(thread.id), body)
      messageKeys.current.set(thread.id, key)
      const message = await essMessaging.send(thread.id, body, key.id, signal, file)
      if (signal.aborted) return
      messageKeys.current.delete(thread.id)
      setFiles(current => ({ ...current, [thread.id]: undefined }))
      stickToBottom.current = true
      setDrafts(current => ({ ...current, [thread.id]: '' }))
      setMessagePage(current => current?.id === thread.id ? { ...current, messages: mergeMessages(current.messages, [message]) } : current)
      setInboxPage(current => {
        if (!current) return current
        const summary = { ...thread, lastMessage: message.body, lastMessageAt: message.createdAt, lastMessageFromSelf: true }
        return { ...current, latest: updateConversation(current.latest, summary), older: current.older.filter(item => item.id !== summary.id) }
      })
      setRevision(value => value + 1)
    }, error => setActionError(errorMessage(error, t('Unable to send your message. Your draft is still here.', 'संदेश नहीं भेजा जा सका। आपका ड्राफ़्ट सुरक्षित है।'))))
  }

  function loadOlder() {
    if (!presentPage?.hasMore || !presentPage.messages.length) return
    const { id, messages } = presentPage
    setActionError('')
    void runAction('older', async signal => {
      const older = await essMessaging.messages(id, signal, messages[0].id)
      if (signal.aborted) return
      const history = historyRef.current
      if (history) restoreOffset.current = history.scrollHeight - history.scrollTop
      setMessagePage(current => current?.id === id ? {
        ...current, messages: mergeMessages(current.messages, older.messages), hasMore: older.hasMore, loadedOlder: true,
      } : current)
    }, error => setActionError(errorMessage(error, t('Unable to load earlier messages.', 'पुराने संदेश लोड नहीं हो सके।'))))
  }

  function loadOlderConversations() {
    if (!inbox?.hasMore) return
    setInboxActionError('')
    void runAction('older-conversations', async signal => {
      const offset = conversations?.length ?? 0
      const olderPage = await essMessaging.conversations(signal, { kind: filter === 'All' ? undefined : filter, limit: conversationLimit, offset })
      if (signal.aborted) return
      setInboxPage(current => {
        if (current?.filter !== filter) return current
        const ids = new Set([...current.latest, ...current.older].map(item => item.id))
        const extra = olderPage.filter(item => !ids.has(item.id))
        return { ...current, older: [...current.older, ...extra], hasMore: olderPage.length === conversationLimit && extra.length > 0, loadedOlder: true }
      })
    }, error => setInboxActionError(errorMessage(error, t('Unable to load earlier conversations.', 'पुरानी बातचीत लोड नहीं हो सकी।'))))
  }

  const heading = supportOnly ? t('FrevDesk Support', 'FrevDesk सहायता') : t('Messages', 'संदेश')
  const newTicket = t('New support ticket', 'नया सहायता टिकट')
  const ticketLabel = t('Ticket', 'टिकट')
  const supportLabel = t('Support tickets', 'सहायता टिकट')
  const typeLabel = selected?.kind === 'Support' ? t('Reply to this ticket', 'इस टिकट का जवाब दें') : t('Write a message', 'संदेश लिखें')
  const visibleConversations = (conversations ?? []).filter(item => filter === 'All' || item.kind === filter)
  const emptyConversationBody = <>
    {actionError && <p className="ess-chat-error" role="alert">{actionError}</p>}
    {openingPerson !== null && !busy && actionError && <button className="ess-chat-secondary" type="button" onClick={() => void openDirect(openingPerson)}>{t('Try again', 'दोबारा कोशिश करें')}</button>}
  </>
  const ticketForm = <form className="ess-chat-ticket-form" onSubmit={createTicket} onPaste={event => {
    const file = event.clipboardData.files[0]
    if (!file || busy === 'new-ticket') return
    event.preventDefault()
    changeScreenshot(file)
  }}>
    {needsClient && <label className={peopleHub ? 'ph-bubble-field' : undefined} data-tone="mint">
      <span className={peopleHub ? 'ph-bubble-field-name' : undefined}>{peopleHub && <span className="ph-bubble-field-icon" aria-hidden="true">🏢</span>}{t('Client', 'क्लाइंट')}</span>
      <select value={supportClient ?? ''} onChange={event => setTicketClient(Number(event.target.value) || undefined)} disabled={!ticketClients?.length || busy === 'new-ticket'} required>
        <option value="">{ticketClients === null ? t('Loading clients…', 'क्लाइंट लोड हो रहे हैं…') : ticketClients.length ? t('Select a client', 'क्लाइंट चुनें') : t('No support clients available', 'कोई सपोर्ट क्लाइंट उपलब्ध नहीं है')}</option>
        {ticketClients?.map(client => <option key={client.id} value={client.id}>{client.name}</option>)}
      </select>
    </label>}
    <label className={peopleHub ? 'ph-bubble-field' : undefined} data-tone="blue">
      <span className={peopleHub ? 'ph-bubble-field-name' : undefined}>{peopleHub && <span className="ph-bubble-field-icon" aria-hidden="true">🎫</span>}{t('Subject', 'विषय')}</span>
      <input value={ticketSubject} onChange={event => setTicketSubject(event.target.value)} required maxLength={subjectLimit} disabled={busy === 'new-ticket'} />
    </label>
    <label className={peopleHub ? 'ph-bubble-field' : undefined} data-tone="coral">
      <span className={peopleHub ? 'ph-bubble-field-name' : undefined}>{peopleHub && <span className="ph-bubble-field-icon" aria-hidden="true">💬</span>}{t('How can we help?', 'हम कैसे मदद कर सकते हैं?')}</span>
      <textarea rows={4} value={ticketBody} onChange={event => setTicketBody(event.target.value)} required maxLength={messageLimit} disabled={busy === 'new-ticket'} />
    </label>
    <div className="ess-ticket-screenshot">
      <label>
        {t('Screenshot (optional)', 'स्क्रीनशॉट (वैकल्पिक)')}
        <small>{t('Choose or paste a PNG or JPG up to 2 MB.', '2 MB तक की PNG या JPG चुनें या पेस्ट करें।')}</small>
        {!screenshot && <input type="file" accept="image/png,image/jpeg" disabled={busy === 'new-ticket'} onChange={event => {
          const file = event.target.files?.[0]
          if (file) changeScreenshot(file)
          event.target.value = ''
        }} />}
      </label>
      {readingImage && <span role="status">{t('Loading…', 'लोड हो रहा है…')}</span>}
      {screenshot && <><img src={screenshot} alt={t('Screenshot preview', 'स्क्रीनशॉट का प्रीव्यू')} />
        <button type="button" className="ess-chat-secondary" disabled={busy === 'new-ticket'} onClick={() => changeScreenshot()}>{t('Remove', 'हटाएँ')}</button></>}
    </div>
    {ticketError && <p className="ess-chat-error" role="alert">{ticketError}</p>}
    <div className="ess-chat-ticket-actions">
      <button className="ess-chat-secondary" type="button" onClick={closeTicket} disabled={busy === 'new-ticket'}>{t('Cancel', 'रद्द करें')}</button>
      <button className="ess-chat-primary" type="submit" disabled={!canCreateTicket || busy !== null || !ticketSubject.trim() || !ticketBody.trim()}><SendOutlined /> {busy === 'new-ticket' ? t('Creating…', 'बना रहे हैं…') : t('Create ticket', 'टिकट बनाएँ')}</button>
    </div>
  </form>

  const pageActions = <div className="ess-chat-title-actions">
        {!supportOnly && <button className="ess-chat-secondary" type="button" onClick={onOpenPeople}><TeamOutlined /> {t('Find people', 'सहकर्मी खोजें')}</button>}
        <button className="ess-chat-primary" type="button" disabled={busy !== null} onClick={() => setTicketOpen(true)}><PlusOutlined /> {newTicket}</button>
        <button className="ess-chat-secondary ess-chat-icon" type="button" aria-label={t('Refresh messages', 'संदेश रीफ़्रेश करें')} title={t('Refresh messages', 'संदेश रीफ़्रेश करें')} onClick={() => setRevision(value => value + 1)}><ReloadOutlined /></button>
  </div>
  return <section className={`ess-chat${peopleHub ? ' ess-chat--peoplehub' : ''}`} aria-label={heading}>
    {peopleHub ? <header className="ess-chat-title"><h1>{heading}</h1>{pageActions}</header> : <ClassicPageActions>{pageActions}</ClassicPageActions>}
    <div className={`ess-chat-layout${selected ? ' ess-chat-layout--selected' : ''}`}>
      <aside className="ess-chat-list" aria-label={t('Conversation list', 'बातचीत की सूची')}>
        {!supportOnly && <div className="ess-chat-filters" role="group" aria-label={t('Conversation type', 'बातचीत का प्रकार')}>
          <button type="button" disabled={busy !== null} aria-pressed={filter === 'All'} onClick={() => changeFilter('All')}>{t('All', 'सभी')}</button>
          <button type="button" disabled={busy !== null} aria-pressed={filter === 'Direct'} onClick={() => changeFilter('Direct')}>{t('Direct', 'सीधे संदेश')}</button>
          <button type="button" disabled={busy !== null} aria-pressed={filter === 'Support'} onClick={() => changeFilter('Support')}>{supportLabel}</button>
        </div>}
        {listError && <p className="ess-chat-error" role="alert">{listError}</p>}
        {!selected && openingPerson && <div className="ess-chat-mobile-action">
          {busy === 'direct' && <p className="ess-chat-note" role="status">{t('Opening chat…', 'बातचीत खोल रहे हैं…')}</p>}
          {emptyConversationBody}
        </div>}
        {conversations === null && !listError && <p className="ess-chat-note" role="status">{t('Loading conversations…', 'बातचीत लोड हो रही है…')}</p>}
        {conversations && !visibleConversations.length && <p className="ess-chat-note">{filter === 'Support' ? t('No support tickets yet.', 'अभी कोई सहायता टिकट नहीं है।') : t('No conversations yet.', 'अभी कोई बातचीत नहीं है।')}</p>}
        <ul className="ess-chat-threads">
          {visibleConversations.map(thread => <li key={thread.id}>
            <button type="button" className="ess-chat-thread" disabled={busy !== null} aria-current={selectedId === thread.id ? 'true' : undefined} onClick={() => selectConversation(thread)}>
              <span className="ess-chat-thread-icon" aria-hidden="true">{thread.kind === 'Support' ? <CustomerServiceOutlined /> : <CommentOutlined />}</span>
              <span className="ess-chat-thread-copy">
                <strong>{thread.title}</strong>
                {thread.kind === 'Support' && thread.ticketNumber && <span className="ess-chat-ticket-no">{ticketLabel} #{thread.ticketNumber}</span>}
                {thread.lastMessage && <span className="ess-chat-thread-preview">{thread.lastMessageFromSelf && `${t('You', 'आप')}: `}{thread.lastMessage}</span>}
              </span>
              {thread.lastMessageAt && <time dateTime={thread.lastMessageAt}>{formatMessageTime(thread.lastMessageAt, language)}</time>}
            </button>
          </li>)}
        </ul>
        {inboxActionError && <p className="ess-chat-error" role="alert">{inboxActionError}</p>}
        {inbox?.hasMore && <button className="ess-chat-secondary ess-chat-older" type="button" disabled={busy !== null} onClick={loadOlderConversations}>
          {busy === 'older-conversations' ? t('Loading…', 'लोड हो रहे हैं…') : t('Load earlier conversations', 'पुरानी बातचीत लोड करें')}
        </button>}
      </aside>
      {selectedSummary ? <article className="ess-chat-room" aria-label={selectedSummary.title}>
        <header className="ess-chat-room-title">
          <button className="ess-chat-secondary ess-chat-back" type="button" disabled={busy !== null} aria-label={t('Back to conversations', 'बातचीत की सूची पर लौटें')} onClick={() => setSelected(null)}><ArrowLeftOutlined /></button>
          <div><h2>{selectedSummary.title}</h2>{selectedSummary.kind === 'Support' && selectedSummary.ticketNumber && <span className="ess-chat-ticket-no">{ticketLabel} #{selectedSummary.ticketNumber}{selectedSummary.hasScreenshot && t(' · Screenshot attached', ' · स्क्रीनशॉट संलग्न है')}</span>}</div>
          {selectedSummary.kind === 'Support' && <button type="button" disabled className="ess-chat-secondary ess-outgoing-call"
            title={t('Only FrevDesk Support can start a call.', 'अभी केवल FrevDesk Support कॉल शुरू कर सकता है।')}>
            <PhoneOutlined aria-hidden /> {t('Call', 'कॉल')}
          </button>}
        </header>
        <div className="ess-chat-history" ref={historyRef} onScroll={event => {
          const history = event.currentTarget
          stickToBottom.current = history.scrollHeight - history.scrollTop - history.clientHeight < 55
        }}>
          {threadError && threadError.id === selectedId && <p className="ess-chat-error" role="alert">{threadError.message}</p>}
          {!presentPage && threadError?.id !== selectedId && <p className="ess-chat-note" role="status">{t('Loading messages…', 'संदेश लोड हो रहे हैं…')}</p>}
          {presentPage?.hasMore && <button className="ess-chat-secondary ess-chat-older" type="button" disabled={busy !== null} onClick={loadOlder}>{busy === 'older' ? t('Loading…', 'लोड हो रहे हैं…') : t('Load earlier messages', 'पुराने संदेश लोड करें')}</button>}
          {presentPage && !presentPage.messages.length && <p className="ess-chat-note">{t('No messages in this conversation yet.', 'इस बातचीत में अभी कोई संदेश नहीं है।')}</p>}
          <ol className="ess-chat-transcript" aria-label={t('Messages in this conversation', 'इस बातचीत के संदेश')}>
            {presentPage?.messages.map(message => <li key={message.id} className={message.fromSelf ? 'ess-chat-self' : undefined}>
              <div className="ess-chat-message">
                <div className="ess-chat-message-meta"><strong>{message.fromSelf ? t('You', 'आप') : message.senderName}</strong><time dateTime={message.createdAt}>{formatMessageTime(message.createdAt, language)}</time></div>
                {selectedSummary.kind === 'Support'
                  ? <ChatContent item={message} download={() => essMessaging.download(selectedSummary.id, message.id)} />
                  : <p>{message.body}</p>}
              </div>
            </li>)}
          </ol>
        </div>
        {actionError && <p className="ess-chat-error ess-chat-room-error" role="alert">{actionError}</p>}
        <form className="ess-chat-compose" onSubmit={sendMessage}>
          {selectedSummary.kind === 'Support' && <ChatAttachment file={files[selectedSummary.id]} disabled={!presentPage || busy !== null} onChange={file => {
            messageKeys.current.delete(selectedSummary.id)
            setFiles(current => ({ ...current, [selectedSummary.id]: file }))
          }} />}
          <label>
            <span className="ess-chat-sr-only">{typeLabel}</span>
            <textarea rows={2} placeholder={typeLabel} maxLength={messageLimit} disabled={!presentPage || busy === 'send' || threadError?.id === selectedId}
              value={selectedId === undefined ? '' : drafts[selectedId] ?? ''} onChange={event => {
                const body = event.target.value
                if (selectedId !== undefined) setDrafts(current => ({ ...current, [selectedId]: body }))
              }} />
          </label>
          <button className="ess-chat-primary" type="submit" disabled={busy !== null || !presentPage || selectedId === undefined || (!drafts[selectedId]?.trim() && !files[selectedId]) || threadError?.id === selectedId}><SendOutlined /> {busy === 'send' ? t('Sending…', 'भेज रहे हैं…') : t('Send', 'भेजें')}</button>
        </form>
      </article> : <div className="ess-chat-empty">
        <span aria-hidden="true">{supportOnly ? <CustomerServiceOutlined /> : <CommentOutlined />}</span>
        <h2>{busy === 'direct' ? t('Opening chat…', 'बातचीत खोल रहे हैं…') : supportOnly ? t('Choose a ticket', 'टिकट चुनें') : t('Choose a conversation', 'बातचीत चुनें')}</h2>
        {emptyConversationBody}
      </div>}
    </div>
    {peopleHub
      ? <PeopleHubBubble open={ticketOpen} onClose={closeTicket} title={newTicket} icon="🎫">{ticketForm}</PeopleHubBubble>
      : <Modal open={ticketOpen} onCancel={closeTicket} title={newTicket} centered footer={null} maskClosable={false}>{ticketForm}</Modal>}
  </section>
}
