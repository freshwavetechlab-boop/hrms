import { apiRequest, apiUrl, getJson, getJsonResult, postJson } from './apiClient'
import type { ScopedStudioBrief, StudioPlan, StudioSuggestion } from './interviewStudioDraft'
import type { InternalInterviewConfiguration, InternalInterviewContext, InternalInterviewEvent, InternalInterviewView, InterviewMediaGrant, InterviewQuestion, InterviewScorecard } from '../types/internalInterviews'

export const internalInterviewRoot = '/api/recruitment/internal-interviews'
const studio = (id: number, action: string) => `${internalInterviewRoot}/studio/${action}?positionId=${id}`
const quiet = { loader: false, toast: false }
export const suggestRoundQuestion = (id: number, input: { language: string; difficulty: string; index: number; previous: string[]; version?: string; questionType?: InterviewQuestion['questionType'] }, signal: AbortSignal) =>
  postJson(`${internalInterviewRoot}/${id}/round-question`, input, null as InterviewQuestion | null, { ...quiet, signal, timeoutMs: 125000 })
export const getStudioBrief = (id: number, signal: AbortSignal) =>
  getJsonResult<ScopedStudioBrief | null>(studio(id, 'brief'), null, { ...quiet, signal })
export const getStudioPlan = (id: number, signal: AbortSignal) =>
  getJsonResult<StudioPlan | null>(studio(id, 'plan'), null, { ...quiet, signal })
export const saveStudioPlan = (id: number, body: Omit<StudioPlan, 'configuration'> & Pick<InternalInterviewConfiguration, 'mode' | 'answerSeconds' | 'followUpLimit' | 'questionFormat'>) =>
  postJson(studio(id, 'plan'), body, null as StudioPlan | null, quiet)
export const suggestStudioQuestion = (id: number, q: InterviewQuestion, signal: AbortSignal, index = 0, rows: InterviewQuestion[] = []) =>
  postJson(studio(id, 'suggest'), { skill: q.skill, previous: q.question, language: q.language, difficulty: q.difficulty, questionType: q.questionType ?? 'Open',
    index, earlier: rows.filter(row => row !== q).map(row => row.question) },
    null as StudioSuggestion | null, { ...quiet, signal, timeoutMs: 65000 })
export const getInternalInterviewCapabilities = () => getJson(`${internalInterviewRoot}/capabilities`, { enabled: false, canManage: false, acceptingNewSessions: false, speechEnabled: false }, { loader: false, toast: false })
export const getInternalInterviewAccess = (signal: AbortSignal) =>
  getJsonResult<Awaited<ReturnType<typeof getInternalInterviewCapabilities>> | null>(`${internalInterviewRoot}/capabilities`, null, { ...quiet, signal, timeoutMs: 8500 })
export const getInternalInterviewContext = (id: number, signal?: AbortSignal) => getJsonResult(`${internalInterviewRoot}/${id}/context`, null as InternalInterviewContext | null, { ...quiet, signal, timeoutMs: 8500 })
export const checkInterviewCapture = (id: number, recording: boolean, transcript: boolean, language: string, signal: AbortSignal) => {
  const params = new URLSearchParams({ recording: String(recording), transcript: String(transcript), language })
  return getJsonResult(`${internalInterviewRoot}/${id}/capture-check?${params}`, { available: false },
    { ...quiet, signal, cache: 'no-store', timeoutMs: 12000 })
}
export const getInterviewQuestions = (positionId: number) => getJsonResult(`${internalInterviewRoot}/questions?positionId=${positionId}`, [] as InterviewQuestion[], { loader: false, toast: false })
export const saveInterviewQuestion = (question: InterviewQuestion) => postJson(`${internalInterviewRoot}/questions`, question, null as InterviewQuestion | null, { loader: false })
export const configureInternalInterview = (id: number, configuration: InternalInterviewConfiguration, roundQuestions: InterviewQuestion[] = []) =>
  postJson(`${internalInterviewRoot}/${id}/configuration`, { ...configuration, roundQuestions: configuration.mode === 'Human' ? [] : roundQuestions }, null as InternalInterviewView | null, { loader: false })
export const issueInterviewLink = (id: number) => postJson(`${internalInterviewRoot}/${id}/link`, {}, null as { url: string; expiresAtUtc: string } | null, { loader: false })
export const currentCandidateLink = (id: number) => postJson(`${internalInterviewRoot}/${id}/candidate-link`, {}, null as { url: string } | null, quiet)

export class InterviewSessionError extends Error {
  readonly status: number
  constructor(message: string, status: number) { super(message); this.status = status }
}

