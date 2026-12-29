import { useCallback, useEffect, useRef, useState } from 'react'
import { apiRequest, apiUrl } from './apiClient'
import type { InterviewMediaGrant } from '../types/internalInterviews'

type GuestCommand = { action: 'ask' | 'join' | 'leave' | 'link' | 'admit' | 'reject' | 'promote' | 'demote' | 'status'; target?: string; name?: string; consent?: boolean; roomTranscript?: boolean }
type Guest = { identity: string; name: string; coHost?: boolean }
export type GuestLobby = {
  state: 'new' | 'waiting' | 'admitted' | 'rejected' | 'left' | 'expired'
  ready: boolean; end: string; recording: boolean; transcript?: boolean; host: boolean; owner: boolean; manageHosts?: boolean
  pending?: Guest[]; guests?: Guest[]; panel?: { id: number; identity: string; coHost: boolean }[]
  link?: string; receipt?: string; requestCode?: string; grant?: InterviewMediaGrant
}

export async function guestRequest(id: number, token: string | undefined, command: GuestCommand, signal: AbortSignal) {
  const path = token === undefined ? '/api/recruitment/internal-interviews/' + id + '/guests'
    : '/api/public/internal-interviews/' + id + '/guest-lobby'
  const headers = new Headers({ 'Content-Type': 'application/json' })
  const options = { method: 'POST', body: JSON.stringify(command), signal, headers }
  let response: Response
  if (token === undefined) response = await apiRequest(path, { ...options, loader: false })
  else {
    headers.set('X-Interview-Token', token)
    response = await fetch(apiUrl(path), { ...options, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' })
  }
  const data = await response.json().catch(() => null)
  if (!response.ok || !data) throw Object.assign(new Error(data?.error || 'Guest lobby unavailable. Try again.'), { status: response.status })
  return data as GuestLobby
}

export function useGuestLobby(id: number, invite?: string, enabled = true) {
  const [lobby, setLobby] = useState<GuestLobby>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [closed, setClosed] = useState(false)
  const token = useRef(invite)
  const pending = useRef<AbortController | null>(null)
  const acting = useRef(false)
  const run = useCallback(async (command: GuestCommand) => {
    const poll = command.action === 'status'
    if (acting.current || (poll && pending.current)) return
    pending.current?.abort()
    const request = new AbortController()
    pending.current = request
    if (!poll) { acting.current = true; setBusy(true); setError('') }
    try {
      const data = await guestRequest(id, token.current, command, AbortSignal.any([request.signal, AbortSignal.timeout(12000)]))
      if (request.signal.aborted) return
      if (data.receipt) token.current = data.receipt
      setLobby(data)
      if (poll) setError(old => old === 'Guest list unavailable. Retrying…' ? '' : old)
      return data
    } catch (problem) {
      if (request.signal.aborted) return
      const status = (problem as { status?: number }).status
      const stop = status === 410 || status === 401 || status === 404 || (poll && (status === 403 || status === 409))
      if (stop) { setClosed(true); setLobby(undefined) }
      setError(poll && !stop ? 'Guest list unavailable. Retrying…' : problem instanceof Error ? problem.message : 'Unable to update guest access.')
    } finally {
      if (pending.current === request) {
        pending.current = null
        if (!poll) { acting.current = false; setBusy(false) }
      }
    }
  }, [id])
  const stopPolling = !enabled || closed || lobby?.state === 'rejected' || lobby?.state === 'left' || lobby?.state === 'expired'
  useEffect(() => {
    if (stopPolling) return
    const first = window.setTimeout(() => void run({ action: 'status' }), 0)
    const timer = window.setInterval(() => void run({ action: 'status' }), 3000)
    return () => { window.clearTimeout(first); window.clearInterval(timer); pending.current?.abort(); pending.current = null }
  }, [run, stopPolling])
  return { lobby, busy, error, closed, run, clearError: () => setError('') }
}
