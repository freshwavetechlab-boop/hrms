import { simulateSavedEmployeeSalary, type SimulationResult } from '../services/payrollCalculationService'
import type { LocationAttendanceRow } from '../services/payrollLocationService'
import type { Employee, EmployeeMonthlyAttendance, WorkLocation } from '../types/payroll'
import { downloadXlsx, type XlsxSheet } from './xlsx'

type ExportScope = {
  clientId: number
  clientName: string
  period: string
  policyName: string
  employees: Employee[]
  attendanceByEmployee: ReadonlyMap<number, EmployeeMonthlyAttendance>
  locationRows: LocationAttendanceRow[]
  workLocations: WorkLocation[]
}

type Row = (string | number)[]

function sheet(name: string, headers: string[], rows: Row[]): XlsxSheet {
  return {
    name, rows: [headers, ...rows], freezeRows: 1, freezeColumns: 2, styleHeaderRow: true, headerRowHeight: 48,
    columnWidths: headers.map((header, i) => Math.min(44, Math.max(16, Math.ceil(header.length / 2) + 3,
      ...rows.slice(0, 100).map(row => String(row[i]).length + 3)))),
  }
}

async function preview(scope: ExportScope, employee: Employee, signal: AbortSignal) {
  const { clientId, period, attendanceByEmployee } = scope
  const attendance = attendanceByEmployee.get(employee.id)
  const code = employee.employeeCode
  if (employee.clientId !== clientId || !employee.isActive || attendance?.month !== period)
    throw Error(`${code} · Refresh payroll to reload this employee's attendance.`)
  const { ok, data, error } = await simulateSavedEmployeeSalary(clientId, employee.id, period, signal)
  if (!ok || !data?.complete || ![data.gross, data.deductions, data.benefits, data.net].every(Number.isFinite))
    throw Error(`${code} · ${error || data?.issues.find(issue => issue.severity === 'Error')?.message || 'Salary preview is incomplete.'}`)
  const evidence = data.attendanceEvidence
  if (data.mode !== 'Employee' || data.clientId !== clientId || data.employeeId !== employee.id || data.payPeriod !== period
    || evidence?.payPeriod !== period || evidence.temporaryDayOverrides || evidence.payableDays !== attendance.payableDays
    || evidence.presentDays !== attendance.presentDays)
    throw Error(`${code} · Payroll inputs changed. Refresh the page and export again.`)
  return { employee, attendance, data }
}

function locationNames(data: SimulationResult) {
  return data.monthlySplit?.map(row => row.name).join(' / ') || data.workLocationName
    || data.locations?.map(row => row.workLocationName).join(' / ')
}

// Read saved employee previews only. Never create a pay run or submit the picker's included IDs.
export async function exportExcludedPayroll(scope: ExportScope, signal: AbortSignal) {
  const { clientId, clientName, period, employees, locationRows, workLocations } = scope
  if (!employees.length) return
  const results = []
  for (let i = 0; i < employees.length; i += 4) {
    if (signal.aborted) return
    results.push(...await Promise.all(employees.slice(i, i + 4).map(employee => preview(scope, employee, signal))))
  }
  if (signal.aborted) return

  const headers = ['Employee code', 'Employee name', 'Client', 'Payroll month', 'Department', 'Designation', 'Grade',
    'Joining date', 'Category', 'Work location', 'State', 'Salary template', 'Annual CTC', 'Monthly CTC',
    'Attendance policy', 'Attendance group', 'Attendance source', 'Cycle start', 'Cycle end', 'Payroll days', 'Present days', 'Payable days', 'LOP days',
    'Weekly off units', 'Holiday units', 'Approved OT hours', 'Shift hours']
  const totals = ['Gross earnings', 'Employee deductions', 'Employer contributions', 'Net pay']
  const columns = new Set<string>()
  const components: Row[] = []
  const splits: Row[] = []
  const rows = results.map(({ employee, attendance, data }) => {
    const master = data.employeeMaster
    const evidence = data.attendanceEvidence!
    const input = (key: string) => data.inputs.find(item => item.name === key)?.value
    const ctc = input('ANNUAL_CTC')
    const location = workLocations.find(row => row.clientId === clientId && row.id === (data.workLocationId || attendance.workLocationId))
    const assignments = locationRows.filter(row => row.employeeId === employee.id)
    const templates = data.templateId.split(';').map(id => assignments.find(row => row.templateId === id)?.templateName
      || assignments.find(row => row.employeeTemplateId === id)?.employeeTemplateName || id)
    const identity = [data.employeeCode || employee.employeeCode, data.employeeName || `${employee.firstName} ${employee.lastName}`.trim()]
    const values: Row = [...identity, clientName, period, master?.department || employee.department || '', master?.designation ?? '',
      master?.grade ?? '', master?.dateOfJoining ?? '', attendance.skillCategory ?? '', locationNames(data) || location?.name || '',
      data.monthlySplit?.map(row => row.state).join(' / ') || location?.state || '', templates.join(' / '),
      ctc ?? '', ctc == null ? '' : Math.round(ctc * 100 / 12) / 100, scope.policyName, attendance.attendanceGroupName ?? '',
      attendance.sourceType || evidence.sourceKind || '',
      evidence.cycleStart ?? '', evidence.cycleEnd ?? '', input('PAYROLL_DAYS') ?? evidence.workingDays ?? '',
      evidence.presentDays ?? '', evidence.payableDays ?? '', attendance.lopDays, evidence.weeklyOffPayableUnits ?? '',
      evidence.holidayPayableUnits ?? '', input('OT_HOURS') ?? attendance.approvedOvertimeHours ?? '',
      input('SHIFT_HOURS') ?? attendance.overtimeShiftHours ?? '']

    const amounts = new Map<string, number>()
    for (const line of data.lines) {
      const column = `${line.category} · ${line.name} (${line.code})`
      columns.add(column)
      // A regular component and an approved adjustment can share the same code.
      amounts.set(column, (amounts.get(column) ?? 0) + line.earned)
      components.push([...identity, period, line.category, line.code, line.name, line.monthly, line.earned, line.source])
    }
    for (const split of data.monthlySplit ?? []) {
      splits.push([...identity, period, split.name, split.state, split.payableDays, split.hardshipRate ?? '',
        split.hardshipAmount, split.pt, split.employeeLwf, split.employerLwf])
    }
    return { values, amounts, totals: [data.gross!, data.deductions!, data.benefits!, data.net!] }
  })
  const sheets = [
    sheet('Salary breakup', [...headers, ...columns, ...totals], rows.map(row =>
      [...row.values, ...Array.from(columns, column => row.amounts.get(column) ?? ''), ...row.totals])),
    sheet('Components', ['Employee code', 'Employee name', 'Payroll month', 'Category', 'Component code', 'Component name',
      'Monthly amount', 'Payable amount', 'Source'], components),
  ]
  if (splits.length) sheets.push(sheet('Location split', ['Employee code', 'Employee name', 'Payroll month', 'Work location',
    'State', 'Payable days', 'Hardship rate (%)', 'Hardship amount', 'PT', 'Employee LWF', 'Employer LWF'], splits))
  downloadXlsx(`excluded-employees-${clientId}-${period}.xlsx`, sheets)
}
