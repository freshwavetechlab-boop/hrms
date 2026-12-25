import type { AuthUser, PayrollReconciliationResult, PayRun, PayRunDiagnostics, PayRunStepLog } from '../types/payroll'

export type RegularRunJourneyState = 'done' | 'active' | 'blocked' | 'warning' | 'pending'
export type RegularPayrollInputsStatus = 'loading' | 'unavailable' | 'loaded'
type JourneyStepId = 'scope' | 'attendance' | 'salary' | 'adjustments' | 'calculation' | 'validation' | 'lock' | 'approval'
export type RegularRunJourneyStep = { id: JourneyStepId; title: string; detail: string; state: RegularRunJourneyState; blockers?: PayRunBlocker[]; completedWithWarnings?: boolean }
export type RegularRunJourneyInput = {
  run: PayRun | null
  diagnostics: PayRunDiagnostics | null
  clientId: number
  policySelected: boolean
  includedCount: number
  attendanceReady: boolean
  attendanceIssues: number
  attendanceBlockers?: PayRunBlocker[]
  unavailableSelectionReason?: string
  inputsStatus: RegularPayrollInputsStatus
  allCalculated?: boolean
  adjustmentCount: number
  workingDays: number
  policyName: string
}
export type RegularRunJourney = {
  status: 'loading' | 'ready' | 'running' | 'blocked' | 'review' | 'approval' | 'approved'
  steps: RegularRunJourneyStep[]
  title: string
  subtitle: string
  blockers: PayRunBlocker[]
}

const completedCalculation = new Set(['Draft', 'Pending Approval', 'Approved', 'Partially Paid', 'Paid'])
const approvedCalculation = new Set(['Approved', 'Partially Paid', 'Paid'])
const running = new Set(['Queued', 'Processing'])
const range = (start: number, end: number) => Array.from({ length: end - start + 1 }, (_, i) => start + i)
const checklistChecks: Record<JourneyStepId, { numbers: number[]; names: string[] }> = {
  scope: { numbers: [1, 2, 4], names: ['Run scope', 'Employee Master Validation', 'Employment Status Validation', 'Payroll Period Validation'] },
  attendance: { numbers: range(5, 11), names: ['Attendance', 'Attendance & leave', 'Attendance Policy', 'Attendance Freeze', 'Actual presence unavailable'] },
  salary: { numbers: [3], names: ['Salary Structure Validation', 'Formula Validation'] },
  adjustments: { numbers: range(13, 32), names: ['Variable pay & adjustments'] },
  calculation: { numbers: [12, ...range(54, 58)], names: ['Payroll calculation'] },
  validation: { numbers: [...range(33, 51), 59], names: ['Payroll Validation', 'Reconciliation'] },
  lock: { numbers: [53], names: ['Payroll Freeze'] },
  approval: { numbers: [52], names: ['Payroll Approval'] },
}
const failedStatus = (status: string) => ['failed', 'error', 'blocked'].includes(status.toLowerCase())
const failedLog = (log: PayRunStepLog) => failedStatus(log.status)
const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 })

export function formatReconciliationAmount(value: number, checkName?: string) {
  return checkName === 'Attendance payable days within period' ? value.toLocaleString('en-IN') : rupees.format(value)
}

export type PayRunBlocker = {
  message: string
  employeeCode?: string
  employeeName?: string
  stepName?: string
  employeeId?: number | null
  stepNumber?: number
  scope?: string
  reconciliation?: PayrollReconciliationResult
}

export function payRunDiagnosticBlockers(run: PayRun, diagnostics: PayRunDiagnostics | null): PayRunBlocker[] {
  if (diagnostics?.payRunId !== run.id) return []
  const blockers = new Map<string, PayRunBlocker>()
  const add = (blocker: PayRunBlocker) => {
    if (blocker.message.trim()) blockers.set(JSON.stringify([blocker.employeeId ?? blocker.employeeCode ?? '', blocker.stepName, blocker.message]), blocker)
  }
  const issues = [...diagnostics.validationIssues, ...diagnostics.exceptions].filter(issue => issue.isBlocking)
  for (const issue of issues) {
    add({ message: issue.message, employeeCode: issue.employeeCode, employeeId: issue.employeeId, stepName: issue.stepName, scope: issue.scope })
  }
  for (const log of diagnostics.stepLogs) {
    if (!failedLog(log)) continue
    // Pipeline logs can repeat a summary of the structured issues on the same step.
    if (log.employeeId == null && log.errorMessage && log.errorMessage.split(' | ').every(message =>
      issues.some(issue => issue.stepName.toLowerCase() === log.stepName.toLowerCase() && issue.message === message))) continue
    add({ message: log.errorMessage || `${log.stepName} failed.`, employeeId: log.employeeId, stepName: log.stepName, stepNumber: log.stepNumber })
  }
  for (const result of diagnostics.reconciliationResults) {
    if (failedStatus(result.status)) add({
      message: `${result.checkName} failed. Difference ${formatReconciliationAmount(result.differenceAmount, result.checkName)}.`,
      stepName: 'Reconciliation',
      reconciliation: result,
    })
  }
  return [...blockers.values()]
}

