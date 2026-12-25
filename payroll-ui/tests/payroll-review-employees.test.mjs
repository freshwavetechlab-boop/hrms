import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const source = readFileSync(new URL('../src/utils/payrollReviewEmployees.ts', import.meta.url), 'utf8')
const api = {}
new Function('exports', ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText)(api)
const employees = [1, 2, 3, 4].map(id => ({ id, clientId: id === 4 ? 8 : 7, employeeCode: '00' + id }))

test('the review link can only narrow the active Employee Master directory', () => {
  const query = new URLSearchParams({ clientId: '7', payPeriod: '2026-11', employeeIds: '2,3,4' })
  assert.deepEqual(api.payrollReviewEmployees(employees, query, 7), employees.slice(1, 3))
  assert.deepEqual(api.payrollReviewEmployees(employees, query, 8), [])
  query.delete('employeeIds')
  assert.deepEqual(api.payrollReviewEmployees(employees, query, 7), [])
})

test('the payroll update template rejects out-of-selection, mismatched or duplicate employees before preview', () => {
  const sheet = { name: 'Employees', headers: ['Employee ID', 'Employee Code', 'Monthly CTC'], rows: [['2', '002', '12000']] }
  const check = sheets => api.checkPayrollReviewUpload(sheets, employees.slice(1, 3))
  assert.doesNotThrow(() => check([sheet, { name: 'References' }, { name: 'Instructions' }]))
  for (const row of [['1', '001'], ['4', '004'], ['2', '003'], ['2', '002'], ['', '002']])
    assert.throws(() => check([{ ...sheet, rows: [...sheet.rows, row] }]), /does not match/)
  assert.throws(() => check([sheet, { name: 'Extra' }]), /Employees sheet/)
})
