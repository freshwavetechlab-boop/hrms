import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Alert, Button, Spin } from 'antd'
import { MantineProvider, createTheme, Portal, Modal, Menu } from '@mantine/core'
import styles from '@mantine/core/styles.css?inline'
import { apiRequest, readError } from '../../services/apiClient'
import WhatsAppConversations, { type WhatsAppConversationThread } from './WhatsAppConversations'
import { CallLinks, type WhatsAppMessageAction } from './WhatsAppWorkspaceTools'
import type { AttachmentSendOptions } from './AttachmentComposer'
import './EmployeeWhatsApp.css'

type Message = {
  id: string; text: string; direction: 'inbound' | 'outbound'; status: string; time?: string
  media?: { kind: 'image' | 'video' | 'audio' | 'sticker' | 'document'; filename: string; mimetype: string; isViewOnce: boolean }
}
type Chat = {phone: string; sender: string; more: boolean; canSend: boolean; messages: Message[]}
type Props = {employeeId: number; clientId: number; name: string; active: boolean; windows: boolean}
const scopedStyles = '@layer frevo-business { @scope (.hrms-whatsapp) {' + styles.replaceAll(':root', ':scope') + '} }'

async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
  const response = await apiRequest(url, { ...options, timeoutMs: options.body instanceof FormData ? 210000 : 95000, cache: 'no-store', loader: false })
  if (!response.ok) throw Object.assign(new Error(await readError(response)), {status: response.status})
  return await response.json() as T
}

export default function EmployeeWhatsApp({employeeId, clientId, name, active, windows}: Props) {
  const base = '/api/employees/' + employeeId + '/whatsapp'
  const scope = '?clientId=' + clientId
  const [chat, setChat] = useState<Chat>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [portal] = useState(() => {
    const root = document.createElement('div')
    root.className = 'hrms-whatsapp'
    root.dataset.mantineColorScheme = 'light'
    return root
  })
  const limit = useRef(50)
  const current = useRef<AbortController | null>(null)
  const identity = useRef('')
  const [changed, setChanged] = useState(false)
  useLayoutEffect(() => {
    document.body.append(portal)
    return () => portal.remove()
  }, [portal])
  const refresh = useCallback(async (quiet = false) => {
    if (!active || (quiet && current.current)) return
    current.current?.abort()
    const controller = new AbortController()
    current.current = controller
    if (!quiet) setLoading(true)
    try {
      const result = await request<Chat>(base + scope + '&limit=' + limit.current, {signal: controller.signal})
      if (controller.signal.aborted) return
      const key = result.sender + '/' + result.phone
      if (identity.current && identity.current !== key) {
        setChanged(true)
        setChat(undefined)
        setError('The mobile number changed. Close and reopen the drawer to use the new number.')
        return
      }
      identity.current = key
      setChat(previous => {
        const pending = previous?.messages.filter(m => m.status === 'accepted' && m.time && Date.now() - Date.parse(m.time) < 90000
          && !result.messages.some(server => server.id === m.id)) ?? []
        return pending.length ? {...result, messages: [...result.messages, ...pending]} : result
      })
      setError('')
    } catch (err) {
      if (!controller.signal.aborted) {
        if (err instanceof Error && 'status' in err && Number(err.status) < 500) setChat(undefined)
        setError(err instanceof Error ? err.message : 'Could not refresh WhatsApp.')
      }
    } finally {
      if (controller === current.current) {
        current.current = null
        setLoading(false)
      }
    }
  }, [active, base, scope])

  useEffect(() => {
    if (!active || changed) return
    const first = window.setTimeout(() => void refresh(), 0)
    const update = () => {if (document.visibilityState === 'visible') void refresh(true)}
    const timer = window.setInterval(update, 15000)
    document.addEventListener('visibilitychange', update)
    return () => {
      clearTimeout(first)
      clearInterval(timer)
      document.removeEventListener('visibilitychange', update)
      current.current?.abort()
      current.current = null
    }
  }, [active, refresh, changed])

  const connected = !!chat && !error && active
  const contact = chat ? '&' + new URLSearchParams({sender: chat.sender, phone: chat.phone}) : ''
  const send = async (text: string, requestId: string, file?: File, options?: AttachmentSendOptions) => {
    if (!connected || !chat?.canSend) throw new Error('Refresh the chat before sending.')
    const body = new FormData()
    for (const [key, value] of Object.entries({sender: chat.sender, phone: chat.phone, text, requestId, mode: options?.mode ?? 'file'}))
      body.set(key, value)
    if (file) body.set('file', file)
    const result = await request<{id: string}>(base + '/send' + scope, {method: 'POST', body})
    // Show the confirmed message even while the gateway indexes it for history.
    setChat(prev => !prev || prev.messages.some(m => m.id === result.id) ? prev : {
      ...prev, messages: [...prev.messages, { id: result.id, direction: 'outbound', text: file ? [file.name,text].join(' ') : text, time: new Date().toISOString(), status: 'accepted' }]
    })
    void refresh(true)
  }
  const action = (payload: object) => request<{link: string}>(base + '/action' + scope + contact, { method: 'POST', body: JSON.stringify(payload) })
  const control: WhatsAppMessageAction = async (_, message, kind, args) => {
    await action({ action: kind, messageId: message.id, requestId: args.request_id, forEveryone: !!args.for_everyone, emoji: args.emoji, text: args.text })
    await refresh()
  }
  const thread: WhatsAppConversationThread | undefined = chat && {
    id: chat.sender + '/' + chat.phone, name, phone: chat.phone, is_live: true, can_send: chat.canSend, has_more: chat.more,
    messages: chat.messages.map(m => ({
      ...m, occurred_at: m.time, media: m.media ? {
        ...m.media, is_view_once: m.media.isViewOnce,
        url: m.media.isViewOnce ? undefined : base + '/media' + scope + contact + '&messageId=' + encodeURIComponent(m.id)
      } : undefined
    }))
  }
  const theme = createTheme({
    primaryColor: 'teal',
    components: {
      Portal: Portal.extend({defaultProps: {target: portal}}),
      Modal: Modal.extend({defaultProps: {zIndex: 2100, portalProps: {target: portal}}}),
      Menu: Menu.extend({defaultProps: {zIndex: 2200, portalProps: {target: portal}}})
    }
  })
  return <div className={'hrms-whatsapp employee-whatsapp' + (windows ? ' is-windows' : '')} data-mantine-color-scheme="light">
    {error && <Alert showIcon type="error" message={error} action={!changed && <Button onClick={() => void refresh()} loading={loading}>Retry</Button>}/>}
    {!thread && !error && <Spin tip="Opening WhatsApp…" />}
    {thread && <>
      <style>{scopedStyles}</style>
      <MantineProvider theme={theme} forceColorScheme="light" cssVariablesSelector=".hrms-whatsapp" getRootElement={() => portal}>
        <WhatsAppConversations threads={[thread]} connected={connected} refreshing={loading} onRefresh={() => void refresh()}
          loadingThreadId={loading ? thread.id : undefined}
          onLoadOlder={chat?.more ? async () => {limit.current += 50; await refresh()} : undefined}
          onSend={chat?.canSend ? (_, text, id) => send(text, id) : undefined}
          onSendAttachment={chat?.canSend ? (_, file, caption, id, options) => send(caption, id, file, options) : undefined}
          onMessageAction={chat?.canSend ? control : undefined}
          actions={chat?.canSend && <CallLinks connected={connected} send={send} create={async type =>
            (await action({action: 'call', type, requestId: crypto.randomUUID(), startTime: Date.now()})).link}/>}
        />
      </MantineProvider>
    </>}
  </div>
}
