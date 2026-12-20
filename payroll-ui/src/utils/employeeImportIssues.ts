import type { EmployeeImportPreflight, EmployeeImportReviewRow } from '../services/settingsService'
import { parseImportSourceSheets, type ImportPreviewIssue } from './importPreview'
import { downloadXlsx, type XlsxSheet } from './xlsx'

// Never mutate the reviewed workbook. Rechecking the edited rows issues a new review
// and resolves identity again without the cleared identifiers.
export function clearEmployeeConflictCells(rows: string[][], issues: EmployeeImportReviewRow[]) {
  const cleaned = rows.slice()
  let count = 0
  for (const issue of issues) {
    const index = issue.rowNumber - 2
    const original = rows[index]
    if (!original || !issue.clearableColumns?.length) continue
    for (const col of issue.clearableColumns) {
      if (!Number.isInteger(col) || !cleaned[index][col]?.trim()) continue
      if (cleaned[index] === original) cleaned[index] = original.slice()
      cleaned[index][col] = ''
      count++
    }
  }
  return { rows: cleaned, count }
}

// Keep the reviewed workbook intact. Its row numbers and hash are bound to the import token.
export function includeEmployeePreviewIssues(review: EmployeeImportPreflight, issues: ImportPreviewIssue[]) {
  if (!issues.length) return
  const byNumber = new Map(review.rows.map(row => [row.rowNumber, row]))
  const invalidGroups = new Set<string>()
  for (const issue of issues) {
    const row = byNumber.get(issue.rowNumber)
    if (!row) throw Error('The preview and employee list have different rows. Check the highlighted cells and try again.')
    // Duplicate codes already have a server-side keep-one/skip-all decision.
    if (/duplicates row \d+/i.test(issue.message) && (row.duplicateGroup || row.blockingReasons.some(reason => /workbook row|Duplicate upload/i.test(reason)))) continue
    if (row.duplicateGroup) invalidGroups.add(row.duplicateGroup.key)
    const reason = issue.column && !issue.message.startsWith(issue.column) ? issue.column + ' — ' + issue.message : issue.message
    const covered = issue.column && row.blockingReasons.some(text => text.startsWith(issue.column + ' — '))
    if (!covered && !row.blockingReasons.includes(reason)) row.blockingReasons.push(reason)
    row.matchStatus = 'Blocked'
    row.canResolveConflict = false
  }
  for (const row of review.rows) {
    const group = row.duplicateGroup
    if (!group || !invalidGroups.has(group.key)) continue
    row.blockingReasons.push('Duplicate upload for ' + group.employeeCode + ' in rows ' + group.rows.map(member => member.rowNumber).join(', ') + '.')
    row.duplicateGroup = undefined
    row.matchStatus = 'Blocked'
    row.canResolveConflict = false
  }
}

const columnAliases: Record<string, string[]> = {
  'Bank Account': ['Bank Account No', 'Bank Account Number', 'Account No', 'Account Number', 'Bank Account'],
  'Work email': ['Work Email', 'Email ID', 'Email'],
  'Employee Name': ['Employee Name', 'Emp Name', 'Full Name', 'First Name', 'Last Name'],
  'Employee Code': ['Employee Code', 'Emp Code'],
  'Mobile': ['Mobile', 'Mobile No', 'Mobile Number'],
  'PAN': ['PAN', 'PAN Number', 'PAN No'],
  'Aadhaar': ['Aadhaar', 'Aadhaar Number', 'Aadhaar Card', 'Aadhar Card'],
  'Date Of Joining': ['Date Of Joining', 'DOJ'],
  'Date Of Birth': ['Date Of Birth', 'DOB'],
  'Grade': ['Grade', 'Employee Grade'],
  'Employee Category': ['Employee Category', 'Skill Category'],
  'Employee Type': ['Employee Type', 'Employment Type'],
  'UAN Number': ['UAN Number', 'UAN'],
  'ESIC Number': ['ESIC Number', 'ESIC', 'ESIC No'],
  'IFSC': ['IFSC', 'IFSC Code'],
  'Work Location': ['Work Location', 'Location'],
  'Bank Account No': ['Bank Account No', 'Account No', 'Bank Account Number', 'Account Number'],
}
const key = (value: string) => value.replace(/[\s_-]/g, '').toLowerCase()

function columnName(field: string, headers: string[]) {
  const names = Object.hasOwn(columnAliases, field) ? columnAliases[field] : [field]
  for (const name of names) {
    const header = headers.find(value => key(value) === key(name))
    if (header) return header
  }
  return field
}

