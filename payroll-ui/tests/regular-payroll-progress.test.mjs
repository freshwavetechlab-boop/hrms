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

test('saving a partial run keeps Needs review and previously calculated employees in the monthly total', () => {
  const employees = Array.from({ length: 413 }, (_, i) => employee(i + 1, i >= 407 ? { annualCtc: 0 } : {}))
  const roster = regularPayrollProgress(employees, employees.map(e => attendance(e.id)),
    context(employees.map(e => part(e.id, e.id === 1 ? { savedPayRunId: 12 } : {}))), ids(employees), period)
  const saved = exports.calculatedPayrollProgress({ employeeCount: 407,
    employees: employees.slice(0, 407).map(e => ({ employeeId: e.id })) })
  const result = exports.monthlyProgressWithRun(roster, saved)
  assert.equal(result.total, 413)
  assert.equal(result.completed.length, 407)
  assert.deepEqual(ids(result.otherPending), [408, 409, 410, 411, 412, 413])
  assert.equal(result.ready.length, 0)
  assert.equal(exports.monthlyProgressWithRun(result, saved), result)
  const location = regularPayrollProgress(employees.slice(-7), [], context([part(407), part(408)]), [], period)
  const scoped = exports.monthlyProgressWithRun(location, saved)
  assert.equal(scoped.total, 2)
  assert.deepEqual(ids(scoped.completed), [407])
  assert.deepEqual(ids(scoped.otherPending), [408])
})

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

test('an active calculation counts only submitted employees and keeps genuine review rows separate', () => {
  const roster = context([part(1, { lockedPayRunId: 40, savedPayRunId: 30 }),
    part(2, { lockedPayRunId: 40 }), part(3, { lockedPayRunId: 40 }), part(4)])
  const result = regularPayrollProgress([employee(1), employee(2), employee(3, { annualCtc: 0 }), employee(4)],
    [attendance(1), attendance(2), attendance(3), attendance(4)], roster, [4], period)
  const processing = exports.processingPayrollProgress(result, [2, 4, 99])
  assert.deepEqual(ids(processing.completed), [1])
  assert.deepEqual(ids(processing.processing).sort(), [2, 4])
  assert.deepEqual(ids(processing.otherPending), [3])
  assert.equal(processing.ready.length, 0)
  assert.equal(processing.total, 4)
  assert.deepEqual(ids(result.ready), [4])
  const sheet = exports.progressWorkbook('processing', 'Payroll in progress', processing.processing, period, undefined, roster, new Map(), [], 0)
  assert.deepEqual(sheet.rows.slice(1).map(row => row[4]), ['Payroll in progress', 'Payroll in progress'])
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
  const rows = new Map([[1, { ...attendance(1), payrollDays: 26, workingDays: 30, presentDays: 22.5, payableDays: 23 }]])
  const sheet = (key, employees, id) => exports.progressWorkbook(key, 'Export', employees, period, id, roster, rows, [1], 7)
  const ready = sheet('ready', [employee(1)])
  assert.equal(ready.rows.length, 2)
  assert.deepEqual(ready.rows[0].slice(5, 8), ['Payroll Days', 'Present days', 'Payable days'])
  assert.deepEqual(ready.rows[1].slice(5), [26, 22.5, 23, 'HQ', '', 'Included', ''])
  rows.get(1).payrollDaysOverride = 25
  assert.equal(sheet('ready', [employee(1)]).rows[1][5], 25)
  const review = sheet('otherPending', [employee(1, { annualCtc: 0 })])
  assert.equal(review.rows[0][5], 'Present days')
  assert.equal(review.rows[1].at(-1), 'Check annual CTC')
  assert.throws(() => sheet('ready', [employee(2)]), /Refresh/)
  const saved = { employeeId: 2, employeeCode: 'EMP2', employeeName: 'Employee 2', presentDays: 27, payableDays: 28,
    grossPay: 100, oneTimeEarnings: 5, statutoryDeductions: 3, oneTimeDeductions: 1, netPay: 101 }
  assert.deepEqual(sheet('completed', [saved], 137).rows[1].slice(5), [27, 28, 137, 105, 4, 101])
  assert.throws(() => sheet('completed', [{ ...saved, isSkipped: true }], 137), /Refresh/)
})

test('salary templates follow the location and selected employees, preserving distinct effective assignments', () => {
  const roster = context([
    part(1, { workLocationId: 10, templateId: '1', templateName: 'Central' }),
    part(1, { workLocationId: 20, templateId: '2', templateName: 'Field' }),
    part(2, { workLocationId: 10, templateId: '3', templateName: 'Office' }),
    part(3, { workLocationId: 20, templateId: '2', templateName: 'Field' }),
  ])
  const names = (location, selected) => exports.regularPayrollTemplates(roster, location, selected).templates
  assert.deepEqual(names(0, [1, 3]), ['Central', 'Field'])
  assert.deepEqual(names(10, [2]), ['Office'])
  assert.deepEqual(names(20, []), ['Field'])
  assert.deepEqual(names(30, []), [])
})

test('a saved calculation uses its template IDs and explicitly labels roster fallback for older records', () => {
  const roster = context([part(1, { templateId: '2', templateName: 'Current' })])
  const run = { clientId: 7, payPeriod: period, employees: [
    { employeeId: 1, detailsJson: JSON.stringify([{ salaryTemplateId: 1 }]) },
    { employeeId: 2, detailsJson: JSON.stringify([{ locationParts: [{ SalaryStructureId: '3' }] }, { salaryTemplateId: 2 }]) },
    { employeeId: 3, isSkipped: true, detailsJson: '[{"salaryTemplateId":4}]' },
  ] }
  const structures = [{ clientId: '7', id: 1, name: 'Original' }, { clientId: '8', id: 3, name: 'Other client' }]
  assert.deepEqual(exports.regularPayrollTemplates(roster, 0, [], run, structures),
    { rosterFallback: false, templates: ['Original', 'Template #3'] })
  run.employees = [{ employeeId: 1, detailsJson: 'invalid' }]
  assert.deepEqual(exports.regularPayrollTemplates(roster, 0, [], run), { rosterFallback: true, templates: ['Current'] })
})
