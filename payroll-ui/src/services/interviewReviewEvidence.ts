import type { InternalInterviewEvent, InternalInterviewView } from '../types/internalInterviews'

export type InterviewSummaryEvidence = { questionEventId: number; answerEventId: number; answeredAtUtc: string; evidenceQuote: string }
export type InterviewSummaryObservation = { kind: string; note: string; evidence: InterviewSummaryEvidence[] }
export type InterviewDraftSummary = { questionCount: number; answerCount: number; unansweredQuestionEventIds: number[]; observations: InterviewSummaryObservation[] }

export function readInterviewSummary(events: InternalInterviewEvent[]): InterviewDraftSummary | undefined {
  const event = events.find(e => e.kind === 'ai-summary')
  if (!event) return undefined
  try {
    const result = JSON.parse(event.text) as InterviewDraftSummary
    if (!Number.isInteger(result.questionCount) || !Number.isInteger(result.answerCount)
      || !Array.isArray(result.unansweredQuestionEventIds) || !Array.isArray(result.observations)) return undefined
    if (!result.observations.every(item => typeof item?.note === 'string' && typeof item.kind === 'string'
      && Array.isArray(item.evidence) && item.evidence.every(e => Number.isInteger(e?.answerEventId)
        && Number.isInteger(e.questionEventId) && typeof e.answeredAtUtc === 'string' && typeof e.evidenceQuote === 'string'))) return undefined
    return result
  } catch { return undefined }
}

// Keep failed attempts in the audit, but a later durable success resolves the current warning.
// A retry request alone is NOT success; one answer's recovery cannot hide another failure.
export function interviewAiErrors(events: InternalInterviewEvent[]) {
  const errors = events.filter(e => e.kind === 'ai-error')
  const resolved = (error: InternalInterviewEvent) => {
    const separator = error.eventKey.indexOf(':failed:')
    return separator > 0 && events.some(e => e.id > error.id && e.eventKey === error.eventKey.slice(0, separator)
      && ['ai-review', 'ai-summary', 'question', 'questions-finished'].includes(e.kind))
  }
  return { active: errors.filter(e => !resolved(e)), recovered: errors.filter(resolved) }
}

type AnswerObservation = Omit<InterviewSummaryEvidence, 'answeredAtUtc'> & { kind: string; note: string }
const allowedObservations = new Set(['answerSummary', 'skillEvidence', 'needsHumanReview', 'inconsistency'])
export type ReviewState = 'unanswered' | 'timedOut' | 'pending' | 'failed' | 'manual' | 'ready' | 'clarify' | 'live'
export type InterviewReportRow = {
  number: number
  question: InternalInterviewEvent
  parentNumber?: number
  skill?: string
  expected?: string
  answer?: InternalInterviewEvent
  observations: AnswerObservation[]
  state: ReviewState
}

function answerObservations(review: InternalInterviewEvent, answer: InternalInterviewEvent): AnswerObservation[] {
  if (review.questionEventId !== answer.questionEventId) return []
  try {
    const data: unknown = JSON.parse(review.text)
    if (!Array.isArray(data)) return []
    return data.filter(item => item?.questionEventId === answer.questionEventId && item.answerEventId === answer.id
      && allowedObservations.has(item.kind) && typeof item.note === 'string' && item.note.trim()
      && typeof item.evidenceQuote === 'string' && item.evidenceQuote.trim() && answer.text.includes(item.evidenceQuote))
  } catch { return [] }
}

// Use the session's frozen rubric and actual question order. Bank order, text matches and
// draft transcripts cannot identify which question was asked or which answer was submitted.
export function buildInterviewReport(view: InternalInterviewView, events: InternalInterviewEvent[]) {
  if (view.isCandidate || !view.transcriptionConsent) return null
  const room = events.filter(e => e.interviewId === view.interviewId)
  const errors = interviewAiErrors(room)
  const failed = new Set(errors.active.map(e => e.eventKey.split(':failed:')[0]))
  const bank = new Map(view.questions?.map(q => ['bank:' + q.id, q]))
  const questions = room.filter(e => e.kind === 'question').sort((a, b) => a.id - b.id)
  const asked = new Map(questions.map((q, i) => [q.id, { event: q, number: i + 1 }]))
  const answers = new Map(room.filter(e => e.kind === 'answer' && e.actor === 'candidate').map(e => [e.questionEventId, e]))
  const timedOut = new Set(room.filter(e => e.kind === 'answer-timeout').map(e => e.questionEventId))
  const reviews = new Map(room.filter(e => e.kind === 'ai-review').map(e => [e.eventKey, e]))
  const rows = questions.map((question, i): InterviewReportRow => {
    const parent = question.questionEventId ? asked.get(question.questionEventId) : undefined
    const reference = bank.get((parent?.event ?? question).source)
    const answer = answers.get(question.id)
    const key = 'review:' + answer?.id
    const review = reviews.get(key)
    const observations = review && answer ? answerObservations(review, answer) : []
    const needsPanel = observations.some(item => item.kind === 'needsHumanReview' || item.kind === 'inconsistency')
    const state = !answer ? timedOut.has(question.id) ? 'timedOut' : 'unanswered'
      : view.status !== 'Completed' ? 'live'
      : !review ? failed.has(key) ? 'failed' : 'pending'
      : !observations.length ? 'manual' : needsPanel ? 'clarify' : 'ready'
    return { number: i + 1, question, parentNumber: parent?.number, skill: reference?.skill,
      expected: reference?.evaluationCriteria?.trim(), answer, observations, state }
  })
  const summary = readInterviewSummary(room)
  const highlights = summary?.observations.filter(item => item.evidence.length && item.evidence.every(ref => {
    const answer = answers.get(ref.questionEventId)
    return asked.has(ref.questionEventId) && answer?.id === ref.answerEventId && ref.evidenceQuote.trim() && answer.text.includes(ref.evidenceQuote)
  })) ?? []
  return { rows, errors, highlights, summaryReceived: room.some(e => e.kind === 'ai-summary'),
    summaryFailed: failed.has('review:summary'), answered: rows.filter(row => row.answer).length,
    reviewed: rows.filter(row => row.observations.length).length }
}
