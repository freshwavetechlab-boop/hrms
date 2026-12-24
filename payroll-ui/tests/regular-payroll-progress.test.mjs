import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const source = readFileSync(new URL('../src/utils/regularPayrollProgress.ts', import.meta.url), 'utf8')
const exports = {}
new Function('exports', ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(exports)
const { regularPayrollProgress, unavailableRegularPayrollEmployeeIds } = exports
const period = '2026-12'
const employee = (id, changes = {}) => ({ id, clientId: 7, isActive: true, annualCtc: 120000, ...changes })
const part = (employeeId, changes = {}) => ({ employeeId, nativePart: false, recorded: true, ...changes })
const attendance = (employeeId, month = period) => ({ employeeId, month })
const context = rows => ({ clientId: 7, month: period, rows })
const ids = employees => employees.map(employee => employee.id)

test('monthly payroll counts each active employee once across location parts and classifies pending work', () => {
  const employees = [employee(1), employee(2), employee(3), employee(4, { annualCtc: 0 }), employee(5), employee(6),
    employee(6), employee(7, { isActive: false }), employee(8, { clientId: 9 }), employee(9)]
  const locations = context([part(1, { savedPayRunId: 30 }), part(1, { savedPayRunId: 30 }), part(2),
    part(3, { nativePart: true, recorded: false }), part(4), part(5), part(6), part(7), part(8)])
  const result = regularPayrollProgress(employees, [attendance(1), attendance(2), attendance(3), attendance(6),
    attendance(5, '2026-11')], locations, [1, 2], period)
  assert.equal(result.total, 6)
  assert.deepEqual(ids(result.completed), [1])
  assert.deepEqual(ids(result.ready), [2])
  assert.deepEqual(ids(result.attendancePending), [3, 5])
  assert.deepEqual(ids(result.otherPending), [4, 6])
})

test('an in-flight month lock prevents duplicate selection without counting uncalculated employees', () => {
  const locations = context([part(1, { savedPayRunId: 30, lockedPayRunId: 40 }), part(2, { lockedPayRunId: 40 }), part(3)])
  const rows = [attendance(1), attendance(2), attendance(3)]
  const employees = [employee(1), employee(2), employee(3)]
  assert.deepEqual([...unavailableRegularPayrollEmployeeIds(locations)], [1, 2])
  const result = regularPayrollProgress(employees, rows, locations, [1, 2, 3], period)
  assert.deepEqual(ids(result.completed), [1])
  assert.deepEqual(ids(result.ready), [3])
  assert.deepEqual(ids(result.otherPending), [2])
  assert.equal(regularPayrollProgress(employees, rows, locations, [1, 2, 3], '2026-11').total, 0)
})

test('saved progress uses non-skipped snapshots across locations and never guesses at missing results', () => {
  const saved = { employeeCount: 2, employees: [{ employeeId: 1 }, { employeeId: 2 }, { employeeId: 3, isSkipped: true }] }
  const progress = exports.calculatedPayrollProgress(saved)
  assert.equal(progress.total, 2)
  assert.deepEqual(progress.completed.map(row => row.employeeId), [1, 2])
  assert.equal(exports.calculatedPayrollProgress({ ...saved, employeeCount: 5 }), null)
  assert.equal(exports.calculatedPayrollProgress({ ...saved, employees: [saved.employees[0], saved.employees[0]] }), null)
})

test('progress downloads only contain their status rows and saved amounts come from the run', () => {
  const roster = context([part(1, { workLocationId: 7, workLocationName: 'HQ' }), part(2, { workLocationId: 8 })])
  const rows = new Map([[1, { ...attendance(1), payableDays: 23 }]])
  const sheet = (key, employees, id) => exports.progressWorkbook(key, 'Export', employees, period, id, roster, rows, [1], 7)
  const ready = sheet('ready', [employee(1)])
  assert.equal(ready.rows.length, 2)
  assert.deepEqual(ready.rows[1].slice(6, 10), [23, 'HQ', '', 'Included'])
  assert.equal(sheet('otherPending', [employee(1, { annualCtc: 0 })]).rows[1].at(-1), 'Check annual CTC')
  assert.throws(() => sheet('ready', [employee(2)]), /Refresh/)
  const saved = { employeeId: 2, employeeCode: 'EMP2', employeeName: 'Employee 2', presentDays: 27, payableDays: 28,
    grossPay: 100, oneTimeEarnings: 5, statutoryDeductions: 3, oneTimeDeductions: 1, netPay: 101 }
  assert.deepEqual(sheet('completed', [saved], 137).rows[1].slice(5), [27, 28, 137, 105, 4, 101])
  assert.throws(() => sheet('completed', [{ ...saved, isSkipped: true }], 137), /Refresh/)
})