function explainIssue(reason: string) {
  if (/stored in scientific notation/i.test(reason)) return 'Enter the full bank account number from the bank record as text, including any leading zeros.'
  if (/same name but no verified identity/i.test(reason)) return 'Someone with this name already exists. Check the employee code or add a matching mobile number or email.'
  if (/must be a valid email address/i.test(reason)) return 'Enter an email address like name@example.com.'
  if (/must be a valid date/i.test(reason)) return 'Enter a valid date like 25-12-2026.'
  if (/must be TRUE\/FALSE/i.test(reason)) return 'Enter TRUE for yes or FALSE for no.'
  if (/must be numeric/i.test(reason)) return 'Enter a number here.'
  if (/^Gender has invalid value/i.test(reason)) return 'Enter Male, Female or Other.'
  if (/^Payment Mode has invalid value/i.test(reason)) return 'Enter Bank Transfer, Cheque or Cash.'
  if (/Employee ID must be a positive whole number/i.test(reason)) return 'Use the numeric ID from Employee Master. Leave it blank for a new employee.'
  if (/name occurs more than once/i.test(reason)) return 'This name appears more than once. Add a different mobile number, email or employee code for each person.'
  if (/first or last name before generating/i.test(reason)) return 'Enter the employee’s name so a new code can be created.'
  if (/^Employee Code is required for a new employee/i.test(reason)) return 'Check the employee code or use Resolve to fill a missing code.'
  return reason.replace(/[\r\n]+/g, ' ').trim()
}

type Finding = { column: string; message: string }

export type EmployeeConflictCell = { column: string; value: string; clearable: boolean }

// The review API masks identity evidence. Show the affected cells from the same
// upload snapshot and column indexes that Clear will edit, never from the Master.
export function employeeConflictCells(row: EmployeeImportReviewRow, headers: string[], sourceRows: Map<number, string[]>,
  findings = employeeRowFindings(row, headers, sourceRows)): EmployeeConflictCell[] {
  const source = sourceRows.get(row.rowNumber)
  if (!source) return []
  const clearable = new Set(row.clearableColumns ?? [])
  const flagged = new Set(findings.map(finding => finding.column))
  if (flagged.has('Employee ID / Code')) {
    flagged.add(columnName('Employee ID', headers))
    flagged.add(columnName('Employee Code', headers))
  }
  return headers.flatMap((column, index) => {
    const value = source[index]
    const canClear = clearable.has(index)
    return value?.trim() && (canClear || flagged.has(column)) ? [{ column, value, clearable: canClear }] : []
  })
}

export function employeeRowFindings(row: EmployeeImportReviewRow, headers: string[], sourceRows: Map<number, string[]>, exportedNumbers?: Map<number, number>) {
  const findings: Finding[] = []
  function add(field: string, message: string) {
    const column = columnName(field, headers)
    if (!findings.some(item => item.column === column && item.message === message)) findings.push({ column, message })
  }
  function duplicate(field: string, numbers: number[]) {
    const others = numbers.filter(number => number !== row.rowNumber)
    const inFile = others.flatMap(number => exportedNumbers?.get(number) ?? [])
    const outside = others.filter(number => !exportedNumbers?.has(number))
    const locations = []
    if (inFile.length) locations.push('Employees row ' + inFile.join(', '))
    if (outside.length) locations.push((exportedNumbers ? 'original import row ' : 'row ') + outside.join(', '))
    add(field, 'Repeated in ' + locations.join(' and ') + '. Check the value and keep just one row per employee.')
  }

  function duplicateEmployee(numbers: number[]) {
    const before = findings.length
    for (const label of ['Employee ID', 'Employee Code', 'Mobile', 'Work email', 'PAN', 'Aadhaar', 'Bank Account']) {
      const column = columnName(label, headers)
      const index = headers.indexOf(column)
      if (index < 0) continue
      const value = sourceRows.get(row.rowNumber)?.[index]?.trim().toLowerCase()
      if (!value) continue
      const repeated = numbers.filter(number => number !== row.rowNumber && sourceRows.get(number)?.[index]?.trim().toLowerCase() === value)
      if (repeated.length) duplicate(column, repeated)
    }
    if (findings.length === before) duplicate('Matched employee', numbers)
  }

  if (row.duplicateGroup) duplicateEmployee(row.duplicateGroup.rows.map(member => member.rowNumber))
  for (const reason of row.blockingReasons) {
    const repeated = reason.match(/^(.+?) is also supplied on workbook row\(s\) ([\d, ]+)\./i)
    const duplicateGroup = reason.match(/^Duplicate upload for .+ in rows ([\d, ]+)\./i)
    if (duplicateGroup) {
      duplicateEmployee(duplicateGroup[1].split(',').map(Number))
      continue
    }
    if (repeated) {
      duplicate(repeated[1], repeated[2].split(',').map(Number))
      continue
    }
    const owners = reason.match(/^Identifiers point to different employees \((.+)\)\.$/)
    if (owners) {
      for (const owner of owners[1].split('; ')) {
        const [code, fields] = owner.split(': ')
        if (!fields) { add('Employee details', reason); break }
        for (const field of fields.split(', ')) add(field, 'Matches employee ' + code + '. Check that all details belong to the same person.')
      }
      continue
    }
    const ownership = reason.match(/^(.+?) belongs to employee (.+?), not (.+)\.$/)
    if (ownership && !ownership[2].startsWith('code ')) {
      for (const field of ownership[1].split(', ')) add(field, 'Already used by ' + ownership[2] + '. Check the details for ' + ownership[3] + '.')
      continue
    }
    if (/^Employee Code is required for a new employee/i.test(reason) && row.blockingReasons.length > 1) continue
    const message = explainIssue(reason)
    const separator = reason.indexOf(' — ')
    if (separator > 0) {
      add(reason.slice(0, separator), explainIssue(reason.slice(separator + 3)))
      continue
    }
    const field = headers.find(header => header && reason.toLowerCase().startsWith(header.toLowerCase() + ' '))
      ?? Object.keys(columnAliases).find(label => reason.toLowerCase().startsWith(label.toLowerCase() + ' '))
    if (/Employee ID .*Employee Code/i.test(reason)) add('Employee ID / Code', message)
    else if (field) add(field, message)
    else if (/reporting manager/i.test(reason)) add('Reporting Manager', message)
    else if (/\bname\b/i.test(reason)) add('Employee Name', message)
    else if (/salary template/i.test(reason)) add('Salary Template Id', message)
    else if (/employee code|employee .*already exists|no existing employee/i.test(reason)) add('Employee Code', message)
    else add('Employee details', message)
  }
  if (!findings.length) {
    if (row.matchStatus === 'ProbableDuplicate') add('Employee Name / Address', 'Check the name and address against ' + (row.matchedEmployeeCode || 'the similar record in Employee Master') + '.')
    else add('Employee details', 'This row was skipped during review. Check the details before uploading again.')
  }
  return findings
}

