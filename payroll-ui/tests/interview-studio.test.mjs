import { test } from 'node:test'
import assert from 'node:assert/strict'
import { belongsToJob, interviewLevels, issueAt, questionShare, roomConfiguration, roomQuestionSeeds, scenario, seedQuestions, suggestedQuestion, usablePlan } from '../src/services/interviewStudioDraft.ts'

const job = {
  title: 'QA Engineer', experience: '3 years', profile: 'QA', description: 'Verify invoice reconciliation',
  responsibilities: ['Verify invoice reconciliation'], education: [], certifications: ['ISTQB'],
  skills: [{ name: 'SQL', required: true }, { name: 'API testing', required: true }, { name: 'Selenium', required: false }],
  criteria: [{ code: 'requiredSkills', weight: 55 }, { code: 'certifications', weight: 15 }],
}
const seed = (data = job, language = 'en') => seedQuestions(data, 10, 50, language, 'Intermediate')
test('job priorities are editable relative weights and stay with the question after regeneration', () => {
  const qa = seed({ ...job, skills: [{ name: 'SQL', required: true, weight: 45 }, { name: 'QA', required: true }] })
  const sql = qa.find(q => q.skill === 'SQL'), qaTopic = qa.find(q => q.skill === 'QA')
  assert.equal(sql.questionWeight, 45)
  assert.equal(qaTopic.questionWeight, 20)
  assert.equal(qa.find(q => q.skill === 'ISTQB').questionWeight, 15)
  assert.equal(qa.find(q => q.skill === 'Experience').questionWeight, 10)
  assert.equal(questionShare(sql, [sql, qaTopic]), 69.2)
  assert.equal(questionShare({}, [{}, {}]), 50)
  const updated = suggestedQuestion({ ...sql, questionWeight: 75 }, { ...sql, question: 'New prompt?', questionWeight: 1 }, qa)
  assert.equal(updated.questionWeight, 75)
  for (const questionWeight of [-1, 0, 3.5, 101]) assert.match(issueAt([{ ...sql, questionWeight }], 0), /weight/)
})
test('switching from software testing to MBA Sales uses only this job and client', () => {
  const qa = seed()
  const sales = { ...job, title: 'MBA Sales Executive', skills: [], education: ['MBA'], certifications: [],
    responsibilities: [], description: '', profile: 'Sales' }
  const next = roomQuestionSeeds(sales, 10, 51, 'en', 'Intermediate', 8)
  assert.equal(qa.some(q => belongsToJob(q, 10, 51)), false)
  assert.equal(next.some(q => belongsToJob(q, 12, 51)), false)
  assert.ok(next.every((q, i) => belongsToJob(q, 10, 51) && !issueAt(next, i)))
  assert.ok(next.some(q => q.question.includes('price')))
  assert.doesNotMatch(JSON.stringify(next), /SQL|Selenium|database|integration test|QA Engineer/i)
  assert.doesNotMatch(scenario(sales, 'Sales automation', 'en', 0, 0).question, /CI|flaky|test case/i)
  assert.match(scenario(job, 'Automation', 'en', 0, 0).question, /CI/)
})
test('human mode saves only the language and safe defaults even after editing AI options', () => {
  const fields = { mode: 'Human', language: 'hi', difficulty: 'Expert', maxQuestions: 25, followUpLimit: 3, answerSeconds: 30,
    questionIds: [11], recordingEnabled: true, transcriptionEnabled: true }
  const human = roomConfiguration(fields)
  assert.equal(human.language, 'hi')
  assert.deepEqual(human.questionIds, [])
  assert.equal(human.recordingEnabled, true)
  assert.equal(roomConfiguration({ ...fields, roomTranscriptEnabled: true }).transcriptionEnabled, true)
  assert.equal(roomConfiguration({ ...fields, recordingEnabled: false }).recordingEnabled, false)
  assert.equal(human.transcriptionEnabled, false)
  for (const mode of ['Hybrid', 'AI']) {
    const assisted = roomConfiguration({ ...fields, mode, transcriptionEnabled: false })
    assert.equal(assisted.transcriptionEnabled, true)
    assert.deepEqual(assisted.questionIds, [11])
  }
})

test('the room bank matches the selected count and level with usable editable fallbacks', () => {
  for (const language of ['en','hi']) for (const level of interviewLevels) for (const size of [1, 5, 40]) {
    const rows = roomQuestionSeeds({ ...job, skills: [] }, 10, 50, language, level, size)
    assert.equal(rows.length, size)
    assert.ok(rows.every((row, i) => !issueAt(rows, i) && row.difficulty === level && row.language === language))
  }
})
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