type EmployeeReviewIssue = { label: string; detail: string }

export function buildPayrollReviewIssues(run: PayRun, diagnostics: PayRunDiagnostics | null) {
  const blockers = payRunDiagnosticBlockers(run, diagnostics)
  const runIssues: PayRunBlocker[] = []
  const employeeIssues = new Map<number, EmployeeReviewIssue[]>()
  if (!blockers.length) return { blockers, runIssues, employeeIssues, employees: run.employees }

  const byCode = new Map<string, number | null>()
  const employeeIds = new Set(run.employees.map(row => row.employeeId))
  for (const employee of run.employees) {
    const code = employee.employeeCode.trim().toLowerCase()
    if (code) byCode.set(code, byCode.has(code) ? null : employee.employeeId)
  }
  const addIssue = (employeeId: number | null | undefined, issue: EmployeeReviewIssue) => {
    if (employeeId == null || !employeeIds.has(employeeId)) return false
    const issues = employeeIssues.get(employeeId) ?? []
    if (!issues.some(row => row.label === issue.label && row.detail === issue.detail)) issues.push(issue)
    employeeIssues.set(employeeId, issues)
    return true
  }
  for (const blocker of blockers) {
    if (blocker.reconciliation) {
      runIssues.push(blocker)
      for (const employee of blocker.reconciliation.affectedEmployees ?? []) {
        const difference = employee.unit === 'Days' ? `${employee.differenceAmount} days` : formatReconciliationAmount(employee.differenceAmount)
        addIssue(employee.employeeId, { label: `Difference ${difference}`, detail: employee.reason })
      }
    } else {
      const employeeId = blocker.employeeId ?? byCode.get(blocker.employeeCode?.trim().toLowerCase() ?? '')
      if (!addIssue(employeeId, { label: blocker.stepName || 'Payroll validation', detail: blocker.message })) runIssues.push(blocker)
    }
  }
  const employees = [...run.employees].sort((a, b) => Number(employeeIssues.has(b.employeeId)) - Number(employeeIssues.has(a.employeeId)))
  return { blockers, runIssues, employeeIssues, employees }
}

export type PayRunAction = 'submit' | 'approve' | 'recall'

export function payRunActionDisabledReason(action: PayRunAction, run: PayRun, user: AuthUser | undefined, diagnostics: PayRunDiagnostics | null, busy = false) {
  if (action === 'submit' && run.status !== 'Draft') return 'Only a draft payroll can be locked.'
  if (action === 'approve' && run.status !== 'Pending Approval') return 'Only payroll awaiting approval can be approved.'
  if (action === 'recall' && (!['Approved', 'Pending Approval'].includes(run.status) || run.employees.some(row => row.paymentStatus === 'Paid' || !!row.paymentDate))) {
    return 'Only unpaid pending or approved payroll can be recalled.'
  }
  const permission = action === 'submit' ? 'payroll.run' : 'payroll.approve'
  if (!user?.isActive || user.mustChangePassword || (user.clientId != null && user.clientId !== run.clientId) || !user.permissions.includes(permission)) {
    return action === 'submit' ? 'Payroll run permission is required.' : 'Payroll approval permission is required.'
  }
  if (busy) return 'Wait for the current payroll action to finish.'
  if (action === 'recall') return ''
  if (diagnostics?.payRunId !== run.id) return 'Payroll checks are loading or unavailable. Refresh this run if they do not appear.'
  return payRunDiagnosticBlockers(run, diagnostics).length ? 'Resolve the blocking checks before locking or approving.' : ''
}

