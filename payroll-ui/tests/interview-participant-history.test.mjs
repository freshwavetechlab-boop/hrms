import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
const context = vm.createContext({ exports: {} })
vm.runInContext(ts.transpileModule(readFileSync(new URL('../src/services/interviewParticipantHistory.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, context)
const { interviewParticipantHistory } = context.exports
const { interviewPeople, eventAuthor } = context.exports
const directory = { panelUserIds: [4, 5], panelNames: { 4: 'Panel One', 5: 'Panel Two', 6: 'Recruiter' } }
const when = '2026-09-20T12:00:00Z'
const event = (id, time, eventType = 'participant_joined') => ({ id, kind: 'media-presence', source: 'livekit-webhook', createdAtUtc: '2026-09-20T12:01:00Z',
  text: JSON.stringify({ identity: 'panel-4', participantSessionId: 'PA_test', role: 'Panel user', eventType, occurredAtUtc: time }) })
test('late delivery sorts by original event time, preserving receipt time and connection identity', () => {
  const rows = interviewParticipantHistory([event(1, '2026-09-20T12:00:30Z', 'participant_left'), event(2, '2026-09-20T12:00:00Z')])
  assert.equal(rows[0].id, 2); assert.equal(rows[1].eventType, 'participant_left'); assert.equal(rows[0].receivedAtUtc, '2026-09-20T12:01:00Z')
  assert.equal(rows[0].participantSessionId, 'PA_test')
})
test('browser claims, assigned-panel notes and malformed metadata do not become attendance history', () => {
  const valid = event(1, '2026-09-20T12:00:00Z')
  assert.equal(interviewParticipantHistory([{ ...valid, source: 'candidate-reported' }, { ...valid, kind: 'note' }, { ...valid, text: 'null' },
    event(2, 'invalid'), event(3, '2026-09-20T12:00:00Z', 'hire')]).length, 0)
})
test('a signed join replaces only the matching roster observation and retains a later connection', () => {
  const roster = { ...event(1, when, 'participant_observed'), actor: 'panel:4', source: 'livekit-roster' }
  const later = { ...roster, id: 3, text: roster.text.replace('PA_test', 'PA_next').replace(when, '2026-09-20T12:00:20Z') }
  const rows = interviewParticipantHistory([roster, event(2, when), later])
  assert.deepEqual(Array.from(rows, row => row.id), [2, 3])
  const people = interviewPeople([], rows, 'Test Candidate', directory)
  assert.equal(people[1].verified, true)
  assert.equal(people[1].name, 'Panel One')
  assert.equal(people[1].signal, 'Seen in call')
  assert.equal(people[2].verified, false)
  assert.equal(interviewParticipantHistory([{ ...roster, actor: 'candidate' }, { ...roster, source: 'panel' },
    { ...roster, source: 'livekit-webhook' }, { ...event(2, when), source: 'livekit-roster', actor: 'panel:4' }]).length, 0)
})
test('FrevMeet roster records require a matching server-side actor', () => {
  const row = { ...event(1, when, 'participant_observed'), actor: 'panel:4', source: 'frevmeet-roster' }
  assert.equal(interviewParticipantHistory([row, { ...row, actor: 'panel:5' }]).length, 1)
  assert.equal(interviewParticipantHistory([{ ...row, actor: 'candidate' }]).length, 0)
})
test('guest attendance uses the verified seat identity and ignores requests in the lobby', () => {
  const identity = 'guest-' + 'a'.repeat(32)
  const observed = event(1, when, 'participant_observed')
  const guest = { ...observed, actor: identity, source: 'livekit-roster',
    text: observed.text.replace('panel-4', identity).replace('Panel user', 'Guest') }
  const knock = { kind: 'guest-request', source: 'guest-lobby', actor: identity, text: 'Sam' }
  const rows = interviewParticipantHistory([knock, guest, { ...guest, actor: 'candidate', id: 2 }])
  assert.equal(rows.length, 1)
  const people = interviewPeople([knock], rows, 'Test Candidate', { ...directory, guestNames: { [identity]: 'Sam' } })
  const attendee = people.find(person => person.identity === identity)
  assert.equal(attendee.role, 'Guest')
  assert.equal(attendee.name, 'Sam')
  assert.equal(attendee.verified, true)
  assert.equal(interviewPeople([knock], [], 'Test Candidate', directory).some(person => person.identity === identity), false)
})
test('prior lobby, assignment and room activity can be identified without implying a connection', () => {
  const events = [
    { kind: 'consent', actor: 'candidate', source: 'server', createdAtUtc: when },
    { kind: 'session-start', actor: 'panel:6', source: 'server', createdAtUtc: when },
    { kind: 'connection-lost', actor: 'candidate', source: 'candidate-reported', createdAtUtc: when },
    { kind: 'reconnected', actor: 'candidate', source: 'candidate-reported', createdAtUtc: when },
    { kind: 'media-connected', actor: 'panel:4', source: 'candidate-reported', createdAtUtc: when },
  ]
  const people = interviewPeople(events, [], 'Test Candidate', directory)
  assert.deepEqual(Array.from(people, row => row.signal), ['Entered lobby', 'Assigned', 'Assigned', 'Opened room'])
  assert.equal(people[0].name, 'Test Candidate')
  assert.equal(people[3].name, 'Recruiter')
  assert.equal(people.some(row => row.verified), false)
  assert.equal(eventAuthor('panel:6', directory), 'Recruiter')
  assert.equal(eventAuthor('panel:6', null), 'Panel')
  assert.equal(eventAuthor('server', directory), 'FrevOne')
})
test('reported connections, aborted attempts and recording services do not count as verified people', () => {
  const events = [{ kind: 'media-connected', actor: 'candidate', source: 'candidate-reported', createdAtUtc: when },
    { kind: 'media-connected', actor: 'panel:5', source: 'panel', createdAtUtc: when }]
  const rows = interviewParticipantHistory([event(2, when, 'participant_connection_aborted')])
  rows.push({ ...rows[0], role: 'Recording service', identity: 'EG_recorder', eventType: 'participant_joined' })
  const people = interviewPeople(events, rows, 'Test Candidate', directory)
  assert.deepEqual(Array.from(people, row => row.signal), ['Browser reported connection', 'Connection failed', 'Browser reported connection'])
  assert.equal(people.some(row => row.verified), false)
})

const logContext = vm.createContext({ exports: {} })
vm.runInContext(ts.transpileModule(readFileSync(new URL('../src/services/interviewActivity.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, logContext)
const { activityLabel, activityDetail, interviewActivity, inviteStatus } = logContext.exports

test('only successful server sends mark the current invitation sent across refreshes', () => {
  const event = kind => ({ kind, source: 'server' })
  const sent = event('invites-sent')
  assert.equal(inviteStatus(null, []), false)
  assert.equal(inviteStatus(false, [{ ...sent, source: 'browser' }]), false)
  assert.equal(inviteStatus(null, [event('configured'), sent]), true)
  assert.equal(inviteStatus(true, [event('consent')]), true)
  assert.equal(inviteStatus(true, []), true)
  assert.equal(activityLabel(sent.kind), 'Interview invitations sent')
  for (const kind of ['link-issued', 'configured', 'schedule-reset', 'external-delivery-selected']) {
    assert.equal(inviteStatus(true, [event(kind)]), false)
    assert.equal(inviteStatus(null, [sent, event(kind), sent]), true)
  }
})
test('panel review separates browser noise and media records, showing human notice details without raw payloads', () => {
  const notice = { kind: 'consent', source: 'server', text: '{"noticeVersion":"v1","recording":false,"transcription":false}' }
  const note = { kind: 'note', text: 'Panel review' }
  const groups = interviewActivity([notice, note, ...['question','media-presence','focus','blur','connection-lost','ai-review','ai-error'].map(kind => ({kind}))], true)
  assert.equal(groups.browser.length, 3)
  assert.equal(groups.session.length, 1)
  assert.equal(groups.questions.length, 1)
  assert.equal(activityLabel(notice.kind), 'Candidate agreed to the notice')
  assert.equal(activityDetail(notice), 'Recording off · Transcription off')
  assert.equal(activityDetail({ ...notice, text: '{' }), '')
  assert.equal(activityDetail({ ...notice, kind: 'session-start' }), '')
  assert.equal(activityDetail(groups.notes[0]), 'Panel review')
})
