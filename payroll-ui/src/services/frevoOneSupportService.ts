import { getJsonResult, postJson } from './apiClient'

export type SupportTicket = {
  id: number
  kind: 'Support'
  ticketNumber: string
  title: string
  lastMessage: string
  lastMessageAt: string
  lastMessageFromSelf: boolean
  employeeName: string
  employeeCode: string
  clientId: number
}

export type SupportMessage = { id: number; body: string; senderName: string; fromSelf: boolean; createdAt: string }
type SupportTickets = { tickets: SupportTicket[]; hasMore: boolean }
type SupportMessages = { messages: SupportMessage[]; hasMore: boolean }
const path = '/api/communications/frevoone-support'
const messagePath = (ticketId: number) => `${path}/${ticketId}/messages`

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

export function replyToSupportTicket(ticketId: number, body: string, clientMessageId: string) {
  return postJson(messagePath(ticketId), { body, clientMessageId }, null as SupportMessage | null, { loader: false, toast: false })
}
