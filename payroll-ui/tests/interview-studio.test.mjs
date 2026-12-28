import { test } from 'node:test'
import assert from 'node:assert/strict'
import { issueAt, scenario, seedQuestions, usablePlan } from '../src/services/interviewStudioDraft.ts'

const job = {
  title: 'QA Engineer', experience: '3 years', profile: 'QA', description: 'Verify invoice reconciliation',
  responsibilities: ['Verify invoice reconciliation'], education: [], certifications: ['ISTQB'],
  skills: [{ name: 'SQL', required: true }, { name: 'API testing', required: true }, { name: 'Selenium', required: false }],
  criteria: [{ code: 'requiredSkills', weight: 55 }, { code: 'certifications', weight: 15 }],
}
const seed = (data = job, language = 'en') => seedQuestions(data, 10, 50, language, 'Intermediate')
test('draft reflects JD, ATS, experience and interviewer-only expectations', () => {
  const questions = seed()
  assert.match(questions[0].question, /3 years/)
  assert.ok(questions.some(q => q.question.includes(job.description)))
  assert.ok(questions.some(q => q.skill === 'SQL' && /execution plan/.test(q.evaluationCriteria)))
  assert.ok(questions.some(q => q.question.includes('ISTQB')))
  assert.ok(!questions.some(q => q.skill === 'Selenium'))
  assert.ok(seed({ ...job, criteria: [{ code: 'preferredSkills', weight: 25 }] }).some(q => q.skill === 'Selenium'))
  assert.ok(questions.every((q, i) => !issueAt(questions, i) && q.positionId === 50 && q.clientId === 10))
})
test('Hindi drafts and sparse descriptions produce editable, bounded questions', () => {
  const rows = seed({ ...job, description: '', responsibilities: [], skills: [], experience: '', certifications: [] }, 'hi')
  assert.ok(rows.length >= 1 && rows.every((q,i) => !issueAt(rows,i) && q.language === 'hi' && /[अ-ह]/.test(q.question)))
  const fresh = scenario(job, 'SQL', 'en', 0, 1)
  assert.notEqual(fresh.question, seed().find(q => q.skill === 'SQL').question)
})
test('cleared answers and duplicate questions need attention before save', () => {
  const rows = seed()
  rows[1].evaluationCriteria = ' '
  assert.ok(issueAt(rows, 1))
  rows[1] = { ...rows[0], question: ' ' + rows[0].question.toUpperCase() }
  assert.match(issueAt(rows, 1), /earlier/)
})
test('related QA skills have distinct prompts and expected evidence', () => {
  const topics = ['Functional testing', 'Regression testing', 'API testing', 'Playwright', 'React', 'Excel']
  const rows = seed({ ...job, skills: topics.map(name => ({ name, required: true })) })
    .filter(q => topics.includes(q.skill))
  assert.equal(new Set(rows.map(q => q.evaluationCriteria)).size, topics.length)
  assert.equal(new Set(rows.map(q => q.followUpInstructions)).size, topics.length)
})
test('stale or archived defaults cannot be auto-applied to new rooms', () => {
  const q = { ...seed()[0], id: 12 }
  const configuration = { questionIds: [12], language: q.language, difficulty: q.difficulty }
  assert.ok(usablePlan({ questions: [q], configuration }))
  for (const questions of [[], [{ ...q, isActive: false }], [{ ...q, difficulty: 'Advanced' }], [{ ...q, id: 10 }]]) {
    assert.equal(usablePlan({ questions, configuration }), false)
  }
})
