import type { LocationAttendanceContext } from '../services/payrollLocationService'
import type { Employee, EmployeeMonthlyAttendance } from '../types/payroll'

export type RegularPayrollProgress = {
  total: number
  completed: Employee[]
  ready: Employee[]
  attendancePending: Employee[]
  otherPending: Employee[]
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
