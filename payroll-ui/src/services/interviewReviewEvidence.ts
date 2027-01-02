import type { InternalInterviewEvent, InternalInterviewView, InterviewQuestion } from '../types/internalInterviews'
import { validInterviewChoices } from './interviewChoices.ts'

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
  // A second failed attempt replaces the previous message for that work item.
  // Keep the underlying events for the timeline and recovered history.
  const active = new Map<string, InternalInterviewEvent>()
  const recovered: InternalInterviewEvent[] = []
  for (const error of errors) {
    if (resolved(error)) { recovered.push(error); continue }
    const key = error.eventKey.split(':failed:')[0]
    if ((active.get(key)?.id ?? -1) < error.id) active.set(key, error)
  }
  return { active: [...active.values()], recovered }
}

type AnswerObservation = Omit<InterviewSummaryEvidence, 'answeredAtUtc'> & {
  kind: string; note: string; criterionQuote?: string; verificationQuestion?: string; rubricBand?: string
}
const gradedBands = new Set(['offTopic', 'contradicted', 'limited', 'partial', 'substantial', 'complete'])
const hasGrade = (first?: AnswerObservation) => !!first?.criterionQuote && gradedBands.has(first.rubricBand ?? '')
const allowedObservations = new Set(['answerSummary', 'skillEvidence', 'needsHumanReview', 'inconsistency'])
const needsVerification = (kind: string) => kind === 'needsHumanReview' || kind === 'inconsistency'
export type ReviewState = 'unanswered' | 'timedOut' | 'pending' | 'failed' | 'manual' | 'ready' | 'clarify' | 'live' | 'correct' | 'incorrect'
type ChoiceResult = { selected?: number; correct?: number; feedback?: string }
export type InterviewReportRow = {
  number: number
  question: InternalInterviewEvent
  parentNumber?: number
  skill?: string
  expected?: string
  choice?: ChoiceResult
  answer?: InternalInterviewEvent
  observations: AnswerObservation[]
  state: ReviewState
}

// The approved key is part of the panel's room snapshot. A review event can
// explain a match but must never determine or override it.
function choiceResult(question: InternalInterviewEvent, reference?: InterviewQuestion,
  answer?: InternalInterviewEvent, review?: InternalInterviewEvent): ChoiceResult | undefined {
  if (question.questionEventId || (question.questionType !== 'MCQ' && reference?.questionType !== 'MCQ')) return
  const options = question.options
  const saved = reference?.options
  const key = reference?.correctOptionIndex
  if (!validInterviewChoices(options) || reference?.questionType !== 'MCQ' || !validInterviewChoices(saved)
    || !options.every((option, i) => option === saved[i])
    || key == null || !Number.isInteger(key) || key < 0 || key >= options.length) return {}
  const result: ChoiceResult = { correct: key }
  if (!answer || !options.includes(answer.text)) return result
  result.selected = options.indexOf(answer.text)
  if (review?.source !== 'answer-key' || review.questionEventId !== question.id) return result
  try {
    const data = JSON.parse(review.text)
    const item = Array.isArray(data) && data.length === 1 ? data[0] : null
    if (item?.questionEventId === question.id && item.answerEventId === answer.id && item.evidenceQuote === answer.text
      && item.kind === (key === result.selected ? 'mcqCorrect' : 'mcqIncorrect')
      && typeof item.note === 'string' && item.note.length <= 600) result.feedback = item.note.trim()
  } catch { /* An incomplete review cannot change the saved choices. */ }
  return result
}

function answerObservations(review: InternalInterviewEvent, answer: InternalInterviewEvent, criterion?: string): AnswerObservation[] {
  if (review.questionEventId !== answer.questionEventId) return []
  try {
    const data: unknown = JSON.parse(review.text)
    if (!Array.isArray(data)) return []
    return data.filter(item => item?.questionEventId === answer.questionEventId && item.answerEventId === answer.id
      && allowedObservations.has(item.kind) && typeof item.note === 'string' && item.note.trim() && item.note.length <= 600
      && typeof item.evidenceQuote === 'string' && item.evidenceQuote.length <= 600
      && /[\p{L}\p{Nd}]/u.test(item.evidenceQuote) && answer.text.includes(item.evidenceQuote)
      && (item.criterionQuote === undefined || (typeof item.criterionQuote === 'string' && /[\p{L}\p{Nd}]/u.test(item.criterionQuote)
        && item.criterionQuote.length <= 240 && criterion?.includes(item.criterionQuote)))
      && (item.verificationQuestion === undefined || (needsVerification(item.kind) && typeof item.verificationQuestion === 'string'
        && /^[^?\n\r<>{}]{5,239}\?$/.test(item.verificationQuestion) && !item.verificationQuestion.includes('://'))))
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
    const choice = choiceResult(question, reference, answer, review)
    let observations = !choice && review && review.source !== 'answer-key' && answer
      ? answerObservations(review, answer, reference?.evaluationCriteria) : []
    // A second pass can supply missing evidence. Retain the original note if
    // the new review cannot be tied to this answer and its frozen criterion.
    const recheck = reviews.get(key + ':grade')
    if (!choice && !question.questionEventId && answer && reference && review && !hasGrade(observations[0])
      && review.source === 'frevopilot' && review.actor === 'ai-assistant' && review.questionEventId === question.id
      && review.id > answer.id && recheck?.source === 'frevopilot' && recheck.actor === 'ai-assistant' && recheck.id > review.id) {
      const updated = answerObservations(recheck, answer, reference.evaluationCriteria)
      if (hasGrade(updated[0])) observations = updated
    }
    const needsPanel = observations.some(item => needsVerification(item.kind))
    const state = !answer ? timedOut.has(question.id) ? 'timedOut' : 'unanswered'
      : choice ? choice.selected == null ? 'manual' : choice.selected === choice.correct ? 'correct' : 'incorrect'
      : view.status !== 'Completed' ? 'live'
      : !review ? failed.has(key) ? 'failed' : 'pending'
      : !observations.length ? 'manual' : needsPanel ? 'clarify' : 'ready'
    return { number: i + 1, question, parentNumber: parent?.number, skill: reference?.skill,
      expected: reference?.evaluationCriteria?.trim(), answer, observations, state, choice }
  })
  const choices = rows.filter(row => row.choice)
  const mcq = {
    total: choices.length, correct: choices.filter(row => row.state === 'correct').length,
    incorrect: choices.filter(row => row.state === 'incorrect').length,
    unanswered: choices.filter(row => !row.answer).length, ungraded: choices.filter(row => row.state === 'manual').length,
  }
  const summary = readInterviewSummary(room)
  const highlights = summary?.observations.filter(item => item.evidence.length && item.evidence.every(ref => {
    const answer = answers.get(ref.questionEventId)
    return asked.has(ref.questionEventId) && !choices.some(row => row.question.id === ref.questionEventId)
      && answer?.id === ref.answerEventId && ref.evidenceQuote.trim() && answer.text.includes(ref.evidenceQuote)
  })) ?? []
  return { rows, errors, highlights, mcq, summaryReceived: room.some(e => e.kind === 'ai-summary'),
    summaryFailed: failed.has('review:summary'), answered: rows.filter(row => row.answer).length,
    reviewed: rows.filter(row => row.observations.length).length }
}
