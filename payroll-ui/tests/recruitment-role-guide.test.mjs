import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  annualBudget, indiaToday, missingRoleSteps, publicationReady, replacementFields, roleDescriptionFromSource, roleSeedValues, suggestedDuties, suggestedFields, suggestedThresholds,
} from '../src/components/recruitment-q/roleGuide.ts'

const managers = [{ value: 12 }]
test('ATS edits preserve the generated responsibilities but a different JD cannot reuse them', () => {
  const source = { title: 'Accounts Assistant', description: 'Post invoices. Reconcile bank statements.', responsibilities: ['Post invoices', 'Reconcile bank statements'] }
  assert.deepEqual(suggestedDuties(source, { ...source, skills: 'Tally' }), source.responsibilities)
  assert.deepEqual(suggestedDuties(source, { ...source, description: 'Replacement summary' }), [])
  assert.deepEqual(suggestedDuties(source, { ...source, title: 'Engineer' }), [])
  assert.deepEqual(annualBudget('4-6 LPA'), { salaryMin: 400000, salaryMax: 600000 })
})
test('ATS instructions keep the other cutoff and reject invalid ranges', () => {
  assert.deepEqual(suggestedThresholds({ passScore: 77 }, [30, 60]), [30, 77])
  assert.deepEqual(suggestedThresholds({ rejectScore: 0 }, [30, 60]), [0, 60])
  assert.equal(suggestedThresholds({ passScore: 25 }, [30, 60]), null)
  assert.equal(suggestedThresholds({ passScore: 101 }, [30, 60]), null)
  assert.deepEqual(suggestedFields({ preferredSkills: ['Excel', 'SQL'] }, new Set()), { preferredSkills: 'Excel, SQL' })
  assert.deepEqual(annualBudget('500000-700000'), { salaryMin: 500000, salaryMax: 700000 })
})
test('a job qualification can come from a saved role or brief without replacing a manual choice', () => {
  assert.equal(roleSeedValues({ title: 'Sales lead', qualification: 'MBA' }).qualification, 'MBA')
  assert.equal(suggestedFields({ qualification: 'MBA' }, new Set()).qualification, 'MBA')
  assert.ok(!('qualification' in suggestedFields({ qualification: 'MBA' }, new Set(['qualification']))))
})
const complete = {
  title: 'QA engineer', department: 'Engineering', experienceMin: 0, experienceMax: 2,
  location: 'NOIDA', openings: 2, priority: 'Normal', requesterUserId: 12,
  salaryBudget: '₹8–12 LPA', description: 'Test API integrations and document release requirements. '.repeat(5),
}
test('a complete card skips to review and only invalid or missing fields are asked again', () => {
  assert.deepEqual(missingRoleSteps(complete, managers), [])
  assert.deepEqual(missingRoleSteps({ ...complete, salaryBudget: '' }, managers), ['salaryBudget'])
  assert.deepEqual(missingRoleSteps({ ...complete, experienceMin: 3, description: 'short', openings: 0 }, []),
    ['openings', 'experience', 'requesterUserId', 'description'])
  assert.deepEqual(annualBudget(complete.salaryBudget), { salaryMin: 800000, salaryMax: 1200000 })
})
test('model suggestions cannot choose scope, approval, manager, publish dates or override manual edits', () => {
  const untrusted = { location: 'Mumbai', title: 'QA', department: 'Sales', skills: ['SQL', 'API'],
    priority: 'High', requesterUserId: 4, clientId: 7, passScore: 10, publication: 'now', workOrderId: 11, salaryBudget: 'bad' }
  assert.deepEqual(suggestedFields(untrusted, new Set(['title', 'department'])), { location: 'MUMBAI', skills: 'SQL, API', priority: 'High' })
})
test('reuse copies role facts only, without copying a previous salary or approver', () => {
  const result = roleSeedValues({ ...complete, experience: '6–18 months' })
  assert.equal(result.experienceMin, 0.5)
  assert.equal(result.experienceMax, 1.5)
  for (const key of ['salaryBudget', 'requesterUserId', 'openings', 'workOrderId']) assert.ok(!(key in result))
})
test('changing the brief clears old generated facts, keeping manual fields and restoring defaults', () => {
  const values = replacementFields({ title: 'Developer' }, ['title', 'openings', 'salaryBudget', 'location', 'skills'], new Set(['skills']), 'DELHI')
  assert.deepEqual(values, { title: 'Developer', openings: 1, salaryBudget: undefined, location: 'DELHI' })
})
test('a JD supplies role text without private justifications or parser defaults', () => {
  const source = { sourceText: 'Build   APIs.\nTest releases.\nPrivate note', roleSummary: 'Build APIs.',
    businessJustification: 'Private note', responsibilities: ['Test releases.', 'Unsupported default', 'Test releases.'] }
  assert.equal(roleDescriptionFromSource(JSON.stringify(source)), 'Build APIs.\nTest releases.')
  assert.equal(roleDescriptionFromSource('malformed'), '')
})
test('draft, immediate and scheduled windows use India calendar dates and allow a single open day', () => {
  const today = indiaToday(new Date('2026-12-28T18:30:00Z'))
  assert.equal(today, '2026-12-29')
  const check = p => publicationReady(p, today)
  assert.ok(check({ mode: 'draft' }))
  assert.ok(check({ mode: 'now', until: today }))
  assert.ok(check({ mode: 'schedule', from: today, until: today }))
  assert.ok(!check({ mode: 'draft', until: today }))
  assert.ok(!check({ mode: 'now', until: '2026-12-28' }))
  assert.ok(!check({ mode: 'schedule', from: today }))
  assert.ok(!check({ mode: 'schedule', from: '2026-12-30', until: today }))
})
