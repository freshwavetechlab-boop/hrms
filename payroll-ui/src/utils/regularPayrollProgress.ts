import type { LocationAttendanceContext } from '../services/payrollLocationService'
import type { Employee, EmployeeMonthlyAttendance, PayRun, RunEmployee, Structure } from '../types/payroll'
import type { XlsxSheet } from './xlsx'

export type RegularPayrollProgress = {
  total: number
  completed: Employee[]
  processing: Employee[]
  ready: Employee[]
  attendancePending: Employee[]
  otherPending: Employee[]
}

export type ProgressStatus = Exclude<keyof RegularPayrollProgress, 'total'>
export type ProgressEmployee = Employee | RunEmployee

// A saved calculation can predate an employee's current template assignment.
function savedTemplateIds(details?: string): string[] {
  if (!details) return []
  try {
    const lines = JSON.parse(details)
    if (!Array.isArray(lines)) return []
    const parts = new Set<string>()
    let main = ''
    for (const line of lines) {
      if (line?.salaryTemplateId) main = String(line.salaryTemplateId)
      if (!Array.isArray(line?.locationParts)) continue
      for (const part of line.locationParts) {
        const id = part?.salaryStructureId ?? part?.SalaryStructureId
        if (id) parts.add(String(id))
      }
    }
    return parts.size ? [...parts] : main ? [main] : []
  } catch { return [] }
}

export function regularPayrollTemplates(context: LocationAttendanceContext | null, locationId: number,
  includedIds: readonly number[], run?: PayRun, structures: Structure[] = []) {
  const names = new Map<string, string>()
  const ids = new Set<string>()
  const employees = new Set(includedIds)
  const clientId = run?.clientId ?? context?.clientId
  for (const template of structures) {
    if (Number(template.clientId) === clientId && template.name) names.set(String(template.id), template.name)
  }
  if (run) {
    for (const employee of run.employees) {
      if (employee.isSkipped) continue
      for (const id of savedTemplateIds(employee.detailsJson)) ids.add(id)
    }
  }
  const rosterFallback = !!run && !ids.size
  const savedEmployees = rosterFallback ? new Set(run.employees.filter(e => !e.isSkipped).map(e => e.employeeId)) : null
  if (context?.clientId === clientId && (!run || context?.month === run.payPeriod)) {
    for (const row of context?.rows ?? []) {
      if (!row.templateId) continue
      const id = String(row.templateId)
      if (row.templateName) names.set(id, row.templateName)
      if (run ? savedEmployees?.has(row.employeeId)
        : (!locationId || row.workLocationId === locationId) && (!employees.size || employees.has(row.employeeId))) ids.add(id)
    }
  }
  return { rosterFallback, templates: [...ids].map(id => names.get(id) || `Template #${id}`) }
}

export function calculatedPayrollProgress(run: PayRun) {
  const completed = run.employees.filter(row => !row.isSkipped)
  if (completed.length !== run.employeeCount || new Set(completed.map(row => row.employeeId)).size !== completed.length) return null
  return { total: completed.length, completed, processing: [], ready: [], attendancePending: [], otherPending: [] }
}

/** A month-wide attendance lock alone does not identify who was submitted for calculation. */
export function processingPayrollProgress(roster: RegularPayrollProgress, employeeIds: readonly number[]) {
  const submitted = new Set(employeeIds)
  const processing = [...roster.ready, ...roster.attendancePending, ...roster.otherPending].filter(row => submitted.has(row.id))
  const remaining = (rows: Employee[]) => rows.filter(row => !submitted.has(row.id))
  return { ...roster, ready: remaining(roster.ready), attendancePending: remaining(roster.attendancePending),
    otherPending: remaining(roster.otherPending), processing }
}

/** Keep the whole filtered month visible while the location read catches up with the saved draft. */
export function monthlyProgressWithRun(roster: RegularPayrollProgress, saved: ReturnType<typeof calculatedPayrollProgress>) {
  if (!saved?.total) return roster
  const ids = new Set(saved.completed.map(row => row.employeeId))
  const updated = [...roster.ready, ...roster.processing, ...roster.attendancePending, ...roster.otherPending].filter(row => ids.has(row.id))
  if (!updated.length) return roster
  const remaining = (rows: Employee[]) => rows.filter(row => !ids.has(row.id))
  return { ...roster, completed: [...roster.completed, ...updated], ready: remaining(roster.ready),
    processing: remaining(roster.processing), attendancePending: remaining(roster.attendancePending), otherPending: remaining(roster.otherPending) }
}

export function progressEmployeeName(employee: ProgressEmployee) {
  return ('employeeName' in employee ? employee.employeeName : `${employee.firstName || ''} ${employee.lastName || ''}`.trim()) || employee.employeeCode
}

/** Only saved rows supply amounts. A roster export describes the currently filtered month. */
export function progressWorkbook(status: Exclude<ProgressStatus, 'attendancePending'>, label: string, rows: ProgressEmployee[],
  period: string, runId: number | undefined, context: LocationAttendanceContext | null, attendance: Map<number, EmployeeMonthlyAttendance>,
  included: readonly number[], locationId: number): XlsxSheet {
  const includePayrollDays = status === 'ready' && !runId
  const sheet: XlsxSheet = { name: label, freezeRows: 1, styleHeaderRow: true, rows: [
    ['Month', 'Employee Code', 'Employee', 'Department', 'Status', ...(includePayrollDays ? ['Payroll Days'] : []), 'Present days', 'Payable days',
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
      : group.some(part => part.lockedPayRunId) ? 'Monthly payroll locked'
      : group.find(part => part.issue)?.issue || row?.payrollDaysIssue || 'Review attendance and payable days'
    sheet.rows.push([...base, ...(includePayrollDays ? [row?.payrollDaysOverride ?? row?.payrollDays ?? row?.workingDays ?? ''] : []),
      row?.presentDays ?? '', row?.payableDays ?? '',
      [...new Set(locations.map(part => part.workLocationName))].join(', '),
      status === 'processing' ? group.find(part => part.lockedPayRunId)?.lockedPayRunId ?? '' : group.find(part => part.savedPayRunId)?.savedPayRunId ?? '',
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
  const progress: RegularPayrollProgress = { total: 0, completed: [], processing: [], ready: [], attendancePending: [], otherPending: [] }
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
