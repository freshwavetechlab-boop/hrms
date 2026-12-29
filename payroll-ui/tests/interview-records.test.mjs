import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

const context = vm.createContext({ exports: {} })
vm.runInContext(ts.transpileModule(readFileSync(new URL('../src/services/interviewRecords.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, context)
const { groupInterviewRecords, interviewProgress } = context.exports
const passed = (id, overrides = {}) => ({
  id, clientId: 2, applicationId: 4, candidateId: 8, roundCode: 'Round ' + id,
  status: 'Completed', result: 'Selected', ...overrides,
})

test('one record per application, independent of name, job, client and standalone meetings', () => {
  const rows = [passed(1), passed(2, { applicationId: 5 }), passed(3), passed(4, { clientId: 3 }),
    passed(5, { applicationId: 0 }), passed(6, { applicationId: 0 }), passed(7, { isStandalone: true })]
  const groups = groupInterviewRecords(rows)
  assert.equal(groups.length, 6)
  assert.equal(groups[0].current.id, 3)
  assert.deepEqual(Array.from(groups[0].history, r => r.id), [1])
  assert.equal(rows[0].id, 1)
})

test('the active room stays accessible and closed attempts remain in newest-first history', () => {
  const [group] = groupInterviewRecords([passed(2, { roomStatus: 'Live', status: 'Scheduled', result: 'Pending' }),
    passed(1), passed(3, { roomStatus: 'Live', roomClosed: true })])
  assert.equal(group.current.id, 2)
  assert.deepEqual(Array.from(group.history, r => r.id), [3, 1])
})

test('uses the job plan and latest attempt, including named rounds in different stages', () => {
  const second = passed(3, { roundCode: 'Technical', plannedRoundCount: 5 })
  const previous = [passed(2, { roundCode: ' technical ' }), passed(1)]
  assert.equal(interviewProgress(second, previous).percent, 40)
  assert.equal(interviewProgress({ ...second, pipelineStageInstanceId: 20 }, previous).percent, 60)
  for (const status of ['Cancelled', 'No Show']) {
    assert.equal(interviewProgress({ ...second, status, result: 'Pending' }, previous).percent, 20)
  }
  assert.equal(interviewProgress({ ...second, status: 'Scheduled', result: 'Pending' }, previous).percent, 30)
  assert.equal(interviewProgress({ ...second, result: 'Rejected' }, previous).tone, 'red')
  assert.equal(interviewProgress({ ...second, result: 'On Hold' }, previous).tone, 'amber')
})

test('scheduling another unplanned round never lowers the water level', () => {
  const rounds = Array.from({ length: 5 }, (_, i) => passed(i + 1))
  const before = interviewProgress(rounds[4], rounds.slice(0, 4)).percent
  const scheduled = interviewProgress(passed(6, { status: 'Scheduled', result: 'Pending' }), rounds).percent
  assert.ok(before < scheduled && scheduled < interviewProgress(passed(6), rounds).percent)
})

test('offer is always full, including early offers and unplanned jobs', () => {
  for (const count of [2, 5]) {
    const rows = Array.from({ length: count - 1 }, (_, i) => passed(i + 1))
    assert.ok(interviewProgress(passed(count), rows).percent < 100)
    for (const plannedRoundCount of [0, 5]) {
      const progress = interviewProgress(passed(count, { plannedRoundCount, reachedOffer: true }), rows)
      assert.equal(progress.percent, 100)
      assert.equal(progress.tone, 'green')
    }
  }
})

test('older paged API falls back to grouping the scoped list before pagination or filtering', async () => {
  const api = { getJsonResult: async url => url.includes('/page?')
    ? { ok: true, rows: [], data: { rows: [passed(2)], total: 3 } }
    : { ok: true, data: [passed(3), passed(2, { applicationId: 5 }), passed(1, { roundCode: 'Earlier' }), passed(4, { clientId: 3 })] } }
  const service = vm.createContext({ exports: {}, URLSearchParams,
    require: name => name.endsWith('apiClient') ? api : name.endsWith('interviewRecords') ? context.exports : {} })
  vm.runInContext(ts.transpileModule(readFileSync(new URL('../src/services/recruitmentTalentService.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, service)
  const query = { clientId: 2, pageSize: 1, groupByApplication: true }
  const first = await service.exports.getInterviewsPage(query)
  assert.equal(first.data.total, 2)
  assert.deepEqual(Array.from(first.data.rows, row => row.id), [3, 1])
  const second = await service.exports.getInterviewsPage({ ...query, page: 2 })
  assert.deepEqual(Array.from(second.data.rows, row => row.id), [2])
  const match = await service.exports.getInterviewsPage({ ...query, search: 'Earlier' })
  assert.equal(match.data.total, 1)
  assert.deepEqual(Array.from(match.data.rows, row => row.id), [3, 1])
})
