import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

function service(name) {
  const context = vm.createContext({ exports: {}, require: createRequire(import.meta.url) })
  vm.runInContext(ts.transpileModule(readFileSync(new URL('../src/services/' + name + '.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText, context)
  return context.exports
}
const { interviewNow, interviewWindow } = service('quickInterviewTime')
const { profileSteps, profileDraft, profileDetails, reviewedProfile, profileScorePending } = service('quickProfile')

test('a draft refreshes during resume scoring and stops on success or failure', () => {
  for (const atsJobStatus of ['Queued', 'Processing', 'Retry']) {
    assert.equal(profileScorePending({ hasProfileDraft: true, atsJobStatus }), true)
    assert.equal(profileScorePending({ hasProfileDraft: false, atsJobStatus }), false)
  }
  for (const atsJobStatus of ['Completed', 'Failed', 'Cancelled', null])
    assert.equal(profileScorePending({ hasProfileDraft: true, atsJobStatus }), false)
})
const job = {
  version: 'test', criteria: ['experience', 'qualification', 'preferredSkills', 'roleSimilarity'],
  minimumMonths: 36, experienceMonths: null, title: 'Developer',
  education: ['BE', 'BTech'], requiredEducation: ['BE'],
  requiredSkills: [{ name: 'SQL' }, { name: 'C#' }], preferredSkills: ['Python', 'Go'],
  certifications: [], knownSkills: ['python'], knownCertifications: [],
}

test('new schedule uses the job time zone, rolls across midnight and defaults to half an hour', () => {
  const now = interviewNow('Asia/Kolkata', new Date('2026-12-31T18:17:59Z'))
  const [start, end] = interviewWindow(now)
  assert.equal(start.format('YYYY-MM-DD HH:mm'), '2026-12-31 23:47')
  assert.equal(end.format('YYYY-MM-DD HH:mm'), '2027-01-01 00:17')
  assert.equal(interviewWindow(start, true)[1].format('HH:mm'), '00:47')
  assert.equal(interviewNow('UTC', new Date('2027-01-01T00:01:00Z')).format('HH:mm'), '00:01')
})

test('job requirements seed editable drafts, preserving existing candidate facts and zero values', () => {
  const draft = profileDraft(job)
  assert.equal(draft.experienceMonths, 36)
  assert.equal(draft.qualification, 'BE')
  assert.deepEqual([...draft.skills], ['SQL', 'C#', 'Python'])
  for (const months of [0, 24]) {
    const current = profileDraft({ ...job, experienceMonths: months, qualification: 'MSc' })
    assert.equal(current.experienceMonths, months)
    assert.equal(current.qualification, 'MSc')
  }
})

test('mandatory education and skills still appear when not weighted, and optional fields follow the ATS profile', () => {
  const other = { ...job, criteria: ['location', 'noticePeriod'], minimumMonths: null, certifications: ['PMP'] }
  assert.equal(profileSteps(other).map(s => s.fields.join(',')).join('/'), 'qualification/skills/certifications/location,noticeDays')
  assert.equal(profileSteps({ ...other, requiredSkills: [], education: [], requiredEducation: [], certifications: [] }).length, 1)
  assert.equal(profileSteps({ ...job, certifications: ['PMP'] }).length, 4)
})

test('already entered years and title count without prompting, MBA is only a suggestion', () => {
  const role = { ...job, jobTitle: 'MBA Sales Executive', experienceMonths: 36, requiredEducation: [], education: [], requiredSkills: [], preferredSkills: [] }
  assert.equal(profileSteps(role).map(s => s.fields.join()).join(), 'qualification')
  assert.equal(profileDraft(role).qualification, 'MBA')
  const saved = reviewedProfile(role, profileDraft(role), new Set([0]))
  assert.equal(saved.experienceMonths, 36)
  assert.equal(saved.title, 'Developer')
  assert.equal(saved.qualification, undefined)
  const complete = { ...role, qualification: 'BTech', experienceMonths: 0 }
  assert.equal(profileSteps(complete).length, 0)
  assert.equal(profileSteps(complete, true).length, 3)
  assert.equal(reviewedProfile(complete, profileDraft(complete), new Set()).experienceMonths, 0)
})

test('only reviewed fields reach the save request, including edited skills and no fabricated score', () => {
  const draft = { ...profileDraft(job), skills: ['SQL'], location: 'Hidden' }
  const result = reviewedProfile(job, draft, new Set([0, 1]))
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { version: 'test', skills: ['SQL'], title: 'Developer' })
})

test('review restores only this application’s answers and drops retired job choices', () => {
  const reviewed = profileDraft({ ...job, knownSkills: ['SQL', 'C#'], qualification: 'BTech', certifications: ['PMP'],
    draft: { answers: { experienceMonths: 0, skills: ['sql', 'Old requirement'], certifications: null, noticeDays: 0 } } })
  assert.equal(reviewed.experienceMonths, 0)
  assert.equal(reviewed.noticeDays, 0)
  assert.equal(reviewed.qualification, 'BTech')
  assert.equal(reviewed.title, 'Developer')
  assert.deepEqual([...reviewed.skills], ['SQL'])
  assert.deepEqual([...reviewed.certifications], [])
})

test('empty saved fields suggest job location and ATS notice threshold without replacing candidate facts', () => {
  const base = { ...job, criteria: ['location', 'noticePeriod'], jobLocation: 'Test 1 / Delhi', suggestedNoticeDays: 30 }
  for (const draft of [undefined, { answers: { location: ' ', noticeDays: null } }]) {
    const current = { ...base, draft }
    assert.equal(profileDraft(current).location, 'Test 1')
    assert.equal(profileDraft(current).noticeDays, 30)
    const actual = profileDetails({ ...current, location: 'Pune', noticeDays: 0 })
    assert.equal(actual.location, 'Pune')
    assert.equal(actual.noticeDays, 0)
    assert.equal(actual.suggestedNotice, undefined)
    const skipped = reviewedProfile(current, profileDraft(current), new Set([profileSteps(current).length - 1]))
    assert.equal(skipped.location, undefined)
    assert.equal(skipped.noticeDays, undefined)
  }
  const saved = profileDraft({ ...base, location: 'Pune', noticeDays: 0, draft: { answers: { location: 'Goa', noticeDays: 60 } } })
  assert.equal(saved.location, 'Goa')
  assert.equal(saved.noticeDays, 60)
})
