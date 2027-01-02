import { test } from 'node:test'
import assert from 'node:assert/strict'
import { interviewAiErrors, readInterviewSummary, buildInterviewReport } from '../src/services/interviewReviewEvidence.ts'
const event = (id, kind, eventKey, text = '') => ({ id, kind, eventKey, text })

test('retry alone does not hide failed work; durable recovery resolves only its own answer', () => {
  const rows = [event(1, 'ai-error', 'review:7:failed:0'), event(2, 'ai-error', 'review:8:failed:0'), event(3, 'ai-retry', 'retry')]
  assert.equal(interviewAiErrors(rows).active.length, 2)
  rows.push(event(4, 'ai-review', 'review:7'))
  const status = interviewAiErrors(rows)
  assert.equal(status.active[0].eventKey, 'review:8:failed:0'); assert.equal(status.recovered[0].id, 1)
})
test('repeat failures show only the latest message and stay open until a saved review', () => {
  const rows = [event(1, 'ai-error', 'review:7:failed:0'), event(2, 'ai-retry', 'retry'),
    event(3, 'ai-error', 'review:7:failed:2'), event(4, 'ai-error', 'review:8:failed:2')]
  assert.deepEqual(interviewAiErrors(rows).active.map(e => e.id), [3, 4])
  rows.push(event(5, 'ai-review', 'review:7'))
  assert.deepEqual(interviewAiErrors(rows).active.map(e => e.id), [4])
  assert.equal(interviewAiErrors(rows).recovered.length, 2)
})
test('a combined summary resolves only the summary failure, not individual drafts', () => {
  const status = interviewAiErrors([event(1, 'ai-error', 'review:summary:failed:0'), event(2, 'ai-error', 'review:7:failed:0'), event(3, 'ai-summary', 'review:summary')])
  assert.equal(status.active.length, 1); assert.equal(status.active[0].id, 2); assert.equal(status.recovered[0].id, 1)
})
test('malformed or wrong-shaped summary does not crash the review screen', () => {
  for (const body of ['null', '[]', '{', '{}', '{"questionCount":1,"answerCount":1,"unansweredQuestionEventIds":[],"observations":[null]}'])
    assert.equal(readInterviewSummary([event(1, 'ai-summary', 'review:summary', body)]), undefined)
})
test('summary preserves evidence links and zero-answer metadata without inventing an observation', () => {
  const payload = { questionCount: 1, answerCount: 0, unansweredQuestionEventIds: [7], observations: [] }
  const result = readInterviewSummary([event(1, 'ai-summary', 'review:summary', JSON.stringify(payload))])
  assert.equal(result.answerCount, 0); assert.equal(result.unansweredQuestionEventIds[0], 7); assert.equal(result.observations.length, 0)
})

const session = { interviewId: 71, isCandidate: false, status: 'Completed', transcriptionConsent: true,
  questions: [{ id: 4, skill: 'API', evaluationCriteria: 'Cover timeouts and retries.' }, { id: 6, evaluationCriteria: 'Never asked' }] }
const question = { ...event(12, 'question', 'turn:0', 'How would you recover?'), interviewId: 71, source: 'bank:4' }
const answer = { ...event(17, 'answer', 'submitted', 'I retry twice.'), interviewId: 71, questionEventId: 12, actor: 'candidate' }
const note = { kind: 'needsHumanReview', note: 'Clarify timeouts.', questionEventId: 12, answerEventId: 17, evidenceQuote: 'retry twice' }
const review = { ...event(19, 'ai-review', 'review:17', JSON.stringify([note])), interviewId: 71, questionEventId: 12 }

test('a grade recheck replaces only ungraded feedback grounded in the same answer and saved criteria', () => {
  const original = { ...review, source: 'frevopilot', actor: 'ai-assistant' }
  const improved = { ...note, note: 'Retries covered, no timeout given.', criterionQuote: 'timeouts', rubricBand: 'partial' }
  const graded = { ...original, id: 25, eventKey: 'review:17:grade', text: JSON.stringify([improved]) }
  const report = (replacement, first = original) => buildInterviewReport(session, [question, answer, first, replacement])
  assert.deepEqual(report(graded).rows[0].observations, [improved])
  for (const change of [{ id: 18 }, { interviewId: 72 }, { actor: 'candidate' }, { source: 'panel' },
    { questionEventId: 20 }, { eventKey: 'review:17:grade:failed:1' },
    ...[{ criterionQuote: 'absent' }, { evidenceQuote: 'timeout' }, { rubricBand: 'invalid' },
      { answerEventId: 22 }].map(item => ({ text: JSON.stringify([{ ...improved, ...item }]) }))]) {
    assert.deepEqual(report({ ...graded, ...change }).rows[0].observations, [note])
  }
  const prior = { ...improved, note: 'Existing grade.', rubricBand: 'limited' }
  assert.deepEqual(report(graded, { ...original, text: JSON.stringify([prior]) }).rows[0].observations, [prior])
})