export function employeeJobExceptions(errors: string[]) {
  const rows = new Map<number, EmployeeImportReviewRow>()
  for (const error of errors) {
    const match = /^Employees row (\d+): (.+)$/s.exec(error)
    if (!match || Number(match[1]) < 2) continue
    const rowNumber = Number(match[1])
    const issue: EmployeeImportReviewRow = rows.get(rowNumber) ?? {
      sheet: 'Employees', rowNumber, proposedEmployeeCode: '', matchStatus: 'Blocked', changes: [], matchReasons: [], blockingReasons: []
    }
    issue.blockingReasons.push(match[2])
    rows.set(rowNumber, issue)
  }
  return [...rows.values()]
}

export async function downloadEmployeeIssues(file: File, issues: EmployeeImportReviewRow[]) {
  const sheets = await parseImportSourceSheets(file)
  const source = sheets.find(sheet => sheet.name === issues[0]?.sheet)
  if (!source || !source.rows.length || issues.some(row => row.sheet !== source.name || row.rowNumber < 2))
    throw Error('Could not match these issues to the employee sheet. Open the upload again.')
  const [header, ...data] = source.rows
  downloadEmployeeIssueRows(header.values, new Map(data.map(row => [row.rowNumber, row.values])), issues)
}

export function downloadEmployeeIssueRows(headers: string[], byNumber: Map<number, string[]>, issues: EmployeeImportReviewRow[]) {
  const sorted = [...issues].sort((a, b) => a.rowNumber - b.rowNumber)
  const exportedNumbers = new Map(sorted.map((row, index) => [row.rowNumber, index + 2]))
  const employees: XlsxSheet = {
    name: 'Employees', styleHeaderRow: true, freezeRows: 1, rows: [headers],
    columnWidths: headers.map(header => Math.min(44, Math.max(20, header.length + 4))),
    textColumns: headers.map((_, index) => index)
  }
  const findings: XlsxSheet = {
    name: 'Findings', styleHeaderRow: true, freezeRows: 1, columnWidths: [18, 32, 95, 18],
    rows: [['Employees row', 'Column', 'What to fix', 'Import row']]
  }
  for (const row of sorted) {
    const values = byNumber.get(row.rowNumber)
    if (!values) throw Error('Could not find row ' + row.rowNumber + ' in the reviewed file. Open the upload again.')
    employees.rows.push(values)
    for (const finding of employeeRowFindings(row, headers, byNumber, exportedNumbers)) {
      findings.rows.push([employees.rows.length, { value: finding.column, style: 'borderedWrap' },
        { value: finding.message, style: 'borderedWrap' }, row.rowNumber])
    }
  }
  downloadXlsx('employee-issues.xlsx', [employees, findings])
}
