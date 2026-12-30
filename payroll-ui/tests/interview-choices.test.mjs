import { test } from 'node:test'
import assert from 'node:assert/strict'
import { selectedInterviewChoice, validInterviewChoices } from '../src/services/interviewChoices.ts'
import { buildInterviewReport } from '../src/services/interviewReviewEvidence.ts'

const options = ['0', '₹1,025.50', 'उपलब्ध नहीं', '>=']
const key = { id: -2, questionType: 'MCQ', options, correctOptionIndex: 0, evaluationCriteria: 'Use the saved threshold.' }
const shared = { ...key, id: 41, correctOptionIndex: 3 }
const session = { interviewId: 11, isCandidate: false, status: 'Completed', transcriptionConsent: true, questions: [shared, key] }
const question = { id: 4, interviewId: 11, actor: 'ai-assistant', source: 'bank:-2', kind: 'question', questionType: 'MCQ', options }
const answer = { id: 5, interviewId: 11, actor: 'candidate', kind: 'answer', questionEventId: 4, text: '0' }
const detail = { questionEventId: 4, answerEventId: 5, kind: 'mcqCorrect', note: 'Matches the approved answer.', evidenceQuote: '0' }
const review = { id: 6, interviewId: 11, kind: 'ai-review', source: 'answer-key', questionEventId: 4, eventKey: 'review:5', text: JSON.stringify([detail]) }

test('MCQs accept only an exact selection from a complete question', () => {
  for (const text of options) assert.equal(selectedInterviewChoice(options, text), text)
  for (const text of ['', ' 0', 'A', '0 ', '1', 'A. 0', 'उपलब्ध', 'other']) assert.equal(selectedInterviewChoice(options, text), '')
  for (const invalid of [undefined, null, 'ABCD', [], options.slice(1), [...options, '5'],
    [0, '1', '2', '3'], ['0', '', '2', '3'], ['0', ' ', '2', '3'], ['0', '1', '2', '3'.repeat(301)],
    ['0', '1', '2', 'a\nb'], ['0', '1', '2', 'a\u0000b'], ['0', '1', 'A B', 'Ａ  b'], ['0', '０', '1', '2']]) {
    assert.equal(validInterviewChoices(invalid), false)
    assert.equal(selectedInterviewChoice(invalid, '0'), '')
  }
})

test('a panel sees saved private and job keys, with objective outcomes separate from open feedback', () => {
  const rows = [question, answer, review,
    { ...question, id: 7, source: 'bank:41' }, { ...answer, id: 8, questionEventId: 7, text: options[2] },
    { ...question, id: 9, source: 'bank:41' }, { ...answer, id: 10, questionEventId: 9, kind: 'answer-timeout' },
    { ...question, id: 11, source: 'panel', questionType: 'Open', options: [] },
    { ...question, id: 12, source: 'bank:41' }, { ...answer, id: 13, questionEventId: 12, text: '>=' }]
  const report = buildInterviewReport(session, rows)
  assert.deepEqual(report.mcq, { total: 4, correct: 2, incorrect: 1, unanswered: 1, ungraded: 0 })
  assert.equal(report.reviewed, 0)
  assert.equal(report.answered, 3)
  assert.deepEqual(report.rows.map(row => row.state), ['correct', 'incorrect', 'timedOut', 'unanswered', 'correct'])
  assert.deepEqual(report.rows[0].choice, { selected: 0, correct: 0, feedback: detail.note })
  assert.deepEqual(report.rows[1].choice, { selected: 2, correct: 3 })
  assert.equal(report.rows[2].choice.selected, undefined)
  assert.equal(report.rows[3].choice, undefined)
  assert.equal(report.rows[0].expected, key.evaluationCriteria)
  assert.equal(buildInterviewReport({ ...session, isCandidate: true }, rows), null)
  assert.equal(buildInterviewReport({ ...session, transcriptionConsent: false }, rows), null)
})

test('invalid, stale or missing keys and foreign selections cannot produce a grade', () => {
  for (const [q, a, snapshot] of [
    [question, { ...answer, text: 'not an option' }, key],
    [{ ...question, source: 'bank:-4' }, answer, key],
    [{ ...question, options: options.toReversed() }, answer, key],
    [question, answer, { ...key, correctOptionIndex: null }],
    [question, answer, { ...key, correctOptionIndex: 4 }],
  ]) {
    const report = buildInterviewReport({ ...session, questions: [snapshot] }, [q, a, review])
    assert.equal(report.rows[0].state, 'manual')
    assert.equal(report.rows[0].choice.feedback, undefined)
    assert.equal(report.mcq.ungraded, 1)
  }
  for (const a of [{ ...answer, interviewId: 12 }, { ...answer, actor: 'panel' }, { ...answer, questionEventId: 9 }])
    assert.equal(buildInterviewReport(session, [question, a, review]).rows[0].state, 'unanswered')
})

test('only linked answer-key evidence matching the exact selection can explain a result', () => {
  const changes = [{ kind: 'mcqIncorrect' }, { questionEventId: 1 }, { answerEventId: 7 }, { evidenceQuote: '0 ' }]
  for (const invalid of [{ ...review, source: 'frevopilot' }, { ...review, interviewId: 12 }, { ...review, questionEventId: 3 },
    { ...review, text: '{' }, ...changes.map(change => ({ ...review, text: JSON.stringify([{ ...detail, ...change }]) }))]) {
    const row = buildInterviewReport(session, [question, answer, invalid]).rows[0]
    assert.equal(row.choice.feedback, undefined)
    assert.equal(row.state, 'correct')
    assert.equal(row.observations.length, 0)
  }
  const summary = { questionCount: 1, answerCount: 1, unansweredQuestionEventIds: [], observations: [
    { kind: 'skillEvidence', note: 'Unsupported.', evidence: [{ ...detail, answeredAtUtc: '2026-01-01T00:00:00Z' }] }] }
  const event = { ...review, kind: 'ai-summary', eventKey: 'review:summary', text: JSON.stringify(summary) }
  assert.equal(buildInterviewReport(session, [question, answer, event]).highlights.length, 0)
})
