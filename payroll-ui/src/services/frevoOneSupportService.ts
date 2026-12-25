import { apiRequest, getBlob, getJsonResult, postForm, postJson } from './apiClient'
import { chatForm, type MessageDetails } from '../shared/ChatTools'

export type SupportTicket = {
  id: number
  kind: 'Support'
  ticketNumber: string
  hasScreenshot?: boolean
  title: string
  lastMessage: string
  lastMessageAt: string
  lastMessageFromSelf: boolean
  employeeName: string
  employeeCode: string
  clientId: number
}

export type SupportMessage = MessageDetails & { id: number; body: string; senderName: string; fromSelf: boolean; createdAt: string }
type SupportTickets = { tickets: SupportTicket[]; hasMore: boolean }
type SupportMessages = { messages: SupportMessage[]; hasMore: boolean }
const path = '/api/communications/frevoone-support'
const messagePath = (ticketId: number) => `${path}/${ticketId}/messages`
const replyEvent = 'hrms:support-replied'
type SupportAlerts = { awaitingReply: number; latestMessageId: number }

export function watchSupportAlerts(onCount: (count: number) => void, onArrival: (id: number) => void) {
  let latest: number | undefined
  let pending: AbortController | undefined
  const refresh = async () => {
    if (pending) return
    const request = new AbortController()
    pending = request
    const result = await getJsonResult<SupportAlerts | null>(`${path}/alerts`, null,
      { signal: request.signal, loader: false, cache: 'no-store', timeoutMs: 10000 })
    if (request.signal.aborted) return
    pending = undefined
    if (!result.ok || !result.data) {
      if (result.status === 401 || result.status === 403) {
        latest = undefined
        onCount(0)
      }
      return
    }
    const { awaitingReply, latestMessageId } = result.data
    if (!Number.isSafeInteger(awaitingReply) || !Number.isSafeInteger(latestMessageId)) return
    onCount(awaitingReply)
    // The initial backlog is silent. Replies can lower the maximum pending ID.
    const incoming = latest !== undefined && latestMessageId > latest
    latest = Math.max(latest ?? 0, latestMessageId)
    if (incoming && awaitingReply > 0) onArrival(latestMessageId)
  }
  const afterReply = () => {
    pending?.abort()
    pending = undefined
    void refresh()
  }
  void refresh()
  const timer = window.setInterval(refresh, 12000)
  window.addEventListener('focus', refresh)
  window.addEventListener(replyEvent, afterReply)
  return () => {
    pending?.abort()
    window.clearInterval(timer)
    window.removeEventListener('focus', refresh)
    window.removeEventListener(replyEvent, afterReply)
  }
}

export function getTicketScreenshot(ticketId: number, signal: AbortSignal) {
  return getBlob(`${path}/${ticketId}/screenshot`, { signal, loader: false, cache: 'no-store' })
}

export function getSupportTickets(query: string, offset: number, clientId: number, signal: AbortSignal) {
  const params = new URLSearchParams({ q: query, offset: String(offset), limit: '40' })
  if (clientId) params.set('clientId', String(clientId))
  return getJsonResult<SupportTickets>(`${path}?${params}`, { tickets: [], hasMore: false }, { signal, loader: false })
}

export function getSupportMessages(ticketId: number, before: number | null, signal: AbortSignal) {
  const params = new URLSearchParams({ limit: '40' })
  if (before) params.set('before', String(before))
  return getJsonResult<SupportMessages>(`${messagePath(ticketId)}?${params}`, { messages: [], hasMore: false }, { signal, loader: false })
}

export function downloadSupportFile(ticketId: number, id: number) {
  return apiRequest(`${path}/${ticketId}/attachments/${id}`, { loader: false, cache: 'no-store' })
}

export async function replyToSupportTicket(ticketId: number, body: string, clientMessageId: string, file?: File) {
  const result = file
    ? await postForm<SupportMessage | null>(`${path}/${ticketId}/attachments`, chatForm(file, body, clientMessageId), null, { loader: false, toast: false, timeoutMs: 120000 })
    : await postJson(messagePath(ticketId), { body, clientMessageId }, null as SupportMessage | null, { loader: false, toast: false })
  if (result.ok && result.data) window.dispatchEvent(new Event(replyEvent))
  return result
}