export class InterviewSessionClient {
  readonly id: number
  private token?: string
  constructor(id: number, token?: string) { this.id = id; this.token = token }
  get root() { return this.token === undefined ? `${internalInterviewRoot}/${this.id}` : `/api/public/internal-interviews/${this.id}` }
  private async request<T>(path: string, body?: unknown, keepalive = false): Promise<T> {
    const headers = new Headers({ 'Content-Type': 'application/json' })
    if (this.token !== undefined) headers.set('X-Interview-Token', this.token)
    const options = { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) }
    // Candidate authorization is independent of admin cookies/token; never log out a signed-in HR user.
    const response = this.token === undefined
      ? await apiRequest(this.root + path, { ...options, loader: false, timeoutMs: path === '/command' || path === '/extend' ? 45000 : 15000 })
      : await fetch(apiUrl(this.root + path), { ...options, keepalive, credentials: 'omit', signal: AbortSignal.timeout(15000) })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw new InterviewSessionError(data?.error || `Interview request failed (${response.status}).`, response.status)
    if (path === '' && (!data || typeof data.status !== 'string' || data.interviewId !== this.id))
      throw new InterviewSessionError('Room status was incomplete. Retrying…', 502)
    return data as T
  }
  status() { return this.request<InternalInterviewView>('') }
  scorecard() { return this.request<InterviewScorecard>('/scorecard') }
  events(after = 0) { return this.request<InternalInterviewEvent[]>(`/events?after=${after}`) }
  consent(recording: boolean, transcription: boolean, noticeVersion: string, roomTranscript = false) { return this.request<InternalInterviewView>('/consent', { recording, transcription, noticeVersion, roomTranscript }) }
  command(action: string, revision: number, sectionSkill?: string) { return this.request<InternalInterviewView>('/command', { action, revision, sectionSkill }) }
  questionAccess(revision: number, accept: boolean, camera: boolean, screen: boolean, displaySurface?: string) {
    return this.request<InternalInterviewView>('/question-access', { revision, accept, camera, screen, displaySurface })
  }
  extend(revision: number, minutes: number) { return this.request<InternalInterviewView>('/extend', { revision, minutes }) }
  resetSchedule(revision: number) { return this.request<InternalInterviewView>('/schedule-reset', { revision }) }
  join() { return this.request<InterviewMediaGrant>('/join', {}) }
  retryAi(recheck = false) { return this.request<{ message: string }>(recheck ? '/ai-retry?recheck=true' : '/ai-retry', {}) }
  recordings() { return this.request<InterviewRecording[]>('/recordings') }
  async recordingSource(recordingId: string) {
    if (this.token !== undefined) throw new Error('Recording replay requires a panel/HR login.')
    // Native video cannot attach the tab's owner header. A scoped playback ticket keeps range streaming
    // without exposing login credentials or downloading a potentially multi-gigabyte file into memory.
    const ticket = await this.request<{ url: string }>(`/recordings/${encodeURIComponent(recordingId)}/playback-ticket`, {})
    const source = new URL(apiUrl(ticket.url), window.location.origin)
    if (source.origin !== new URL(apiUrl('/'), window.location.origin).origin
      || !source.pathname.startsWith('/api/public/internal-interviews/')) throw new Error('The recording playback URL is invalid.')
    return source.toString()
  }
  async transcribe(questionId: number, audio: Blob, signal?: AbortSignal) {
    if (this.token === undefined) throw new Error('Candidate authorization is required for voice input.')
    const response = await fetch(apiUrl(`${this.root}/speech/transcribe/${questionId}`), { method: 'POST', credentials: 'omit',
      headers: { 'X-Interview-Token': this.token, 'Content-Type': audio.type.split(';')[0] }, body: audio, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(100000)]) : AbortSignal.timeout(100000) })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw new InterviewSessionError(data.error || 'Voice parsing failed. No answer was submitted.', response.status)
    return data as { text: string; draft: boolean; audioReceipt?: string }
  }
  async submitVoiceAnswer(text: string, questionId: number, clips: InterviewVoiceClip[], eventKey: string) {
    if (this.token === undefined) throw new Error('Only the candidate can submit a spoken answer.')
    const form = new FormData()
    form.set('eventKey', eventKey)
    form.set('text', text)
    clips.forEach(({ audio, receipt }, index) => {
      form.append('clip', audio, 'voice')
      form.set('receipt' + index, receipt)
    })
    const response = await fetch(apiUrl(`${this.root}/speech/answer/${questionId}`), {
      method: 'POST', credentials: 'omit', headers: { 'X-Interview-Token': this.token },
      body: form, signal: AbortSignal.timeout(60000),
    })
    const result = await response.json().catch(() => null)
    if (!response.ok || result?.kind !== 'answer' || result.questionEventId !== questionId)
      throw new InterviewSessionError(result?.error || 'Could not confirm your voice answer. Check your connection and retry.', response.status)
    return result as InternalInterviewEvent
  }
  async clarify(eventId: number, signal: AbortSignal) {
    if (this.token === undefined) throw new Error('Candidate authorization is required.')
    const response = await fetch(apiUrl(`${this.root}/speech/clarify/${eventId}`), { method: 'POST', credentials: 'omit',
      headers: { 'X-Interview-Token': this.token }, signal: AbortSignal.any([signal, AbortSignal.timeout(16000)]) })
    const data = await response.json().catch(() => ({}))
    if (!response.ok || typeof data.text !== 'string' || !data.text.trim())
      throw new InterviewSessionError(data.error || 'Cannot simplify this question. Replay it or ask the panel.', response.status)
    return data.text as string
  }
  async speak(eventId: number, signal?: AbortSignal, clarified = false) {
    if (this.token === undefined) throw new Error('Candidate authorization is required for local voice.')
    const response = await fetch(apiUrl(`${this.root}/speech/question/${eventId}${clarified ? '?clarified=true' : ''}`), { credentials: 'omit', headers: { 'X-Interview-Token': this.token }, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(100000)]) : AbortSignal.timeout(100000) })
    if (!response.ok) { const data = await response.json().catch(() => ({})); throw new InterviewSessionError(data.error || 'Local voice is unavailable. Read the question on screen.', response.status) }
    return response.blob()
  }
  event(kind: string, text = '', questionEventId?: number, offsetMs?: number, eventKey: string = crypto.randomUUID()) {
    return this.request<InternalInterviewEvent>('/events', { eventKey, kind, text, questionEventId, offsetMs }, kind === 'page-exit' || kind === 'visibility-hidden' || kind === 'question-hidden' || kind === 'question-window' || kind === 'blur')
  }
}
export type InterviewVoiceClip = { audio: Blob; receipt: string }
export type InterviewRecording = { id: string; interviewId: number; status: string; contentType: string; sizeBytes: number; startedAtUtc: string; endedAtUtc?: string; answerEventId?: number | null; clipIndex?: number | null }