/** Presentation only: never substitutes a diagnostic acknowledgment for a saved approval. */
export function buildRegularRunJourney(input: RegularRunJourneyInput): RegularRunJourney {
  // A transient selection from another client must never supply this workspace's checks.
  const run = input.run?.clientId === input.clientId ? input.run : null
  const diagnostics = run && input.diagnostics?.payRunId === run.id ? input.diagnostics : null
  const logs = diagnostics?.stepLogs ?? []
  const issues = [...(diagnostics?.validationIssues ?? []), ...(diagnostics?.exceptions ?? [])]
  const blockers = run ? payRunDiagnosticBlockers(run, diagnostics) : []
  const addBlocker = (message: string, stepName: string) => blockers.push({ message, stepName })
  if (run?.status === 'Failed' && !blockers.length) addBlocker(run.processingError || 'Payroll calculation failed. Open the saved diagnostics.', 'Payroll calculation')

  const hasResult = !!run && completedCalculation.has(run.status)
  const isRunning = !!run && running.has(run.status)
  const isLocked = !!run && (run.status === 'Pending Approval' || approvedCalculation.has(run.status))
  const isApproved = !!run && approvedCalculation.has(run.status)
  const inputsLoaded = input.inputsStatus === 'loaded'
  const canPrepare = inputsLoaded && input.clientId > 0 && input.policySelected && input.includedCount > 0
  if (!run && inputsLoaded && !input.allCalculated) {
    if (!input.clientId) addBlocker('Select a client to prepare payroll.', 'Run scope')
    else if (!input.policySelected) addBlocker('Select an attendance policy for this client.', 'Run scope')
    else if (!input.includedCount) addBlocker(input.unavailableSelectionReason || 'Select at least one employee.', 'Run scope')
    else if (!input.attendanceReady) {
      if (input.attendanceBlockers?.length) blockers.push(...input.attendanceBlockers)
      else addBlocker(input.attendanceIssues > 0
        ? `Resolve ${input.attendanceIssues} attendance issue${input.attendanceIssues === 1 ? '' : 's'} before calculation.`
        : 'Review the selected employees’ attendance before calculation.', 'Attendance & leave')
    }
  }

  const successfulSteps = new Set(logs.filter(log => log.status === 'Success').map(log => log.stepNumber))
  // A saved diagnostic report writes these checks together after calculation.
  const groupCompleted = (id: JourneyStepId) => hasResult && !!diagnostics && checklistChecks[id].numbers.every(number => successfulSteps.has(number))
  const groupState = (id: JourneyStepId): RegularRunJourneyState => {
    const { numbers, names: aliases } = checklistChecks[id]
    const names = new Set(aliases.map(name => name.toLowerCase()))
    const rows = logs.filter(row => numbers.includes(row.stepNumber))
    rows.forEach(row => names.add(row.stepName.toLowerCase()))
    const groupIssues = issues.filter(issue => names.has(issue.stepName.toLowerCase()))
    if (rows.some(row => !!row.warning) || groupIssues.some(issue => !issue.isBlocking)) return 'warning'
    return groupCompleted(id) ? 'done' : 'pending'
  }
  const attendanceState = run ? groupState('attendance') : !canPrepare ? 'pending' : input.attendanceReady ? 'done' : 'blocked'
  const salaryState = groupState('salary')
  const adjustmentState = groupState('adjustments')
  const validationState = groupState('validation')
  const incompleteProfiles = issues.filter(issue => issue.issueType === 'MissingPersonalData').length
  const scopeDetail = run
    ? `${run.clientName || 'Selected client'} · ${run.payPeriod} · ${run.employeeCount > 0 ? run.employeeCount + ' saved employees' : 'saved employee selection'} · Run #${run.id}`
    : !inputsLoaded ? input.inputsStatus === 'loading' ? 'Checking saved employee scope' : 'Payroll scope could not be checked'
      : input.allCalculated ? 'Payroll is calculated for all active employees in this scope'
      : canPrepare ? `${input.includedCount} employees · ${input.policyName} · ${input.workingDays}-day basis`
      : 'Choose client, policy and employees'
  const steps: RegularRunJourneyStep[] = [
    { id: 'scope', title: 'Payroll scope',
      detail: incompleteProfiles ? `${scopeDetail} · Missing gender or date of birth for ${incompleteProfiles} ${incompleteProfiles === 1 ? 'employee' : 'employees'}. See Review & correct.` : scopeDetail,
      state: incompleteProfiles ? 'warning' : run || canPrepare || input.allCalculated ? 'done' : inputsLoaded ? 'blocked' : 'pending' },
    { id: 'attendance', title: 'Attendance & leave', detail: run
      ? attendanceState === 'done' ? 'Attendance and payable-day checks recorded for this calculation' : 'Saved calculation attendance checks'
      : input.inputsStatus === 'loading' ? 'Checking saved attendance' : !inputsLoaded ? 'Attendance could not be checked'
        : input.attendanceReady ? 'Selected attendance inputs are ready' : 'Review payable days and attendance issues', state: attendanceState },
    { id: 'salary', title: 'Salary structures & formulas', detail: salaryState === 'done' ? 'Salary checks recorded for this calculation' : 'Validated by the payroll engine during calculation', state: salaryState },
    { id: 'adjustments', title: 'Variable pay & adjustments', detail: run ? 'Period earnings, arrears and recoveries in this calculation'
      : !inputsLoaded ? 'Available when employee selection is ready' : `${input.adjustmentCount} approved period adjustment${input.adjustmentCount === 1 ? '' : 's'} available for review`, state: adjustmentState },
    { id: 'calculation', title: 'Calculate payroll', detail: isRunning ? 'Engine is processing this saved run; awaiting its result' : hasResult ? `${run!.employeeCount} saved employee results` : run?.status === 'AwaitingProcessing' ? 'Review saved employee selection, then process this run' : 'Calculate earnings, deductions and net pay', state: isRunning ? 'active' : run?.status === 'Failed' ? 'blocked' : hasResult ? 'done' : 'pending' },
    { id: 'validation', title: 'PF, ESI, tax & reconciliation', detail: !diagnostics ? 'Saved validation results are not available yet' : validationState === 'warning' ? 'Calculation checks include warnings to review' : validationState === 'done' ? 'Statutory and reconciliation checks recorded' : 'Waiting for completed calculation checks', state: validationState },
    { id: 'lock', title: 'Review & lock payroll', detail: isLocked ? 'Payroll submitted for approval' : run?.status === 'Draft' && blockers.length ? 'Resolve blocking checks before locking' : hasResult ? 'Review employee amounts before locking' : 'Available after calculation', state: isLocked ? 'done' : run?.status === 'Draft' ? (blockers.length ? 'blocked' : 'active') : 'pending' },
    { id: 'approval', title: 'Approve payroll', detail: isApproved ? 'Payroll approved; payslips available in the register' : run?.status === 'Pending Approval' ? (blockers.length ? 'Resolve blocking checks before approving' : 'Waiting for the authorized approver') : 'Approval remains an explicit action', state: isApproved ? 'done' : run?.status === 'Pending Approval' ? (blockers.length ? 'blocked' : 'active') : 'pending' },
  ]
  const logNumbers = new Map(logs.map(log => [log.stepName.toLowerCase(), log.stepNumber]))
  for (const blocker of blockers) {
    const name = blocker.stepName?.toLowerCase() ?? ''
    const number = blocker.stepNumber ?? logNumbers.get(name)
    const step = blocker.scope === 'Employment dates' ? steps[0] : steps.find(({ id }) =>
      checklistChecks[id].names.some(alias => alias.toLowerCase() === name)
      || (number != null && checklistChecks[id].numbers.includes(number)))
    const target = step ?? steps.find(row => row.id === 'calculation')
    if (!target) continue
    target.blockers ??= []
    target.blockers.push(blocker)
  }
  for (const step of steps) {
    if (step.state === 'warning' && groupCompleted(step.id)) step.completedWithWarnings = true
    if (!step.blockers?.length) continue
    const issueCount = step.blockers.length
    step.state = 'blocked'
    step.detail = `${issueCount} blocking ${issueCount === 1 ? 'issue' : 'issues'} to review`
  }

  if (blockers.length) return { status: 'blocked', steps, title: 'Payroll needs attention', subtitle: `${blockers.length} blocker${blockers.length === 1 ? '' : 's'} to review`, blockers }
  if (isApproved) return { status: 'approved', steps, title: run!.status === 'Approved' ? 'Payroll approved' : `Payroll ${run!.status.toLowerCase()}`, subtitle: `${run!.employeeCount} employees · ${run!.payPeriod} · Run #${run!.id}`, blockers }
  if (isRunning) return { status: 'running', steps, title: run!.status === 'Queued' ? 'Payroll queued' : 'Calculating payroll', subtitle: 'The saved run refreshes automatically. Calculation progress is indeterminate.', blockers }
  if (run?.status === 'Pending Approval') return { status: 'approval', steps, title: 'Waiting for approval', subtitle: 'Payroll is locked. An authorized approver can review and approve.', blockers }
  if (run?.status === 'Draft') return { status: 'review', steps, title: 'Payroll ready for review', subtitle: 'Review employee amounts, then lock this payroll for approval.', blockers }
  if (run?.status === 'AwaitingProcessing') return { status: 'ready', steps, title: 'Draft ready to process', subtitle: 'Review the saved employee selection before calculating this run.', blockers }
  if (run) return { status: 'review', steps, title: 'Saved payroll run', subtitle: `Current state: ${run.status}`, blockers }
  if (input.inputsStatus === 'loading') return { status: 'loading', steps, title: 'Checking payroll inputs', subtitle: 'Loading the saved roster and attendance for this period.', blockers }
  if (!inputsLoaded) return { status: 'blocked', steps, title: 'Payroll inputs unavailable', subtitle: 'Retry the failed read to check this period’s employees.', blockers }
  if (input.allCalculated) return { status: 'review', steps, title: 'Payroll calculated', subtitle: 'All active employees in this scope have saved payroll results.', blockers }
  return { status: 'ready', steps, title: 'Ready to run payroll', subtitle: `${input.includedCount} selected employees · ${input.workingDays}-day basis. Use Run payroll to start calculation.`, blockers }
}
