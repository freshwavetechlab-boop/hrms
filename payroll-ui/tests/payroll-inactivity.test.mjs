import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

function load(file, dependencies = {}) {
  const source = readFileSync(new URL('../src/' + file, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
  const exports = {}
  new Function('exports', 'require', outputText)(exports, name => dependencies[name])
  return exports
}
function fixture(total) {
  const items = Array.from({ length: total }, (_, i) => ({
    employeeId: i + 1, employeeName: 'Employee ' + i, employeeCode: 'E' + i, clientId: 10, clientName: 'Test',
    workLocation: 'North', kind: 'NeverRun', lastPayrollMonth: null, lastPayrollThroughDate: null,
    referenceDate: '2026-01-01', referenceSource: 'JoiningDate', daysWithoutPayroll: 90, employeeRoute: '/employees/master',
  }))
  return { asOfDate: '2026-04-01', thresholdDays: 65, total, neverRunCount: total, payrollGapCount: 0, items, offset: 0, limit: total }
}
function feed(page) {
  const calls = []
  const service = load('services/payrollInactivityService.ts', {
    './apiClient': { getJsonResult: async (path, _, options) => {
      calls.push(path)
      assert.equal(options.cache, 'no-store')
      return { ok: true, data: page }
    } },
    '../utils/clientAccess': { isSelectedClientUser: user => !!user.assigned, assignedClients: user => user.assigned },
  })
  return { ...service, calls }
}

test('drawer gets one complete snapshot beyond page 100, including empty results, and checks client scope', async () => {
  for (const n of [0, 2385]) {
    const service = feed(fixture(n))
    const result = await service.getPayrollInactivity({ allRows: true })
    assert.equal(result.ok, true)
    assert.equal(result.data.items.length, n)
    assert.deepEqual(service.calls, ['/api/employees/payroll-inactivity?allRows=true'])
    if (n) {
      const user = { assigned: [10] }
      assert.equal(service.payrollInactivityMatchesScope(result.data, user), true)
      result.data.items.at(-1).clientId = 20
      assert.equal(service.payrollInactivityMatchesScope(result.data, user), false)
    }
  }
})

test('refuses partial, duplicate and inconsistent reminder tables before export', async () => {
  const page = fixture(120)
  for (const invalid of [
    { ...page, items: page.items.slice(0, 25) },
    { ...page, items: page.items.slice(0, 50), limit: 50 },
    { ...page, payrollGapCount: 10, neverRunCount: 110 },
    { ...page, items: [...page.items.slice(1), page.items[1]] },
  ]) {
    const result = await feed(invalid).getPayrollInactivity({ allRows: true })
    assert.equal(result.ok, false)
    assert.deepEqual(result.data.items, [])
  }
})

test('closed bell still requests only one row', async () => {
  const page = fixture(123)
  const service = feed({ ...page, items: page.items.slice(0, 1), limit: 1 })
  assert.equal((await service.getPayrollInactivity()).ok, true)
  assert.deepEqual(service.calls, ['/api/employees/payroll-inactivity?offset=0&limit=1'])
})
