import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
const exports = {}
new Function('exports', ts.transpileModule(readFileSync(new URL('../src/utils/regularRunJourney.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(exports)
const { buildRegularRunJourney: journey, payRunActionDisabledReason } = exports
const input = overrides => ({ run: null, diagnostics: null, clientId: 7, policySelected: true, includedCount: 12, attendanceReady: true, attendanceIssues: 0, inputsStatus: 'loaded', adjustmentCount: 0, workingDays: 30, policyName: 'Monthly policy', ...overrides })
const run = status => ({ id: 41, clientId: 7, clientName: 'Example client', payPeriod: '2026-10', status, employeeCount: 12, employees: [], processingError: '' })
const diagnostics = overrides => ({ payRunId: 41, stepLogs: [], validationIssues: [], exceptions: [], calculationTraces: [], reconciliationResults: [], ...overrides })
const step = (number, overrides) => ({ id: number, payRunId: 41, stepNumber: number, stepName: number === 3 ? 'Salary Structure Validation' : `Check ${number}`, status: 'Success', warning: '', errorMessage: '', ...overrides })
const getStep = (value, id) => value.steps.find(row => row.id === id)

test('ready scope is not a claim that salary or statutory checks have passed', () => {
  const value = journey(input())
  assert.equal(value.status, 'ready')
  assert.equal(getStep(value, 'scope').state, 'done')
  assert.equal(getStep(value, 'attendance').state, 'done')
  assert.equal(getStep(value, 'salary').state, 'pending')
  assert.equal(getStep(value, 'validation').state, 'pending')
  assert.equal(getStep(value, 'approval').state, 'pending')
})
test('missing policy and unready attendance retain actual preconditions', () => {
  assert.match(journey(input({ policySelected: false })).blockers[0].message, /policy/)
  const value = journey(input({ attendanceReady: false, attendanceIssues: 2 }))
  assert.equal(value.status, 'blocked')
  assert.match(value.blockers[0].message, /2 attendance issues/)
  assert.equal(getStep(value, 'attendance').state, 'blocked')
})
test('loading a client or policy only prepares inputs and never claims payroll has started', () => {
  const value = journey(input({ inputsStatus: 'loading', policySelected: false, includedCount: 0, attendanceReady: false }))
  assert.equal(value.status, 'loading')
  assert.equal(value.title, 'Checking payroll inputs')
  assert.match(value.subtitle, /saved roster and attendance/)
  assert.equal(getStep(value, 'scope').state, 'pending')
  assert.equal(getStep(value, 'attendance').state, 'pending')
  assert.equal(getStep(value, 'calculation').state, 'pending')
  assert.equal(value.steps.some(step => step.state === 'active'), false)
  assert.equal(value.blockers.length, 0)
})
test('a read failure reports unavailable inputs, and a verified zero selection remains a blocker', () => {
  const unavailable = journey(input({ inputsStatus: 'unavailable', includedCount: 0, attendanceReady: false }))
  assert.match(unavailable.title, /inputs unavailable/)
  assert.equal(unavailable.blockers.length, 0)
  const zero = journey(input({ includedCount: 0, attendanceReady: false }))
  assert.match(zero.blockers[0].message, /Select at least one employee/)
})
test('an entirely calculated scope remains complete while its saved run is opening', () => {
  const value = journey(input({ allCalculated: true, includedCount: 0, attendanceReady: false }))
  assert.equal(value.title, 'Payroll calculated')
  assert.equal(value.blockers.length, 0)
  assert.equal(getStep(value, 'scope').state, 'done')
})
test('a prepared client selection still needs an explicit Run payroll action', () => {
  const value = journey(input())
  assert.equal(value.status, 'ready')
  assert.match(value.title, /Ready to run payroll/)
  assert.match(value.subtitle, /Use Run payroll to start calculation/)
  assert.equal(getStep(value, 'calculation').state, 'pending')
})
test('queued and processing runs show indeterminate calculation, not fictional completed checks', () => {
  for (const status of ['Queued', 'Processing']) {
    const value = journey(input({ run: run(status), diagnostics: diagnostics({ stepLogs: Array.from({ length: 59 }, (_, i) => step(i + 1)) }) }))
    assert.equal(value.status, 'running')
    assert.equal(getStep(value, 'calculation').state, 'active')
    assert.equal(getStep(value, 'salary').state, 'pending')
    assert.equal(getStep(value, 'validation').state, 'pending')
    assert.equal(getStep(value, 'lock').state, 'pending')
  }
})
test('synthetic final approval/freeze logs cannot approve or lock a draft', () => {
  const value = journey(input({ run: run('Draft'), diagnostics: diagnostics({ stepLogs: Array.from({ length: 59 }, (_, i) => step(i + 1)) }) }))
  assert.equal(value.status, 'review')
  assert.equal(getStep(value, 'validation').state, 'done')
  assert.equal(getStep(value, 'lock').state, 'active')
  assert.equal(getStep(value, 'approval').state, 'pending')
})
test('unloaded or wrong-run diagnostics never make validation green', () => {
  for (const report of [null, diagnostics({ payRunId: 42, stepLogs: Array.from({ length: 59 }, (_, i) => step(i + 1)) })]) {
    const value = journey(input({ run: run('Draft'), diagnostics: report }))
    assert.equal(getStep(value, 'calculation').state, 'done')
    assert.equal(getStep(value, 'validation').state, 'pending')
  }
})
test('actual blocking evidence is shown once across validation, exception and summary logs', () => {
  const issue = { id: 1, employeeCode: 'E004', message: 'Salary operand missing.', stepName: 'Formula Validation', isBlocking: true }
  const value = journey(input({ run: run('Failed'), diagnostics: diagnostics({ validationIssues: [issue], exceptions: [issue],
    stepLogs: [step(3, { stepName: 'Formula Validation', status: 'Failed', errorMessage: issue.message })] }) }))
  assert.equal(value.status, 'blocked')
  assert.equal(value.blockers.length, 1)
  assert.equal(value.blockers[0].employeeCode, 'E004')
  assert.equal(getStep(value, 'salary').state, 'blocked')
})
test('failed run and failed reconciliation have actionable reasons without invented success', () => {
  const failed = journey(input({ run: { ...run('Failed'), processingError: 'Formula result is invalid.' } }))
  assert.match(failed.blockers[0].message, /Formula result/)
  const value = journey(input({ run: run('Draft'), diagnostics: diagnostics({ reconciliationResults: [{ checkName: 'Net pay', status: 'Failed', differenceAmount: 5 }] }) }))
  assert.equal(value.status, 'blocked')
  assert.match(value.blockers[0].message, /Net pay.*5/)
})
test('blocker summaries follow the matching checklist step', () => {
  const value = journey(input({ run: run('Draft'), diagnostics: diagnostics({
    validationIssues: [
      { stepName: 'Attendance Policy', message: 'Payable days require review.', isBlocking: true },
      { stepName: 'Formula Validation', message: 'Salary input is missing.', isBlocking: true },
    ],
    stepLogs: [step(26, { stepName: 'Arrear Processing', status: 'Failed', errorMessage: 'Arrears could not be calculated.' })],
    reconciliationResults: [{ checkName: 'GL debit equals GL credit', status: 'Failed', differenceAmount: 9124.09 }],
  }) }))
  assert.match(getStep(value, 'attendance').blockers[0].message, /Payable days/)
  assert.match(getStep(value, 'salary').blockers[0].message, /Salary input/)
  assert.match(getStep(value, 'adjustments').blockers[0].message, /Arrears/)
  assert.match(getStep(value, 'validation').blockers[0].message, /₹9,124\.09/)
  assert.equal(getStep(value, 'validation').blockers.length, 1)
  assert.equal(getStep(value, 'lock').state, 'blocked')
  assert.equal(getStep(value, 'lock').blockers, undefined)
})
test('nonblocking warnings remain review hints rather than new business blockers', () => {
  const value = journey(input({ run: run('Draft'), diagnostics: diagnostics({ stepLogs: [step(3, { warning: 'Check configuration.' })], validationIssues: [{ stepName: 'Salary Structure Validation', message: 'Review optional field.', isBlocking: false }] }) }))
  assert.equal(value.status, 'review')
  assert.equal(value.blockers.length, 0)
  assert.equal(getStep(value, 'salary').state, 'warning')
  assert.equal(getStep(value, 'salary').completedWithWarnings, true)
  const missingLog = journey(input({ run: run('Draft'), diagnostics: diagnostics({ validationIssues: [{ stepName: 'Formula Validation', message: 'Review the optional field.', isBlocking: false }] }) }))
  assert.equal(getStep(missingLog, 'salary').state, 'warning')
  assert.equal(getStep(missingLog, 'salary').completedWithWarnings, undefined)
})
test('missing employee data shows on the payroll scope step without holding up the run', () => {
  const logs = Array.from({ length: 59 }, (_, i) => step(i + 1))
  const issue = { stepName: 'Employee Master Validation', issueType: 'MissingPersonalData', employeeId: 93, message: 'Gender and date of birth are missing.', isBlocking: false }
  const value = journey(input({ run: run('Draft'), diagnostics: diagnostics({ stepLogs: logs, validationIssues: [issue] }) }))
  assert.equal(value.status, 'review')
  assert.equal(value.blockers.length, 0)
  assert.equal(getStep(value, 'scope').completedWithWarnings, true)
  assert.match(getStep(value, 'scope').detail, /Missing gender or date of birth for 1 employee/)
  assert.equal(getStep(value, 'lock').state, 'active')
})
test('the third salary checkpoint and fourth adjustments checkpoint reflect their own logs', () => {
  const logs = Array.from({ length: 59 }, (_, i) => step(i + 1, i === 2 ? { warning: 'Review the salary configuration.' } : {}))
  const confirmed = journey(input({ run: run('Approved'), diagnostics: diagnostics({ stepLogs: logs }) }))
  assert.deepEqual(confirmed.steps.slice(2, 4).map(check => [check.id, check.state, !!check.completedWithWarnings]), [
    ['salary', 'warning', true], ['adjustments', 'done', false],
  ])
  const missing = journey(input({ run: run('Approved'), diagnostics: diagnostics({ stepLogs: logs.filter(log => log.stepNumber !== 3) }) }))
  assert.deepEqual(missing.steps.slice(2, 4).map(check => [check.id, check.state]), [['salary', 'pending'], ['adjustments', 'done']])
})
test('saved approved run remains authoritative when live policy/roster/attendance selection changes', () => {
  const value = journey(input({ run: run('Approved'), policySelected: false, includedCount: 0, attendanceReady: false, attendanceIssues: 30, workingDays: 31, policyName: 'Different live policy' }))
  assert.equal(value.status, 'approved')
  assert.equal(value.blockers.length, 0)
  assert.match(getStep(value, 'scope').detail, /12 saved employees.*41/)
  assert.equal(getStep(value, 'lock').state, 'done')
  assert.equal(getStep(value, 'approval').state, 'done')
  assert.equal(getStep(value, 'validation').state, 'pending')
})
test('lock and approval remain distinct persisted human actions', () => {
  const value = journey(input({ run: run('Pending Approval') }))
  assert.equal(value.status, 'approval')
  assert.equal(getStep(value, 'lock').state, 'done')
  assert.equal(getStep(value, 'approval').state, 'active')
})
test('paid and partly paid results retain completed approval without claiming delivery or remainder settlement', () => {
  for (const status of ['Paid', 'Partially Paid']) {
    const value = journey(input({ run: run(status), diagnostics: diagnostics({ stepLogs: Array.from({ length: 59 }, (_, i) => step(i + 1)) }), policySelected: false, includedCount: 0, attendanceReady: false }))
    assert.equal(value.status, 'approved')
    assert.equal(getStep(value, 'calculation').state, 'done')
    assert.equal(getStep(value, 'validation').state, 'done')
    assert.equal(getStep(value, 'lock').state, 'done')
    assert.equal(getStep(value, 'approval').state, 'done')
    assert.match(value.title, new RegExp(status, 'i'))
    assert.doesNotMatch(JSON.stringify(value), /email delivered|payslips sent|remainder settled/i)
  }
})
test('foreign-client run cannot supply selected-client approvals or blockers', () => {
  const value = journey(input({ run: { ...run('Approved'), clientId: 8 } }))
  assert.equal(value.status, 'ready')
  assert.equal(getStep(value, 'approval').state, 'pending')
})
test('held draft does not use changed live attendance to overwrite its saved scope', () => {
  const value = journey(input({ run: { ...run('AwaitingProcessing'), employeeCount: 0 }, includedCount: 99, attendanceReady: false, attendanceIssues: 99 }))
  assert.equal(value.status, 'ready')
  assert.equal(value.blockers.length, 0)
  assert.match(getStep(value, 'scope').detail, /saved employee selection/)
  assert.doesNotMatch(getStep(value, 'scope').detail, /99/)
  assert.equal(getStep(value, 'attendance').state, 'pending')
})

const payrollActor = { id: 9, clientId: 7, isActive: true, permissions: ['payroll.run', 'payroll.approve'] }

test('lock and approval require diagnostics from the selected run', () => {
  for (const [action, status] of [['submit', 'Draft'], ['approve', 'Pending Approval']]) {
    for (const report of [null, diagnostics({ payRunId: 42 })]) {
      assert.match(payRunActionDisabledReason(action, run(status), payrollActor, report), /check|diagnostic/i)
    }
    assert.equal(payRunActionDisabledReason(action, run(status), payrollActor, diagnostics()), '')
    assert.ok(payRunActionDisabledReason(action, run(status), payrollActor, diagnostics(), true))
  }
})

test('workflow actions enforce the run state and retain recall on a blocked unpaid run', () => {
  const clear = diagnostics()
  const blocked = diagnostics({ reconciliationResults: [{ checkName: 'Net pay', status: 'Failed', differenceAmount: 5 }] })
  const draft = run('Draft')
  const pending = run('Pending Approval')
  const approved = run('Approved')

  assert.ok(payRunActionDisabledReason('approve', draft, payrollActor, clear))
  assert.ok(payRunActionDisabledReason('recall', draft, payrollActor, clear))
  assert.ok(payRunActionDisabledReason('submit', pending, payrollActor, clear))
  assert.match(payRunActionDisabledReason('submit', draft, payrollActor, blocked), /blocking checks/i)
  assert.match(payRunActionDisabledReason('approve', pending, payrollActor, blocked), /blocking checks/i)
  assert.equal(payRunActionDisabledReason('recall', pending, payrollActor, blocked), '')
  assert.equal(payRunActionDisabledReason('recall', approved, payrollActor, null), '')
  assert.ok(payRunActionDisabledReason('recall', { ...approved, employees: [{ paymentDate: '2026-10-30' }] }, payrollActor, clear))
})

test('workflow actions require an active actor with the corresponding permission and client scope', () => {
  const clear = diagnostics()
  const pending = run('Pending Approval')
  const maker = { ...payrollActor, permissions: ['payroll.run'] }
  const approver = { ...payrollActor, permissions: ['payroll.approve'] }
  assert.equal(payRunActionDisabledReason('submit', run('Draft'), maker, clear), '')
  assert.ok(payRunActionDisabledReason('submit', run('Draft'), approver, clear))
  assert.ok(payRunActionDisabledReason('approve', pending, maker, clear))
  assert.ok(payRunActionDisabledReason('recall', pending, maker, clear))
  assert.ok(payRunActionDisabledReason('approve', pending, { ...approver, clientId: 8 }, clear))
  assert.ok(payRunActionDisabledReason('approve', pending, { ...approver, isActive: false }, clear))
})
