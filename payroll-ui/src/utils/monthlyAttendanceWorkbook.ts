import type { EmployeeMonthlyAttendance } from '../types/payroll'
import type { XlsxSheet } from './xlsx'

export type MonthlyAttendanceWorkbookRow = EmployeeMonthlyAttendance & {
  workLocationName?: string; workLocationState?: string; hasRecordedAttendance?: boolean; useRecordedDivisor?: boolean
}

export function monthlyAttendanceCalendarDays(month: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return undefined
  const date = new Date(0)
  const [year, calendarMonth] = month.split('-').map(Number)
  date.setUTCFullYear(year, calendarMonth, 0)
  return date.getUTCDate()
}

export function buildMonthlyAttendanceWorkbook(rows: MonthlyAttendanceWorkbookRow[], month: string, includeExisting = true): XlsxSheet[] {
  const calendarDays = monthlyAttendanceCalendarDays(month)
  if (calendarDays === undefined) throw Error('Select a valid payroll month before downloading attendance.')
  const headers = ['EmployeeId', 'EmployeeCode', 'EmployeeName', 'WorkLocationId', 'WorkLocation', 'State', 'Payroll Days', 'PresentDays', 'PayableDays', 'Remarks']
  return [{ name: 'Attendance', freezeRows: 1, freezeColumns: 3, columnWidths: [14, 22, 30, 18, 30, 24, 18, 18, 18, 44],
    rows: [headers.map(value => ({ value, style: 'header' as const })), ...rows.map((row, index) => {
      const present = includeExisting ? row.presentDays ?? '' : ''
      const hasRecordedAttendance = row.hasRecordedAttendance ?? row.workingDays > 0
      const linkedPayable = !includeExisting || (row.presentDays != null ? row.payableDays === row.presentDays : !hasRecordedAttendance)
      const payrollDays = row.payrollDays != null && Number.isInteger(row.payrollDays) && row.payrollDays >= 1 && row.payrollDays <= 31 ? row.payrollDays : calendarDays
      return [
        { value: String(row.employeeId), type: 'text' as const, style: 'text' as const },
        { value: row.employeeCode, type: 'text' as const, style: 'text' as const }, row.employeeName,
        { value: String(row.workLocationId || 0), type: 'text' as const, style: 'text' as const }, row.workLocationName || '', row.workLocationState || '',
        row.useRecordedDivisor && row.workingDays > 0 ? row.workingDays : payrollDays, { value: present, style: 'input' as const },
        // A normal row follows Present when edited in Excel. Saved differences
        // (paid leave, WO or an explicit zero) remain literal reviewed totals.
        linkedPayable ? { value: present, formula: `IF(H${index + 2}="","",H${index + 2})`, type: present === '' ? 'text' as const : 'number' as const, style: 'input' as const }
          : { value: row.payableDays, style: 'input' as const },
        includeExisting ? row.remarks || '' : ''
      ]
    })] }]
}
