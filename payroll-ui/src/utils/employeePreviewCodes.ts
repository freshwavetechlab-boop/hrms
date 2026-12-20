import type { EmployeeImportCodeSuggestion, EmployeeImportReviewRow } from '../services/settingsService'
import type { ImportPreviewData } from './importPreview'
import { buildEmployeeCodes, inferEmployeeCodeDigits, type BulkImportOperation } from './smartBulkImport'

export const employeeCodeColumn = (headers: string[]) => headers.findIndex(header => header.replace(/[\s_-]/g, '').toLowerCase() === 'employeecode')

export type EmployeeCodeHintSnapshot = {
  clientId: number
  sheetName: string
  headers: string[]
  prefix?: string
  reserved?: string[]
  entries: { source: string[]; review: EmployeeImportReviewRow }[]
}

export function captureEmployeeCodeHints(clientId: number, sheet: ImportPreviewData & { name: string }, review: EmployeeImportReviewRow[]): EmployeeCodeHintSnapshot {
  const column = employeeCodeColumn(sheet.headers)
  return { clientId, sheetName: sheet.name, headers: sheet.headers, entries: review.flatMap(row => {
    const source = sheet.rows[row.rowNumber - 2]
    return source && column >= 0 && !source[column]?.trim() ? [{ source, review: row }] : []
  }) }
}

function employeeCodeReviewForRow(snapshot: EmployeeCodeHintSnapshot | null, clientId: number, sheet: ImportPreviewData & { name: string }, rowIndex: number) {
  if (!snapshot || snapshot.clientId !== clientId || snapshot.sheetName !== sheet.name || snapshot.headers !== sheet.headers) return undefined
  const source = sheet.rows[rowIndex], column = employeeCodeColumn(sheet.headers)
  if (!source || column < 0 || source[column]?.trim()) return undefined
  return snapshot.entries.find(entry => entry.source === source)?.review
}

export function canConfirmNewEmployeeFromHints(snapshot: EmployeeCodeHintSnapshot | null, clientId: number, sheet: ImportPreviewData & { name: string }, rowIndex: number) {
  const review = employeeCodeReviewForRow(snapshot, clientId, sheet, rowIndex)
  return review?.matchStatus === 'NameOnlyMatch' && !review.matchedEmployeeId
    && !review.candidateEmployees?.length && !!review.codeSuggestions?.length
}

export function employeeCodeHintsForRow(snapshot: EmployeeCodeHintSnapshot | null, clientId: number, sheet: ImportPreviewData & { name: string }, rowIndex: number): EmployeeImportCodeSuggestion[] {
  const review = employeeCodeReviewForRow(snapshot, clientId, sheet, rowIndex)
  const seen = new Set<number>()
  return (review?.codeSuggestions ?? []).filter(item => {
    if (!(item.employeeId > 0) || !item.employeeCode?.trim() || seen.has(item.employeeId)) return false
    seen.add(item.employeeId)
    return true
  }).slice(0, 3)
}

export function employeeCodeSuggestionUsed(code: string, rows: string[][], column: number, rowIndex: number, otherCodes: string[]) {
  const normalized = code.trim().toUpperCase()
  return !!normalized && (rows.some((row, index) => index !== rowIndex && row[column]?.trim().toUpperCase() === normalized)
    || otherCodes.some(value => value.trim().toUpperCase() === normalized))
}

export { employeeDraftPrefix } from './smartBulkImport'

export function employeeCodeRowName(headers: string[], row: string[]) {
  const values = new Map(headers.map((header, i) => [header.replace(/[\s_-]/g, '').toLowerCase(), row[i]?.trim()]))
  const fullName = values.get('employeename') || values.get('empname') || values.get('fullname') || values.get('name')
  return fullName || [values.get('firstname'), values.get('lastname')].filter(Boolean).join(' ')
    || (values.get('employeeid') ? 'Employee ID ' + values.get('employeeid') : 'Name missing')
}

export function resolveDraftEmployeeCodes(sheet: ImportPreviewData, review: EmployeeImportReviewRow[], mode: BulkImportOperation, prefix: string, reserved: string[], digits?: number) {
  const column = employeeCodeColumn(sheet.headers)
  const changes = new Map<number, string>()
  const newRows: number[] = []
  const issues: EmployeeImportReviewRow[] = []
  const addIssue = (rowNumber: number, row?: EmployeeImportReviewRow, reason?: string) => {
    const source = row ?? { rowNumber, sheet: 'Employees', proposedEmployeeCode: '', matchStatus: 'Blocked',
      matchReasons: [], blockingReasons: [], changes: [] }
    issues.push(reason ? { ...source, blockingReasons: ['Employee Code — ' + reason] } : source)
  }
  const byRow = new Map(review.map(row => [row.rowNumber, row]))
  const taken = new Set(sheet.rows.map(row => row[column]?.trim().toUpperCase()).filter(Boolean))
  const matchedCounts = new Map<string, number>()
  for (const row of review) {
    const code = row.matchedEmployeeCode?.trim().toUpperCase()
    if (code) matchedCounts.set(code, (matchedCounts.get(code) ?? 0) + 1)
  }
  sheet.rows.forEach((source, index) => {
    if (column < 0 || source[column]?.trim() || !source.some(cell => cell?.trim())) return
    const number = index + 2
    const row = byRow.get(number)
    const code = row?.matchedEmployeeCode?.trim()
    if (!row) {
      addIssue(number, row, 'This row was missing from the check. Review its details and run Resolve again.')
    } else if (row.canGenerateEmployeeCode === true && !row.matchedEmployeeId && !row.candidateEmployees?.length && !row.codeSuggestions?.length) {
      newRows.push(index)
      if (mode === 'update') addIssue(number, row, 'No employee matched. Update only cannot create codes. Switch to Add new + update existing for a new employee.')
      else if (!prefix.trim()) addIssue(number, row, 'Enter a code prefix and run Resolve again.')
    } else if (row.blockingReasons?.length || row.matchStatus === 'ProbableDuplicate') {
      addIssue(number, row)
    } else if (code && row.matchedEmployeeId && ['MatchedByEmployeeId', 'MatchedByIdentifiers'].includes(row.matchStatus)) {
      if (mode === 'insert') addIssue(number, row, 'Employee ' + code + ' already exists. Use update mode to edit this employee.')
      else if (taken.has(code.toUpperCase()) || matchedCounts.get(code.toUpperCase()) !== 1)
        addIssue(number, row, 'Another row also matches ' + code + '. Keep one row for this employee.')
      else changes.set(index, code)
    } else if (row.codeSuggestions?.length || row.candidateEmployees?.length) {
      addIssue(number, row, 'Check the suggested employees before choosing a code. The details do not identify one person.')
    } else {
      addIssue(number, row, 'Check the employee name and identifying details. No code was available for this row.')
    }
  })
  const recovered = changes.size
  if (mode !== 'update' && prefix.trim() && newRows.length) {
    const existingCodes = [...reserved, ...changes.values(), ...taken]
    const codes = buildEmployeeCodes(newRows.map(() => []), undefined, { enabled: true, prefix, digits: digits ?? inferEmployeeCodeDigits(prefix, existingCodes), existingCodes })
    newRows.forEach((index, position) => changes.set(index, codes[position]))
  }
  const rows = changes.size ? sheet.rows.map((row, index) => {
    const code = changes.get(index)
    if (!code) return row
    const edited = [...row]
    edited[column] = code
    return edited
  }) : sheet.rows
  return { rows, recovered, generated: changes.size - recovered, newCount: newRows.length, issues, unresolved: issues.map(row => row.rowNumber) }
}
