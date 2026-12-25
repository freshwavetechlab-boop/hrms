import type { EmployeeMonthlyAttendance } from '../types/payroll'

type MonthlyAttendanceImportRow = EmployeeMonthlyAttendance & { workLocationName?: string; readOnlyReason?: string }
type MonthlyAttendancePresentResolution = {
  presentDays: number | null
  autoPresentSource?: 'saved' | 'attendance' | 'calculated'
  autoPresentExplanation?: string
  presentError?: string
}
export type MonthlyAttendanceReviewedRow = MonthlyAttendanceImportRow & MonthlyAttendancePresentResolution & {
  overtimeImport?: { payableDays: number; convertedHours: number; hours: number; expectedHours: number }
}

const headerKey = (value: string) => {
  const key = value.replace(/[\s_-]/g, '').toLowerCase()
  return key === 'workingdays' ? 'payrolldays' : key
}
const calculatedPresentMarker = '[Calculated Present] '

export function hasCalculatedMonthlyPresent(remarks: string): boolean {
  return remarks.startsWith(calculatedPresentMarker)
}

export function monthlyAttendanceRemarks(remarks: string, auto?: MonthlyAttendanceReviewedRow['autoPresentSource']): string {
  const note = hasCalculatedMonthlyPresent(remarks) ? remarks.slice(calculatedPresentMarker.length) : remarks
  return auto === 'calculated' ? calculatedPresentMarker + note.slice(0, 600 - calculatedPresentMarker.length) : note
}

function validDays(value: number, limit: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= limit && Math.abs(value * 100 - Math.round(value * 100)) <= 0.000001
}

export function resolveMonthlyAttendancePresent(employee: EmployeeMonthlyAttendance, workingDays: number, payableDays: number): MonthlyAttendancePresentResolution {
  const { presentCalculation } = employee
  // Extra wage units never create extra days of physical presence.
  if (employee.allowPayableAbovePayrollDays && validDays(payableDays, 999.99)) payableDays = Math.min(payableDays, workingDays)
  const presentLimit = employee.attendanceCycleDays ?? workingDays
  if (!validDays(payableDays, workingDays)) return { presentDays: null, presentError: 'Enter valid Payable days before calculating Present days.' }
  const savedSource = employee.sourceType.trim().toLowerCase()
  if ((!savedSource || savedSource === 'monthly' || savedSource === 'monthlydivisoroverride') && employee.presentDays != null && employee.actualPresenceKnown !== false && !hasCalculatedMonthlyPresent(employee.remarks ?? '') && validDays(employee.presentDays, presentLimit)) {
    return { presentDays: employee.presentDays, autoPresentSource: 'saved', autoPresentExplanation: 'Used the saved monthly Present days.' }
  }
  const actualPresent = presentCalculation?.actualPresentDays
  if (presentCalculation?.actualPayableDays != null && presentCalculation.actualPayableDays !== payableDays) {
    return { presentDays: null, presentError: `The published weekly-off rule resolves ${presentCalculation.actualPayableDays} Payable days. Review the difference in Date calendar.` }
  }
  if (actualPresent != null && validDays(actualPresent, presentLimit)) {
    return { presentDays: actualPresent, autoPresentSource: 'attendance', autoPresentExplanation: 'Used Present days from recorded attendance.' }
  }
  const enterPresent = 'Enter verified Present days, including 0 when confirmed.'
  if (!presentCalculation || presentCalculation.unavailableReason) {
    return { presentDays: null, presentError: [presentCalculation?.unavailableReason, enterPresent].filter(Boolean).join(' ') }
  }
  const { paidNonWorkDays, weeklyOffDays, holidayDays, paidLeaveDays } = presentCalculation
  if (presentCalculation.eligibleDays != null && payableDays > presentCalculation.eligibleDays) {
    return { presentDays: null, presentError: `Payable exceeds the ${presentCalculation.eligibleDays} days eligible in this employee's cycle. Review the employment dates.` }
  }
  if (![paidNonWorkDays, weeklyOffDays, holidayDays, paidLeaveDays].every(days => validDays(days, workingDays))) {
    return { presentDays: null, presentError: `Paid non-work days could not be verified. ${enterPresent}` }
  }
  if (paidNonWorkDays > payableDays) {
    return { presentDays: null, presentError: `Payable days are below the ${paidNonWorkDays} paid non-work days. ${enterPresent}` }
  }
  return {
    presentDays: Math.round((payableDays - paidNonWorkDays) * 100) / 100,
    autoPresentSource: 'calculated',
    autoPresentExplanation: `${payableDays} payable − ${paidNonWorkDays} paid non-work days (${weeklyOffDays} weekly off, ${holidayDays} holiday, ${paidLeaveDays} paid leave).`,
  }
}

