import type { LocationAttendanceContext, LocationAttendanceRow } from '../services/payrollLocationService'
import type { Employee, EmployeeMonthlyAttendance, WorkLocation } from '../types/payroll'
import { attendanceCycleRange } from './attendanceCycle'
import { buildMonthlyAttendanceWorkbook, monthlyAttendanceCalendarDays } from './monthlyAttendanceWorkbook'
import type { XlsxSheet } from './xlsx'

export const hasMonthlySplit = (row: EmployeeMonthlyAttendance) => row.sourceType.trim().toLowerCase() === 'monthlysplit'

// Both Monthly Inputs and the payroll download use the same policy, location and override.
export function monthlyInputRules(month: string, parts: LocationAttendanceRow[]) {
  const calendarDays = monthlyAttendanceCalendarDays(month)
  const byEmployee = new Map<number, LocationAttendanceRow>()
  const locationNames = new Map<string, string>()
  for (const part of parts) {
    if (!byEmployee.has(part.employeeId)) byEmployee.set(part.employeeId, part)
    locationNames.set(`${part.employeeId}:${part.workLocationId}`, part.workLocationName)
  }
  const metadata = (id: number) => byEmployee.get(id)
  const locationName = (row: EmployeeMonthlyAttendance) => locationNames.get(`${row.employeeId}:${row.workLocationId}`) || ''
  const protectedAttendanceReason = (row: EmployeeMonthlyAttendance) => {
    const source = row.sourceType.trim().toLowerCase()
    if (source === 'manuallocation' || metadata(row.employeeId)?.nativePart) return 'Edit dates in Location calendar'
    if (source === 'excelpayableonly' || source === 'excelpayableoverride') return 'Attendance is backed by a reviewed source. Review the source attendance to change days.'
    return ''
  }
  const usesRecordedDivisor = (row: EmployeeMonthlyAttendance) => !!(hasMonthlySplit(row) || protectedAttendanceReason(row) || metadata(row.employeeId)?.lockedPayRunId)
  const payrollDaysForRow = (row: EmployeeMonthlyAttendance) => {
    if (row.payrollDaysOverride != null) return row.payrollDaysOverride
    if (usesRecordedDivisor(row) && row.workingDays > 0) return row.workingDays
    const { payrollDays, attendanceCycleStartDay, attendanceCycleEndDay } = row
    if (payrollDays != null && Number.isInteger(payrollDays) && payrollDays >= 1 && payrollDays <= 31) return payrollDays
    if (attendanceCycleStartDay != null && attendanceCycleEndDay != null) {
      const days = attendanceCycleRange(month, attendanceCycleStartDay, attendanceCycleEndDay)?.days
      if (days != null && days >= 1 && days <= 31) return days
    }
    return calendarDays
  }
  const readOnlyReason = (row: EmployeeMonthlyAttendance) => {
    const meta = metadata(row.employeeId)
    return !meta ? 'Employee is outside the selected attendance scope.' : meta.issue || (meta.lockedPayRunId ? 'Attendance is locked by saved payroll.' : protectedAttendanceReason(row))
  }
  const dayReadOnlyReason = (row: EmployeeMonthlyAttendance) => readOnlyReason(row) || (hasMonthlySplit(row) ? 'Use Split Location to edit these days.' : '')
  const workbook = (rows: EmployeeMonthlyAttendance[], locations: Map<number, WorkLocation>, includeExisting: boolean) =>
    buildMonthlyAttendanceWorkbook(rows.map(row => ({ ...row, payrollDays: payrollDaysForRow(row), useRecordedDivisor: usesRecordedDivisor(row),
      workLocationName: locationName(row), workLocationState: locations.get(row.workLocationId)?.state || '',
    })), month, includeExisting)
  return { metadata, locationName, payrollDaysForRow, readOnlyReason, dayReadOnlyReason, workbook }
}

export function pendingAttendanceWorkbook(pending: Employee[], attendance: EmployeeMonthlyAttendance[], context: LocationAttendanceContext, locations: WorkLocation[]) {
  const { month, clientId } = context
  const rules = monthlyInputRules(month, context.rows)
  const monthly = new Map(attendance.filter(row => row.month === month).map(row => [row.employeeId, row]))
  const editable: EmployeeMonthlyAttendance[] = []
  const review: XlsxSheet = { name: 'Review separately', columnWidths: [20, 32, 18, 65], rows: [['EmployeeCode', 'EmployeeName', 'Payroll Days', 'Next step']] }
  for (const employee of pending) {
    const part = rules.metadata(employee.id)
    if (employee.clientId !== clientId || !part) throw Error('Payroll scope changed. Refresh attendance before downloading.')
    // A policy roster can include an employee before their first monthly entry exists.
    const row: EmployeeMonthlyAttendance = monthly.get(employee.id) ?? {
      employeeId: employee.id, employeeCode: employee.employeeCode, employeeName: part.employeeName,
      workLocationId: part.workLocationId, month, payrollDays: part.monthlyPayrollDays || part.payrollDays,
      department: employee.department, attendanceGroupName: '', workWeek: '', sourceType: 'Monthly',
      workingDays: 0, presentDays: null, payableDays: 0, lopDays: 0, remarks: '',
    }
    // Location parts and reviewed sources cannot be replaced with a monthly total.
    const reason = rules.dayReadOnlyReason(row) || row.payrollDaysIssue
    if (reason) {
      review.rows.push([employee.employeeCode, part.employeeName, rules.payrollDaysForRow(row) ?? '', reason])
    } else editable.push(row)
  }
  const scopedLocations = new Map(locations.filter(item => item.clientId === clientId).map(item => [item.id, item]))
  const sheets = rules.workbook(editable, scopedLocations, false)
  if (review.rows.length > 1) sheets.push(review)
  return sheets
}