test('only asked questions are shown, with the frozen rubric, exact submission and matching AI feedback', () => {
  const followUp = { ...question, id: 18, source: 'ai-bank-followup', text: 'How many attempts?', questionEventId: 12 }
  const report = buildInterviewReport(session, [followUp, answer, question, review])
  assert.equal(report.rows.length, 2)
  assert.equal(report.answered, 1)
  assert.equal(report.reviewed, 1)
  const [first, second] = report.rows
  assert.equal(first.skill, 'API')
  assert.equal(first.answer.text, answer.text)
  assert.equal(first.observations[0].note, note.note)
  assert.equal(first.state, 'clarify')
  assert.equal(second.parentNumber, 1)
  assert.equal(second.expected, session.questions[0].evaluationCriteria)
  assert.equal(second.state, 'unanswered')
  assert.equal(second.observations.length, 0)
})

test('a panel question, partial voice draft and expired response cannot borrow a rubric or answer', () => {
  const report = buildInterviewReport(session, [{ ...question, source: 'panel' }, { ...answer, kind: 'transcript' },
    { ...answer, actor: 'panel:5' }, { ...answer, interviewId: 72 }, { ...answer, kind: 'answer-timeout' }, review])
  assert.equal(report.rows[0].expected, undefined)
  assert.equal(report.rows[0].state, 'timedOut')
  assert.equal(report.answered, 0)
  assert.equal(report.reviewed, 0)
})

test('manual review is explicit for invalid, ungrounded or mislinked feedback', () => {
  for (const text of ['{', '[]', '[null]', ...[{ questionEventId: 18 }, { answerEventId: 22 }, { kind: 'score' },
    { evidenceQuote: 'not in the answer' }].map(change => JSON.stringify([{ ...note, ...change }]))]) {
    const report = buildInterviewReport(session, [question, answer, { ...review, text }])
    assert.equal(report.rows[0].state, 'manual')
    assert.equal(report.reviewed, 0)
  }
})

test('panel verification questions are tied to exact answer and frozen criterion excerpts, including follow-ups', () => {
  const detail = { ...note, criterionQuote: 'timeouts and retries', verificationQuestion: 'How did you choose a timeout?' }
  const reviewed = { ...review, text: JSON.stringify([detail]) }
  const first = buildInterviewReport(session, [question, answer, reviewed]).rows[0]
  assert.equal(first.observations[0].criterionQuote, detail.criterionQuote)
  assert.equal(first.observations[0].verificationQuestion, detail.verificationQuestion)
  const follow = { ...question, id: 20, source: 'ai-bank-followup', questionEventId: 12 }
  const followAnswer = { ...answer, id: 21, questionEventId: 20 }
  const followReview = { ...reviewed, id: 22, questionEventId: 20, eventKey: 'review:21',
    text: JSON.stringify([{ ...detail, questionEventId: 20, answerEventId: 21 }]) }
  assert.equal(buildInterviewReport(session, [question, follow, followAnswer, followReview]).rows[1].state, 'clarify')
  assert.equal(buildInterviewReport(session, [{ ...question, source: 'panel' }, answer, reviewed]).rows[0].state, 'manual')
  for (const change of [
    { criterionQuote: 'Timeouts and retries' }, { criterionQuote: 'Never asked' }, { criterionQuote: {} },
    { criterionQuote: '.' }, { evidenceQuote: '.' },
    { verificationQuestion: 'Why? And how?' }, { verificationQuestion: 'Check https://example.org?' },
    { verificationQuestion: 'First line\nNext line?' }, { verificationQuestion: 'a'.repeat(240) + '?' }, { kind: 'skillEvidence' },
  ]) {
    const invalid = { ...reviewed, text: JSON.stringify([{ ...detail, ...change }]) }
    assert.equal(buildInterviewReport(session, [question, answer, invalid]).rows[0].state, 'manual')
  }
})

test('late feedback resolves the associated failure without exposing evidence in other rooms or to candidates', () => {
  const rows = [question, answer, { ...review, interviewId: 72 }]
  assert.equal(buildInterviewReport(session, rows).rows[0].state, 'pending')
  rows.push({ ...review, id: 18, kind: 'ai-error', eventKey: 'review:17:failed:0' })
  assert.equal(buildInterviewReport(session, rows).rows[0].state, 'failed')
  rows.push(review)
  assert.equal(buildInterviewReport(session, rows).errors.active.length, 0)
  assert.equal(buildInterviewReport({ ...session, isCandidate: true }, rows), null)
  assert.equal(buildInterviewReport({ ...session, transcriptionConsent: false }, rows), null)
})

test('summary shortcuts require the cited excerpt, question and answer to agree', () => {
  const ref = { questionEventId: 12, answerEventId: 17, evidenceQuote: 'retry twice', answeredAtUtc: '2026-01-01T00:00:00Z' }
  const observations = [ref, { ...ref, questionEventId: 11 }, { ...ref, evidenceQuote: 'unverified' }]
    .map(e => ({ kind: 'skillEvidence', note: 'Retry strategy.', evidence: [e] }))
  const text = JSON.stringify({ observations, questionCount: 1, answerCount: 1, unansweredQuestionEventIds: [] })
  const result = buildInterviewReport(session, [question, answer, { ...review, kind: 'ai-summary', eventKey: 'review:summary', text }])
  assert.equal(result.highlights.length, 1)
  assert.equal(result.highlights[0].evidence[0].questionEventId, 12)
})
