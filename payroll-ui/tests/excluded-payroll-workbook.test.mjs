import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { unzipSync, strFromU8 } from 'fflate'
import ts from 'typescript'

function load(name, dependencies = {}) {
  const exports = {}
  const source = readFileSync(new URL(`../src/utils/${name}.ts`, import.meta.url), 'utf8')
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } })
  new Function('exports', 'require', js.outputText)(exports, path => dependencies[path])
  return exports
}

const { buildXlsxBlob } = load('xlsx')
const period = '2026-11'
const line = (code, category, monthly, earned) => ({ code, category, monthly, earned, name: code, source: 'Saved formula' })
function result(id) {
  return {
    mode: 'Employee', clientId: 42, employeeId: id, employeeCode: `E${id}`, employeeName: '=Test & Co',
    employeeMaster: { designation: 'Engineer', dateOfJoining: '2024-06-01', department: 'Works', grade: 'A' },
    complete: true, payPeriod: period, templateId: '50', issues: [],
    attendanceEvidence: { payPeriod: period, workingDays: 30, payableDays: 21, presentDays: 20, holidayPayableUnits: 1 },
    inputs: [{ name: 'ANNUAL_CTC', value: 600000 }, { name: 'PAYROLL_DAYS', value: 30 }, { name: 'OT_HOURS', value: 2.5 }],
    lines: [line('BASIC', 'Earning', 40000, 28000), line('PF', 'Deduction', 0, 0), line('EPF_ER', 'Benefit', 0, 0),
      line('INITIAL_CTC', 'Correction', 42000, 0), ...(id === 1
        ? [line('HARDSHIP', 'Earning', 3600, 1200), line('HARDSHIP', 'Earning', 10, 10)]
        : [line('PT', 'Deduction', 200, 200)])],
    gross: id === 1 ? 29210 : 28000, deductions: id === 1 ? 0 : 200, benefits: 0, net: id === 1 ? 29210 : 27800,
    monthlySplit: id === 1 ? ['Anini', 'HQ'].map((name, i) => ({ name, state: i ? 'Delhi' : 'Arunachal Pradesh',
      payableDays: 10 + i, hardshipRate: i ? 0 : 10, hardshipAmount: i ? 0 : 1200, pt: 0, employeeLwf: 0, employerLwf: 0 })) : null,
  }
}

function fixture(simulate = async (_, id) => ({ ok: true, data: result(id) }), count = 2) {
  const files = []
  const { exportExcludedPayroll } = load('excludedPayrollWorkbook', {
    '../services/payrollCalculationService': { simulateSavedEmployeeSalary: simulate },
    './xlsx': { downloadXlsx: (name, sheets) => files.push({ name, sheets, blob: buildXlsxBlob(sheets) }) },
  })
  const employees = Array.from({ length: count }, (_, i) => ({ clientId: 42, employeeCode: `E${i + 1}`, id: i + 1, isActive: true }))
  const scope = { clientId: 42, clientName: 'Test client', period, policyName: 'November policy', employees, workLocations: [],
    locationRows: employees.map(e => ({ employeeId: e.id, templateId: '50', templateName: 'Test template' })),
    attendanceByEmployee: new Map(employees.map(e => [e.id, { month: period, payableDays: 21, presentDays: 20, lopDays: 9 }])) }
  const controller = new AbortController()
  return { files, controller, run: () => exportExcludedPayroll(scope, controller.signal) }
}

test('the XLSX contains attendance, master values, every component, split details and one total per employee', async () => {
  const { files, run } = fixture()
  await run()
  const [{ name, sheets, blob }] = files
  assert.equal(name, 'excluded-employees-42-2026-11.xlsx')
  const [header, first, second] = sheets[0].rows
  const cell = key => first[header.indexOf(key)]
  assert.equal(cell('Attendance policy'), 'November policy')
  assert.deepEqual(['Designation', 'Joining date', 'Salary template', 'Monthly CTC', 'Present days', 'Payable days', 'LOP days', 'Approved OT hours']
    .map(cell), ['Engineer', '2024-06-01', 'Test template', 50000, 20, 21, 9, 2.5])
  assert.equal(cell('Earning · HARDSHIP (HARDSHIP)'), 1210)
  assert.equal(cell('Deduction · PF (PF)'), 0)
  assert.equal(cell('Deduction · PT (PT)'), '')
  assert.equal(second[header.indexOf('Deduction · PT (PT)')], 200)
  assert.deepEqual(first.slice(-4), [29210, 0, 0, 29210])
  assert.deepEqual(second.slice(-4), [28000, 200, 0, 27800])
  assert.equal(sheets[1].rows.length, 12)
  assert.deepEqual(sheets[1].rows[4].slice(4, 8), ['INITIAL_CTC', 'INITIAL_CTC', 42000, 0])
  assert.deepEqual(sheets[2].rows.slice(1).map(row => row.slice(3, 8)), [
    ['Anini', 'Arunachal Pradesh', 10, 10, 1200], ['HQ', 'Delhi', 11, 0, 0],
  ])
  const zip = unzipSync(new Uint8Array(await blob.arrayBuffer()))
  const xml = strFromU8(zip['xl/worksheets/sheet1.xml'])
  assert.equal(xml.match(/<row /g).length, 3)
  assert.match(xml, /=Test &amp; Co/)
  assert.doesNotMatch(xml, /<f>|undefined|NaN/)
  assert.match(xml, /<v>29210<\/v>/)
  assert.match(strFromU8(zip['xl/worksheets/sheet3.xml']), /Anini/)
})

test('failed, stale or unrelated calculations never produce a partial or misleading workbook', async () => {
  for (const change of [{ clientId: 7 }, { employeeId: 4 }, { payPeriod: '2026-10' }, { net: null },
    { attendanceEvidence: null }, { complete: false, issues: [{ severity: 'Error', message: 'Review salary' }] }]) {
    const f = fixture(async (_, id) => ({ ok: true, data: { ...result(id), ...(id === 2 && change) } }))
    await assert.rejects(f.run, /E2/)
    assert.equal(f.files.length, 0)
  }
})

test('closing the picker cancels the export even if the transport returns results after abort', async () => {
  const ids = []
  const f = fixture(async (clientId, id, month, signal) => {
    assert.equal(clientId, 42)
    assert.equal(month, period)
    assert.equal(signal, f.controller.signal)
    ids.push(id)
    return { ok: true, data: result(id) }
  }, 17)
  const pending = f.run()
  f.controller.abort()
  await pending
  assert.ok(ids.length < 17)
  assert.equal(f.files.length, 0)
})
