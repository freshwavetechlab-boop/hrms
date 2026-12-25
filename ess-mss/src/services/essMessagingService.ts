import { essFetch } from './essApi'
import { chatForm, type MessageDetails } from '../shared/ChatTools'

export type EssPerson = {
  id: number
  employeeId: number | null
  managerUserId: number | null
  name: string
  designation: string
  department: string
  workLocation: string
  isManager: boolean
  canChat: boolean
}

export type EssChatKind = 'Direct' | 'Support'
export type EssChatRecipient = { employeeId: number } | { managerUserId: number }
export type EssSupportClient = { id: number; name: string }
export type EssConversation = {
  id: number
  kind: EssChatKind
  ticketNumber: string | null
  hasScreenshot?: boolean
  title: string
  lastMessage: string | null
  lastMessageAt: string | null
  lastMessageFromSelf: boolean
}

export type EssChatMessage = MessageDetails & {
  id: number
  body: string
  senderName: string
  fromSelf: boolean
  createdAt: string
}

export class EssMessagingError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

async function request<T>(path: string, signal?: AbortSignal, body?: object): Promise<T> {
  const response = await essFetch(path, {
    cache: 'no-store',
    signal,
    ...(body instanceof FormData ? { method: 'POST', body }
      : body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  const data = await response.json().catch(() => null)
  if (!response.ok || data === null) {
    const message = data?.error || data?.message
    throw new EssMessagingError(typeof message === 'string' && message ? message : '', response.status)
  }
  return data as T
}

const chatPath = '/api/ess/chat'
const messagesPath = (id: number) => `${chatPath}/conversations/${id}/messages`

export function getEssPeople(query = '', offset = 0, limit = 24, signal?: AbortSignal) {
  const parameters = new URLSearchParams({ q: query, offset: String(offset), limit: String(limit) })
  return request<{ people: EssPerson[]; hasMore: boolean; clients: EssSupportClient[] }>(`/api/ess/people?${parameters}`, signal)
}

export const essMessaging = {
  conversations: (signal?: AbortSignal, options?: { kind?: EssChatKind; limit: number; offset: number }) => {
    if (!options) return request<EssConversation[]>(`${chatPath}/conversations`, signal)
    const parameters = new URLSearchParams({ limit: String(options.limit), offset: String(options.offset) })
    if (options.kind) parameters.set('kind', options.kind)
    return request<EssConversation[]>(`${chatPath}/conversations?${parameters}`, signal)
  },
  openDirect: (recipient: EssChatRecipient, signal?: AbortSignal) =>
    request<EssConversation>(`${chatPath}/direct`, signal, recipient),
  createTicket: (subject: string, body: string, clientMessageId: string, clientId?: number, signal?: AbortSignal, screenshot?: string) =>
    request<EssConversation>(`${chatPath}/support`, signal, { subject, body, clientMessageId, clientId, screenshot }),
  messages: (id: number, signal?: AbortSignal, before?: number) => {
    const parameters = new URLSearchParams({ limit: '50' })
    if (before !== undefined) parameters.set('before', String(before))
    return request<{ messages: EssChatMessage[]; hasMore: boolean }>(`${messagesPath(id)}?${parameters}`, signal)
  },
  download: (id: number, message: number) =>
    essFetch(`${chatPath}/support/${id}/attachments/${message}`, { cache: 'no-store' }),
  send: (id: number, body: string, clientMessageId: string, signal?: AbortSignal, file?: File) =>
    file ? request<EssChatMessage>(`${chatPath}/support/${id}/attachments`, signal, chatForm(file, body, clientMessageId))
      : request<EssChatMessage>(messagesPath(id), signal, { body, clientMessageId }),
}
