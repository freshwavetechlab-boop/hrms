import type { LocationAttendanceContext } from '../services/payrollLocationService'
import type { Employee, EmployeeMonthlyAttendance, PayRun, RunEmployee } from '../types/payroll'
import type { XlsxSheet } from './xlsx'

export type RegularPayrollProgress = {
  total: number
  completed: Employee[]
  ready: Employee[]
  attendancePending: Employee[]
  otherPending: Employee[]
}

export type ProgressStatus = Exclude<keyof RegularPayrollProgress, 'total'>
export type ProgressEmployee = Employee | RunEmployee

export function calculatedPayrollProgress(run: PayRun) {
  const completed = run.employees.filter(row => !row.isSkipped)
  if (completed.length !== run.employeeCount || new Set(completed.map(row => row.employeeId)).size !== completed.length) return null
  return { total: completed.length, completed, ready: [], attendancePending: [], otherPending: [] }
}

export function progressEmployeeName(employee: ProgressEmployee) {
  return ('employeeName' in employee ? employee.employeeName : `${employee.firstName || ''} ${employee.lastName || ''}`.trim()) || employee.employeeCode
}

/** Only saved rows supply amounts. A roster export describes the currently filtered month. */
export function progressWorkbook(status: Exclude<ProgressStatus, 'attendancePending'>, label: string, rows: ProgressEmployee[],
  period: string, runId: number | undefined, context: LocationAttendanceContext | null, attendance: Map<number, EmployeeMonthlyAttendance>,
  included: readonly number[], locationId: number): XlsxSheet {
  const sheet: XlsxSheet = { name: label, freezeRows: 1, styleHeaderRow: true, rows: [
    ['Month', 'Employee Code', 'Employee', 'Department', 'Status', 'Present days', 'Payable days',
      ...(runId ? ['Pay run', 'Gross incl. one-time earnings', 'Total deductions', 'Net pay'] : ['Work location', 'Pay run', 'Selection', 'Review reason'])],
  ] }
  const selected = new Set(included)
  const parts = new Map<number, LocationAttendanceContext['rows']>()
  if (context?.month === period) for (const part of context.rows) {
    const group = parts.get(part.employeeId) ?? []
    group.push(part)
    parts.set(part.employeeId, group)
  }
  for (const employee of rows) {
    const base = [period, employee.employeeCode, progressEmployeeName(employee), employee.department || '', label]
    if ('employeeId' in employee) {
      if (!runId || employee.isSkipped) throw Error('Refresh the saved payroll before downloading.')
      sheet.rows.push([...base, employee.presentDays ?? '', employee.payableDays, runId, employee.grossPay + employee.oneTimeEarnings,
        employee.statutoryDeductions + employee.oneTimeDeductions, employee.netPay])
      continue
    }
    const group = parts.get(employee.id)
    if (runId || !group || employee.clientId !== context?.clientId) throw Error('Refresh the roster before downloading.')
    const row = attendance.get(employee.id)
    const locations = group.filter(part => !locationId || part.workLocationId === locationId)
    if (!locations.length || row && row.month !== period) throw Error('Refresh the roster before downloading.')
    const issue = status !== 'otherPending' ? '' : !(employee.annualCtc > 0) ? 'Check annual CTC'
      : group.some(part => part.lockedPayRunId) ? 'Payroll in progress'
      : group.find(part => part.issue)?.issue || row?.payrollDaysIssue || 'Review attendance and payable days'
    sheet.rows.push([...base, row?.presentDays ?? '', row?.payableDays ?? '',
      [...new Set(locations.map(part => part.workLocationName))].join(', '), group.find(part => part.savedPayRunId)?.savedPayRunId ?? '',
      status === 'ready' ? selected.has(employee.id) ? 'Included' : 'Excluded' : '', issue])
  }
  return sheet
}

/** The attendance lock can cover the whole month while a run is in progress. */
export function unavailableRegularPayrollEmployeeIds(context: LocationAttendanceContext | null): Set<number> {
  return new Set(context?.rows.filter(row => row.savedPayRunId || row.lockedPayRunId).map(row => row.employeeId))
}

/** Each employee gets one status, even when payroll uses several work-location parts. */
export function regularPayrollProgress(activeEmployees: Employee[], attendanceRows: EmployeeMonthlyAttendance[],
  context: LocationAttendanceContext, readyEmployeeIds: number[], period: string): RegularPayrollProgress {
  const progress: RegularPayrollProgress = { total: 0, completed: [], ready: [], attendancePending: [], otherPending: [] }
  if (context.month !== period) return progress

  const rosterIds = new Set(context.rows.map(row => row.employeeId))
  const completedIds = new Set(context.rows.filter(row => row.savedPayRunId).map(row => row.employeeId))
  const unavailableIds = unavailableRegularPayrollEmployeeIds(context)
  const readyIds = new Set(readyEmployeeIds)
  const attendance = new Map(attendanceRows.filter(row => row.month === period).map(row => [row.employeeId, row]))
  const missingPartIds = new Set(context.rows.filter(row => row.nativePart && !row.recorded).map(row => row.employeeId))
  for (const employee of activeEmployees) {
    if (employee.clientId !== context.clientId || !employee.isActive || !rosterIds.delete(employee.id)) continue
    const row = attendance.get(employee.id)
    progress.total++
    if (completedIds.has(employee.id)) progress.completed.push(employee)
    else if (!(employee.annualCtc > 0) || unavailableIds.has(employee.id)) progress.otherPending.push(employee)
    else if (!row || (row.payableDays === 0 && !row.presentDays) || missingPartIds.has(employee.id)) progress.attendancePending.push(employee)
    else if (readyIds.has(employee.id)) progress.ready.push(employee)
    else progress.otherPending.push(employee)
  }
  return progress
}
