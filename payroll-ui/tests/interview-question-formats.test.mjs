import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  answerFields, clearedQuestion, formatIssue, issueAt, matchesFormat, nextQuestionType, roomConfiguration,
  roomQuestionSeeds, seedQuestions, suggestedQuestion, usablePlan,
} from '../src/services/interviewStudioDraft.ts'

const job = { title: 'QA Engineer', experience: '', description: '', skills: [{ name: 'SQL', required: true }],
  education: [], certifications: [], responsibilities: [], criteria: [] }
const open = { id: 11, positionId: 50, clientId: 10, language: 'en', difficulty: 'Intermediate', isActive: true,
  skill: 'SQL', question: 'How do you verify a query?', evaluationCriteria: 'Compare row counts.', followUpInstructions: 'Which rows?' }
const choice = { ...open, id: 12, question: 'Which SQL keyword orders rows?', questionType: 'MCQ',
  followUpInstructions: '', options: ['ORDER BY', 'UNION', 'SELECT', 'WHERE'], correctOptionIndex: 0, evaluationCriteria: 'ORDER BY sorts the result.' }

test('studio and job bank request the selected format, with editable MCQ topics and no invented keys', () => {
  for (const language of ['en', 'hi']) {
    for (const format of ['Open', 'MCQ', 'Mixed']) {
      const studio = seedQuestions(job, 10, 50, language, 'Intermediate', format)
      const bank = roomQuestionSeeds(job, 10, 50, language, 'Intermediate', 40, format)
      assert.equal(bank.length, 40)
      for (const rows of [studio, bank]) {
        assert.equal(formatIssue(format, rows), '')
        rows.forEach((row, i) => {
          const type = format === 'Mixed' ? (i % 2 ? 'Open' : 'MCQ') : format
          assert.equal(row.questionType, type)
          assert.equal(nextQuestionType(format, rows.slice(0, i)), type)
          assert.ok(row.skill)
          if (type === 'MCQ') {
            assert.equal(row.followUpInstructions, '')
            assert.equal(row.correctOptionIndex, null)
            assert.ok(issueAt(rows, i))
          } else assert.equal(issueAt(rows, i), '')
        })
      }
    }
  }
  const mixed = roomQuestionSeeds(job, 10, 50, 'en', 'Expert', 1, 'Mixed')
  assert.deepEqual(mixed.map(q => q.questionType), ['MCQ', 'Open'])
})

test('open legacy rows, mixed bank and private round questions respect the actual question limit', () => {
  assert.equal(matchesFormat('Open', open), true)
  assert.equal(matchesFormat('MCQ', open), false)
  assert.equal(matchesFormat('Open', choice), false)
  assert.equal(nextQuestionType('Mixed', [open, open]), 'MCQ')
  assert.equal(nextQuestionType('Mixed', [choice, choice]), 'Open')
  assert.ok(formatIssue('Mixed', [open, open, choice], 2))
  assert.ok(formatIssue('Mixed', [choice]))
  assert.ok(formatIssue('Open', [open, choice]))
  assert.ok(formatIssue('MCQ', [choice, open]))
  assert.equal(formatIssue('Mixed', [open, { ...choice, id: -2 }]), '')
})

test('MCQs require four distinct options, a valid zero-based key, criteria and no follow-ups', () => {
  for (const correctOptionIndex of [0, 1, 2, 3]) assert.equal(issueAt([{ ...choice, correctOptionIndex }], 0), '')
  for (const correctOptionIndex of [undefined, null, -1, 4, 1.5, '0']) assert.ok(issueAt([{ ...choice, correctOptionIndex }], 0))
  for (const options of [
    undefined, [], ['One', 'Two', 'Three'], ['One', 'Two', 'Three', 'Four', 'Five'],
    ['One', 'Two', 'Three', ' '], ['A B', ' a  b ', 'C', 'D'], ['A', 'Ａ', 'C', 'D'], ['A', 'B', 'C', 'Y'.repeat(301)],
  ]) assert.ok(issueAt([{ ...choice, options }], 0))
  assert.ok(issueAt([{ ...choice, followUpInstructions: 'Why?' }], 0))
  assert.ok(issueAt([{ ...choice, evaluationCriteria: '' }], 0))
  assert.ok(issueAt([{ ...open, correctOptionIndex: 0 }], 0))
  assert.ok(issueAt([{ ...open, options: choice.options }], 0))
  assert.equal(issueAt([{ ...open, options: null, correctOptionIndex: null }], 0), '')
})

test('regeneration validates the complete new answer key, preserves job scope and ignores unfinished siblings', () => {
  const seed = { ...open, ...clearedQuestion('MCQ') }
  const generated = suggestedQuestion(seed, { ...choice, positionId: 99, clientId: 77 }, [seed, seed])
  assert.equal(generated.id, seed.id)
  assert.equal(generated.positionId, seed.positionId)
  assert.equal(generated.clientId, seed.clientId)
  assert.equal(generated.correctOptionIndex, 0)
  assert.deepEqual(generated.options, choice.options)
  assert.equal(suggestedQuestion(choice, { ...choice, question: 'New?', correctOptionIndex: undefined }, [choice]), undefined)
  assert.equal(suggestedQuestion(choice, { ...choice, question: 'New?', options: undefined }, [choice]), undefined)
  assert.equal(suggestedQuestion(choice, open, [choice]), undefined)
  assert.equal(suggestedQuestion(choice, { ...choice, question: choice.question.toLowerCase() }, [choice]), undefined)
  assert.equal(suggestedQuestion(open, { ...open, options: null }, []).question, open.question)
})

test('clearing or switching question type drops stale choices, answer keys and follow-ups', () => {
  const cleared = { ...choice, ...clearedQuestion('MCQ') }
  assert.deepEqual(cleared.options, ['', '', '', ''])
  assert.equal(cleared.correctOptionIndex, null)
  assert.equal(cleared.question, '')
  assert.equal(cleared.evaluationCriteria, '')
  const switched = { ...choice, ...answerFields('Open') }
  assert.deepEqual(switched.options, [])
  assert.equal(switched.correctOptionIndex, null)
  assert.equal(issueAt([switched], 0), '')
  assert.equal(({ ...open, ...answerFields('MCQ') }).followUpInstructions, '')
})

test('restoring a job default requires valid choices, the saved order and matching question types', () => {
  const configuration = { mode: 'AI', questionFormat: 'Mixed', questionIds: [12, 11], maxQuestions: 2,
    language: 'en', difficulty: 'Intermediate', followUpLimit: 2 }
  const plan = { configuration, questions: [choice, open] }
  assert.equal(usablePlan(plan), true)
  for (const questions of [[open, choice], [choice], [{ ...choice, correctOptionIndex: null }, open],
    [{ ...choice, isActive: false }, open], [{ ...open, id: 12, question: 'Another?' }, open]]) {
    assert.equal(usablePlan({ ...plan, questions }), false)
  }
  assert.equal(usablePlan({ ...plan, configuration: { ...configuration, maxQuestions: 1 } }), false)
  assert.equal(roomConfiguration(configuration).followUpLimit, 2)
  assert.equal(roomConfiguration({ ...configuration, mode: 'Hybrid', questionFormat: 'MCQ' }).followUpLimit, 0)
  const human = roomConfiguration({ ...configuration, mode: 'Human', questionFormat: 'MCQ' })
  assert.equal(human.questionFormat, 'Open')
  assert.deepEqual(human.questionIds, [])
})
