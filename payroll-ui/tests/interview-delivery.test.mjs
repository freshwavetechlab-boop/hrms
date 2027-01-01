import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8')
const context = vm.createContext({ exports: {} })
vm.runInContext(ts.transpileModule(read('../src/services/interviewDelivery.ts'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, context)
const { frevoInterviewDestination, isFrevoInterview, externalInterviewDestination } = context.exports

test('setup retries transient reads, stops on denial and ignores results after navigating away', async () => {
  const page = read('../src/pages/InternalInterviewPage.tsx')
  const helper = page.slice(page.indexOf('function loadInterviewDetails'), page.indexOf('function InterviewSessionScreen'))
  const jobs = []
  const load = vm.runInNewContext(ts.transpileModule(helper, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
    + '\nloadInterviewDetails', { AbortController, window: { setTimeout: task => jobs.push(task), clearTimeout() {} } })
  const results = []
  const receive = value => results.push(value)
  let calls = 0
  load(async () => ++calls === 1 ? { ok: false, status: 503 } : { ok: true, status: 200, data: 'setup' }, receive, receive)
  await new Promise(resolve => setImmediate(resolve))
  await jobs.shift()()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(results, ['setup'])
  load(async () => ({ ok: false, status: 403, error: 'denied' }), receive, receive)
  const abort = load(async () => ({ ok: true, data: 'stale' }), receive, receive)
  abort()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(jobs.length, 0)
  assert.deepEqual(results, ['setup', 'denied'])
})

test('each live round counts down from its own absolute deadline without going negative', () => {
  const { roomCountdown } = context.exports
  const now = Date.parse('2026-12-30T23:45:00Z')
  const end = '2026-12-31T05:45:00+05:30'
  assert.equal(roomCountdown(end, now), '30:00')
  assert.equal(roomCountdown(end, now + 1000), '29:59')
  assert.equal(roomCountdown('2026-12-31T01:02:03Z', now), '01:17:03')
  assert.equal(roomCountdown(end, now + 1799999), '00:01')
  assert.equal(roomCountdown(end, now + 1800000), '')
  assert.equal(roomCountdown(end, now + 5000000), '')
})

test('interview email labels use the selected candidate, with a direct address only for unlinked interviews', () => {
  const { interviewEmailLabel } = context.exports
  const first = { candidateName: 'Alex', candidateEmail: ' alex+first@example.com ' }
  const second = { candidateName: 'Alex', candidateEmail: 'alex+second@example.com' }
  assert.equal(interviewEmailLabel(first), 'alex+first@example.com')
  assert.equal(interviewEmailLabel(second), 'alex+second@example.com')
  assert.equal(interviewEmailLabel({ applicationId: 0, directEmail: 'direct@example.com' }), 'direct@example.com')
  assert.equal(interviewEmailLabel({ applicationId: 2, candidateEmail: ' ', directEmail: 'other@example.com' }), 'Email not provided')
  assert.equal(interviewEmailLabel({}), 'Email not provided')
})

test('interview panel contacts keep name and email searchable for people with the same name', () => {
  const { interviewPanelContact } = context.exports
  const member = email => interviewPanelContact({ displayName: ' Alex ', email })
  assert.equal(member(' first@example.com ').searchText, 'Alex first@example.com')
  assert.equal(member('second@example.com').searchText, 'Alex second@example.com')
  assert.equal(member(' ').email, '')
  assert.equal(member(null).searchText, 'Alex')
  assert.equal(interviewPanelContact({ displayName: 'Alex@example.com', email: 'alex@example.com' }).name, 'Interviewer')
})

test('FrevMeet room scheduling respects management permission and server availability', () => {
  const enabled = { enabled: true, canManage: true }
  assert.equal(context.exports.canScheduleRoom(enabled), true)
  for (const key of ['enabled', 'canManage', 'acceptingNewSessions'])
    assert.equal(context.exports.canScheduleRoom({ ...enabled, [key]: false }), false)
})

test('existing internal schedules keep their persisted marker without a schema migration', () => {
  assert.equal(frevoInterviewDestination, 'Internal HRMS interview')
  assert.equal(isFrevoInterview('Virtual', frevoInterviewDestination), true)
  assert.equal(isFrevoInterview('Face-to-Face', frevoInterviewDestination), false)
  assert.equal(externalInterviewDestination(frevoInterviewDestination), '')
})

test('external links/contact details are preserved exactly when Frevo delivery is off', () => {
  for (const destination of ['https://meet.google.com/abc-defg-hij', 'https://teams.microsoft.com/meeting', 'https://zoom.us/j/123', 'Meeting room 2', '']) {
    assert.equal(externalInterviewDestination(destination), destination)
    assert.equal(isFrevoInterview('Virtual', destination), false)
  }
})

test('schedule exposes an explicit switch; external mode retains the original invite path', () => {
  const editor = read('../src/components/RecruitmentInterviewEditor.tsx')
  assert.match(editor, /<Switch aria-label="Interview with Frevo One"/)
  assert.match(editor, /disabled=\{!canSchedule \|\| \(candidateMode === 'new' && !newCandidate.positionId\) \|\| \(!internalAvailable && !internalDelivery\)\}/)
  assert.match(editor, /internalDelivery \? internalAvailable : !sendInvite/)
  assert.match(editor, /locationOrLink: internalDelivery \? frevoInterviewDestination : draft\.locationOrLink/)
  assert.match(editor, /if \(!internalDelivery && sendInvite/)
  assert.match(editor, /!internalDelivery && <Form\.Item label=/)
})

test('voice controls fail closed without explicit API capability; ordinary call controls remain', () => {
  const page = read('../src/pages/InternalInterviewPage.tsx')
  const interviewer = read('../src/components/FrevMeetInterviewer.tsx')
  assert.match(interviewer, /view\.speechEnabled === true && view\.transcriptionConsent/)
  assert.match(interviewer, /const voiceAnswer = speech && !mcq/)
  assert.match(interviewer, /voiceAnswer && <div className="fm-dictate">\s*<FrevoPilotMicBar/)
  assert.match(page, /grant && <InterviewMediaRoom/)
  assert.match(page, /consent to saving my submitted answers/)
  const endpoints = read('../../Payroll.API/Services/InternalInterviewEndpoints.cs')
  assert.equal([...endpoints.matchAll(/speech\.RequireEnabled\(\)/g)].length, 2)
  const speech = read('../../Payroll.API/Services/InternalInterviewSpeechService.cs')
  assert.match(speech, /GetValue\("InternalInterviews:SpeechEnabled", false\)/)
  assert.match(speech, /SendAsync[^]*?RequireEnabled\(\);/)
})

test('default media deployment does not start speech or require its secrets/models', () => {
  const compose = read('../../deploy/internal-interviews/compose.example.yml')
  assert.match(compose, /speech:\s+profiles: \[speech\]/)
  assert.doesNotMatch(compose, /SPEECH_API_KEY:\?|INTERVIEW_SPEECH_MODELS_DIR:\?/)
})
