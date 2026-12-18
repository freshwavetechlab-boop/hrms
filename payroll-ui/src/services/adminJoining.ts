import type { AuthUser } from '../types/payroll'
import { apiRequest } from './apiClient'
import { ensureBrowserSession } from './browserSession'
import type { JoiningOfferChoice } from './joiningOfferService'
import type { CandidateDocumentRequest, CandidateDocumentResult, CandidateDocumentSubmission } from './publicCandidateDocumentService'

type Selection = { link?: string; recipient?: string; offerId?: number }
type Opened = { offers: JoiningOfferChoice[]; request?: CandidateDocumentRequest }
type Operation = Selection & { action: 'session' | 'request' | 'pdf' | 'download' | 'documents' | 'file'; fileId?: string; fields?: [string, FormDataEntryValue][] }
type Reply = CandidateDocumentResult<unknown>
const failure = (status = 0, error = 'Could not check your session. Please try again.'): Reply =>
  ({ ok: false, data: null, status, error })
const rendezvous = () => new SharedWorker(new URL('./adminJoining.worker.ts', import.meta.url), { type: 'module', name: 'frevo-joining' }).port

// Only this fixed set of HRMS operations can run in the signed-in tab. No URL, bearer or owner ID crosses tabs.
async function execute(op: Operation, signal: AbortSignal): Promise<Reply> {
  if (!['session', 'request', 'pdf', 'download', 'documents', 'file'].includes(op.action) || !sessionStorage.getItem('payroll.auth.token')) return failure(403)
  const headers = new Headers()
  if (op.link) headers.set('X-Joining-Link', op.link)
  if (op.recipient) headers.set('X-Joining-Recipient', op.recipient)
  if (op.offerId) headers.set('X-Joining-Offer', String(op.offerId))
  if (op.action === 'file' && op.fileId) headers.set('X-Joining-File', op.fileId)
  const body = op.action === 'documents' ? new FormData() : undefined
  if (body) for (const [key, entry] of op.fields ?? []) body.append(key, entry)
  const response = await apiRequest('/api/recruitment/joining-admin/' + op.action, {
    method: body ? 'POST' : 'GET', headers, body, cache: 'no-store', referrerPolicy: 'no-referrer',
    timeoutMs: body ? 180000 : 30000, loader: false, toast: false, signal,
  })
  if (!response.ok) return failure(response.status, (await response.json().catch(() => null))?.error)
  const data = op.action === 'pdf' || op.action === 'download' || op.action === 'file' ? await response.blob() : op.action === 'session' ? null : await response.json()
  return { ok: true, status: response.status, data, error: '' }
}

function serve(port: MessagePort, signal: AbortSignal) {
  const close = () => { port.postMessage('closed'); port.close() }
  signal.addEventListener('abort', close, { once: true })
  port.onmessage = async ({ data, ports }) => {
    if (data === 'leave') { signal.removeEventListener('abort', close); port.close(); return }
    const reply = ports[0]
    if (!reply || signal.aborted) return
    try {
      const result = await execute(data, signal)
      if (!signal.aborted) reply.postMessage(result)
    } catch { reply.postMessage(failure()) }
    finally { reply.close() }
  }
}

export function registerJoiningTab(user: AuthUser) {
  if (typeof SharedWorker === 'undefined' || window.top !== window) return
  const eligible = user.isActive && !user.mustChangePassword && user.clientId == null
    && user.clientAccessMode === 'Legacy' && user.roles.some(role => role.toLowerCase() === 'super_admin')
  const controller = new AbortController()
  let tab: MessagePort
  try { tab = rendezvous() } catch { return }
  tab.onmessage = event => {
    if (eligible && !controller.signal.aborted && event.data === 'connect' && event.ports[0]) serve(event.ports[0], controller.signal)
  }
  tab.postMessage(eligible ? 'admin' : 'other')
  const stop = () => {
    window.removeEventListener('pagehide', stop)
    window.removeEventListener('payroll:unauthorized', stop)
    controller.abort()
    tab.postMessage('leave')
    tab.close()
  }
  window.addEventListener('pagehide', stop)
  window.addEventListener('payroll:unauthorized', stop)
  return stop
}

function relay(port: MessagePort, op: Operation, signal: AbortSignal): Promise<Reply> {
  return new Promise(resolve => {
    const { port1, port2 } = new MessageChannel()
    const finish = (result: Reply) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      port1.close()
      resolve(result)
    }
    const abort = () => finish(failure())
    const timer = window.setTimeout(abort, op.action === 'session' ? 5000 : op.action === 'documents' ? 190000 : 40000)
    signal.addEventListener('abort', abort, { once: true })
    port1.onmessage = event => finish(event.data)
    port.postMessage(op, [port2])
  })
}

export async function connectJoiningAdmin(signal: AbortSignal, onEnd: () => void) {
  // Only the ESS joining route has a trusted frame-ancestors policy.
  if (window.top !== window && location.pathname !== '/joining-offer') return null
  let port: MessagePort | undefined
  const lifetime = new AbortController()
  let verified = false
  const end = () => {
    if (lifetime.signal.aborted) return
    lifetime.abort()
    port?.postMessage('leave')
    port?.close()
    if (verified && !signal.aborted) onEnd()
  }
  signal.addEventListener('abort', end, { once: true })
  try {
    if (sessionStorage.getItem('payroll.auth.token')) await ensureBrowserSession()
    if (signal.aborted) return null
    if (!sessionStorage.getItem('payroll.auth.token')) {
      if (typeof SharedWorker === 'undefined') return null
      const worker = rendezvous()
      const channel = new MessageChannel()
      port = channel.port1
      port.onmessage = event => { if (event.data === 'closed') end() }
      worker.postMessage('connect', [channel.port2])
      worker.close()
    }
    async function run<T>(op: Operation, abort?: AbortSignal): Promise<CandidateDocumentResult<T>> {
      const stop = abort ? AbortSignal.any([abort, lifetime.signal]) : lifetime.signal
      if (stop.aborted) return failure() as CandidateDocumentResult<T>
      const result = await (port ? relay(port, op, stop) : execute(op, stop)).catch(() => failure())
      if ([401, 403].includes(result.status)) end()
      return (stop.aborted ? failure() : result) as CandidateDocumentResult<T>
    }
    const session = await run({ action: 'session' })
    if (!session.ok || lifetime.signal.aborted) { end(); return null }
    verified = true
    return {
      open: (target: Selection) => run<Opened>({ ...target, action: 'request' }),
      readFile: async (target: Selection, fileId: string, signal: AbortSignal) => {
        const response = await run<Blob>({ ...target, action: 'file', fileId }, signal)
        if (!response.data) throw new Error('Document unavailable')
        return response.data
      },
      readPdf: async (target: Selection, abort: AbortSignal, download = false) => {
        const response = await run<Blob>({ ...target, action: download ? 'download' : 'pdf' }, abort)
        if (!response.data) throw new Error('Could not open this offer letter.')
        return response.data
      },
      submit: (target: Selection, form: FormData) => run<CandidateDocumentSubmission>({
        ...target, action: 'documents', fields: Array.from(form.entries()),
      }),
      check: () => run({ action: 'session' }),
      close: end,
    }
  } catch { end(); return null }
}
export type JoiningAdmin = NonNullable<Awaited<ReturnType<typeof connectJoiningAdmin>>>