// Aggregate totals are deliberate inputs. Never manufacture dated attendance,
// assign a new location, or turn unknown presence into zero during an upload.
export function prepareMonthlyAttendanceImport(cells: string[][], roster: MonthlyAttendanceImportRow[], month: string, fallbackPayrollDays?: number): MonthlyAttendanceReviewedRow[] {
  if (fallbackPayrollDays !== undefined && (!Number.isInteger(fallbackPayrollDays) || fallbackPayrollDays < 1 || fallbackPayrollDays > 31))
    throw Error('Select a valid payroll month before uploading monthly attendance.')
  const headers = cells[0]?.map(headerKey) ?? []
  const fields = ['EmployeeId', 'EmployeeCode', 'WorkLocationId', 'WorkLocation', 'Payroll Days', 'PresentDays', 'PayableDays', 'LopDays', 'Remarks']
  const required = fallbackPayrollDays === undefined ? ['EmployeeCode', 'Payroll Days', 'PresentDays'] : ['EmployeeCode']
  if (required.some(name => headers.filter(value => value === headerKey(name)).length !== 1)) throw Error(`Monthly totals workbook requires ${required.join(', ')}.`)
  if (fields.some(name => headers.filter(value => value === headerKey(name)).length > 1)) throw Error('Monthly attendance columns must be unique; review the repeated identity or day heading.')
  if (fallbackPayrollDays !== undefined && !headers.some(value => value === 'presentdays' || value === 'payabledays'))
    throw Error('Monthly totals workbook requires PresentDays or PayableDays.')
  const data = cells.slice(1).filter(row => row.some(value => value.trim()))
  if (!data.length || data.length > 1000) throw Error('Import 1–1000 monthly attendance rows at a time.')
  const byCode = new Map<string, MonthlyAttendanceImportRow[]>()
  for (const employee of roster) {
    const code = employee.employeeCode.trim().toUpperCase()
    const matches = byCode.get(code)
    if (matches) matches.push(employee)
    else byCode.set(code, [employee])
  }
  const seen = new Set<number>()
  const rosterTemplate = fallbackPayrollDays !== undefined && ['employeeid', 'worklocationid', 'presentdays', 'payabledays'].every(field => headers.includes(field))
  const reviewed: MonthlyAttendanceReviewedRow[] = []
  for (const [index, row] of data.entries()) {
    const get = (name: string) => (row[headers.indexOf(headerKey(name))] ?? '').trim()
    const has = (name: string) => headers.includes(headerKey(name))
    const code = get('EmployeeCode').toUpperCase()
    const matches = byCode.get(code)
    if (!code || matches?.length !== 1) throw Error(`Row ${index + 2}: employee code is missing, duplicated or outside the selected policy.`)
    const employee = matches[0]
    if (seen.has(employee.employeeId)) throw Error(`Row ${index + 2}: employee ${employee.employeeCode} is duplicated. Monthly totals allow one row per employee; use Location calendar for location parts.`)
    seen.add(employee.employeeId)
    const identity = (name: string, expected: number) => {
      if (!has(name)) return
      const text = get(name)
      if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text)) || Number(text) !== expected)
        throw Error(`Row ${index + 2}: ${name} does not match ${employee.employeeCode} in the current attendance scope. Download a fresh template; location assignments were not changed.`)
    }
    identity('EmployeeId', employee.employeeId)
    identity('WorkLocationId', employee.workLocationId || 0)
    const location = get('WorkLocation'), currentLocation = employee.workLocationName?.trim() || ''
    if (has('WorkLocation') && (location ? location.toLocaleLowerCase() !== currentLocation.toLocaleLowerCase() : !has('WorkLocationId') && !!employee.workLocationId))
      throw Error(`Row ${index + 2}: WorkLocation does not match ${employee.employeeCode}'s current attendance location. Download a fresh template; use Location calendar for split locations.`)
    if (rosterTemplate && !get('PresentDays') && !get('PayableDays')) continue
    const locked = employee.readOnlyReason || (employee.sourceType?.trim().toLowerCase() === 'manuallocation' && 'Edit its dates in Location calendar so earlier location parts remain intact.')
    if (locked) {
      // A populated download includes locked employees. Only untouched rows can be skipped.
      if (rosterTemplate && get('PresentDays') === String(employee.presentDays ?? '') && get('PayableDays') === String(employee.payableDays)
        && get('Remarks') === (employee.remarks || '').trim()) continue
      throw Error(`Row ${index + 2}: ${employee.employeeCode}. ${locked}`)
    }
    const days = (name: string, fallback?: number, limit = 31) => {
      const text = get(name)
      if (!text && fallback !== undefined) return fallback
      const value = Number(text)
      if (!text || !validDays(value, limit))
        throw Error(`Row ${index + 2}: enter an explicit valid ${name}, including 0 when intended; days support up to two decimals.`)
      return value
    }
    const payrollDays = employee.payrollDays
    const workingDays = payrollDays != null && Number.isInteger(payrollDays) && payrollDays >= 1 && payrollDays <= 31
      ? payrollDays : fallbackPayrollDays ?? days('Payroll Days')
    const explicitPresent = fallbackPayrollDays === undefined || get('PresentDays') ? days('PresentDays') : undefined
    const direct = employee.allowPayableAbovePayrollDays === true
    const allowOvertime = !direct && fallbackPayrollDays !== undefined && !!get('PayableDays')
    const enteredPayable = days('PayableDays', explicitPresent, direct ? 999.99 : allowOvertime ? Infinity : 31)
    if (!workingDays || !Number.isInteger(workingDays))
      throw Error(`Row ${index + 2}: payroll days must be a whole number from 1 to 31.`)
    const presentLimit = employee.attendanceCycleDays ?? workingDays
    if ((explicitPresent !== undefined && explicitPresent > presentLimit) || (!direct && !allowOvertime && enteredPayable > workingDays))
      throw Error(presentLimit === workingDays
        ? `Row ${index + 2}: PresentDays and PayableDays must be within the ${workingDays} payroll days.`
        : `Row ${index + 2}: PresentDays must be within ${presentLimit} cycle days and PayableDays within ${workingDays} payroll days.`)
    const payableDays = direct ? enteredPayable : Math.min(enteredPayable, workingDays)
    let overtimeImport: MonthlyAttendanceReviewedRow['overtimeImport']
    if (enteredPayable > workingDays && fallbackPayrollDays !== undefined && !direct) {
      const label = `Row ${index + 2}: ${employee.employeeCode}`
      if (get('Payroll Days') && Number(get('Payroll Days')) !== workingDays)
        throw Error(`${label}. Payroll Days changed. Keep PayableDays within the ${workingDays} payroll days or download a fresh template to import overtime.`)
      const shift = employee.overtimeShiftHours
      if (!shift || shift <= 0)
        throw Error(`${label}. Check the attendance policy. One consistent shift duration is required to convert extra days to overtime.`)
      const convertedHours = Math.round(Math.round((enteredPayable - workingDays) * 100) * shift + 1e-8) / 100
      const expectedHours = employee.approvedOvertimeHours ?? 0
      const manual = expectedHours - (employee.importedOvertimeHours ?? 0)
      const hours = Math.round((manual + convertedHours) * 100) / 100
      if (!(manual >= 0 && convertedHours > 0 && hours <= fallbackPayrollDays * 24))
        throw Error(`${label}. Check extra PayableDays and saved OT. Total overtime hours must be within 0.01–${fallbackPayrollDays * 24}.`)
      overtimeImport = { payableDays: enteredPayable, convertedHours, hours, expectedHours }
    }
    const remarks = get('Remarks') || 'Reviewed monthly attendance totals import.'
    // An exported file may carry a previously calculated value and its marker.
    const wasCalculated = fallbackPayrollDays !== undefined && explicitPresent !== undefined && explicitPresent === employee.presentDays
      && hasCalculatedMonthlyPresent(remarks) && hasCalculatedMonthlyPresent(employee.remarks ?? '')
    let present: MonthlyAttendancePresentResolution = { presentDays: explicitPresent ?? null }
    if (explicitPresent === undefined || (wasCalculated && payableDays !== employee.payableDays)) {
      present = resolveMonthlyAttendancePresent(employee, workingDays, payableDays)
    } else if (wasCalculated) {
      present = { presentDays: explicitPresent, autoPresentSource: 'calculated', autoPresentExplanation: 'Previously calculated Present days from saved monthly attendance.' }
    }
    // Old files may still contain a LOP column. It is a derived result, never
    // a competing editable basis or a reason to discard explicit paid leave.
    const lopDays = Math.max(0, Math.round((workingDays - payableDays) * 100) / 100)
    reviewed.push({ ...employee, ...present, month, workingDays, payableDays, lopDays, ...(overtimeImport && { overtimeImport }), actualPresenceKnown: present.presentDays !== null,
      sourceType: 'Monthly', remarks: fallbackPayrollDays === undefined ? remarks : monthlyAttendanceRemarks(remarks, present.autoPresentSource) })
  }
  if (!reviewed.length) throw Error('Enter Present or Payable days for at least one employee. Enter 0 for zero days.')
  return reviewed
}
